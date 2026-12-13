import { BALANCE } from '../data';
import type { Transport } from '../net/transport';
import { computeShortage, sharedBags } from '../shared/coverage';
import { burgerDef, sellingMenus } from '../shared/orders';
import type { SharedState } from '../shared/types';
import { PATTY_TYPES } from '../stations/board';
import { waitingPatties } from './coach';
import {
  BROIL_TYPES, binAmount, broilerSeconds, createFry, fryCommand, cookEta, isLocked, itemDef, sameEta, shakeDue, sideSendPlan, updateFry,
  type FryCommand, type FryItem, type FryState, type Size,
} from '../stations/fry';
import { delegate, dropY, el, esc, hopY, restockHtml, setHtml, tossHtml } from './dom';
import { ingName } from './format';
import { chip } from './art';
import { Wiggle, type Kit } from './kit';
import { play, playSweep } from './sfx';

interface Carry {
  src: string;
  held: boolean;
  startX: number;
  startY: number;
  moved: boolean;
  /** 바스켓 위에 대고 붓는 중 */
  pour: { basket: number; last: number; n: number } | null;
  wiggle: Wiggle | null;
  /** 감자튀김 상자: 통 위에 댄 시간(초) */
  fill: number;
  over: boolean;
  /** 냉동 패티를 든 채 지나가며 넣은 브로일러 레인 */
  lanes?: number[];
  /** 다 튀긴 감자 바스켓을 통 위에서 위아래로 털기(선택: 더 오래 바삭) */
  drain?: Wiggle;
  drainN?: number;
  crisp?: boolean;
  /** 사이드 받침을 든 채 지나간 종류(쓸어 보내기) */
  picks?: string[];
}

const SHAKES = 3;
const FREEZER_ORDER = ['patty_beef', 'patty_big', 'patty_chicken', 'patty_shrimp', 'fries', 'nugget', 'onionring', 'cheesestick'];
const SIDE_IDS = ['nugget', 'onionring', 'cheesestick'];
const SIZES: Size[] = ['S', 'M', 'L'];
const TO_NAME = { bin: '감자튀김 통', tray: '사이드 받침', phu: '패티 보관함' } as const;

function itemArt(item: string, cls = ''): string {
  if (item.startsWith('patty_')) return chip(item, 'l');
  return `<span class="fr fr-${item} ${cls}"><i></i><i></i><i></i></span>`;
}

/**
 * 프라이 작업대: 1인칭 장면. 왼쪽 브로일러 → 패티 보관함, 가운데 프라이어 → 오른쪽 감자튀김 통·사이드 받침 → 슈트.
 * 규칙은 stations/fry.ts, 여기서는 입력과 그리기만.
 */
export class FryView {
  state: FryState = createFry();
  private els: Record<string, HTMLElement> = {};
  private carry: Carry | null = null;
  private msg: { text: string; until: number } | null = null;
  /** 안내 말이 떠 있는 동안(코치 말풍선이 가리지 않게) */
  get talking(): boolean {
    return !!this.msg && performance.now() < this.msg.until;
  }
  /** 브로일러 3레인이 패티를 보관함에 저절로 옮긴 때(보관함 테두리 반짝 + 자동 표시) */
  private autoAt = -1e9;
  /** 출구 팬 패티 수(떨어지는 순간 연출용) */
  private panCount = 0;
  private panDropAt = -1e9;
  /** 보관함 종류별 장수·들어온 때, 보드가 기다리던 종류(넣는 순간 연출용) */
  private phuCounts: Record<string, number> = {};
  private phuInAt: Record<string, number> = {};
  /** 타 버린 바스켓: 번호 → 언제(검은 연기 한 번) */
  private burntAt: Record<number, number> = {};
  /** 보관 시간이 지나 버려진 패티: 트레이 번호 → 언제, 무엇 */
  private tossed: Record<number, { t: number; type: string }> = {};

  /** 보관 시간이 지나 패티를 버렸을 때(앱이 알려 줌) 트레이에서 떨어지는 모습을 보여 줍니다. */
  tossPatty(slot: number, type: string): void {
    this.tossed[slot] = { t: performance.now(), type };
  }
  private boardWaited = new Set<string>();
  private combo = 0;
  /** 바스켓별로 완료 알림을 낸 doneAt */
  private beeped: number[] = [];
  private lastFrame = performance.now();
  active = false;
  /** 솔로 간소: 출구 팬 → 보관함 자동, 흔들기·소금 없음 */
  solo = false;

  /** 손이 필요한 일 수(솔로 탭 배지) */
  /** 다 익어 건져야 하는 바스켓 수(늦으면 탐) */
  doneBaskets(now: number): number {
    return this.state.baskets.filter((b) => b.state === 'cooking' && now >= b.doneAt).length;
  }

  alerts(now: number): number {
    return this.state.baskets.filter((b) => b.state === 'cooking' && (now >= b.doneAt || shakeDue(b, now))).length;
  }

  constructor(private root: HTMLElement, private t: Transport, private kit: Kit) {
    root.classList.add('fry');
    for (const name of ['card', 'broiler', 'phu', 'fryer', 'hold', 'chute', 'freezer']) this.els[name] = el('div', `obj obj-${name}`, root);
    this.els.msg = el('div', 'board-msg fry-msg', root);
    this.els.crumbs = el('div', 'crumb-layer', root);
    this.els.skim = el('div', 'skimmer', root);
    this.els.skim.title = '거름망: 누른 채 기름 위 찌꺼기를 훑어요';
    root.addEventListener('pointerdown', (ev) => this.onDown(ev), true);
    window.addEventListener('pointermove', (ev) => this.onMove(ev));
    window.addEventListener('pointerup', (ev) => this.onUp(ev));
    // 터치가 취소되면(전화·알림 등) 든 물건을 내려놓습니다.
    window.addEventListener('pointercancel', () => (this.skim ? this.endSkim() : this.active && this.carry && this.endCarry()));
    window.addEventListener('contextmenu', (ev) => {
      if (this.active && this.carry) {
        ev.preventDefault();
        this.endCarry();
      }
    });
    delegate(root, (act, target) => {
      kit.reach(target);
      this.act(act);
    });
  }

  reset(): void {
    const up = this.t.state().owned.upgrades;
    this.state = createFry(BALANCE, BALANCE.broiler.lanes + (up.broilerLane ?? 0), BALANCE.fryer.baskets + (up.fryerBasket ?? 0));
    this.endCarry();
    this.crumbs = [];
    this.skimmed = 0;
    this.drawCrumbs();
  }

  /** 기름 위 튀김 찌꺼기(보기만, 점수 영향 없음). 한가할 때 거름망으로 건져요. */
  private crumbs: { x: number; y: number; k: number }[] = [];
  private crumbKey = 0;
  private skim: { n: number } | null = null;
  /** 다 치웠을 때(동료 AI 한마디) */
  onClean: (() => void) | null = null;
  get crumbCount(): number {
    return this.crumbs.length;
  }
  /** 오늘 건진 찌꺼기 수 */
  skimmed = 0;

  private addCrumb(): void {
    if (this.crumbs.length >= 6 || Math.random() > 0.5) return;
    this.crumbs.push({ x: 652 + Math.random() * 274, y: 452 + Math.random() * 58, k: this.crumbKey++ });
    this.drawCrumbs();
  }

  /** 점검용: 찌꺼기 4개 */
  messy(): void {
    for (let i = 0; i < 4 && this.crumbs.length < 6; i++) this.crumbs.push({ x: 670 + i * 75, y: 465 + (i % 2) * 30, k: this.crumbKey++ });
    this.drawCrumbs();
  }

  private drawCrumbs(): void {
    this.els.crumbs.innerHTML = this.crumbs.map((m) => `<i class="fcrumb" style="left:${m.x.toFixed(0)}px;top:${m.y.toFixed(0)}px;rotate:${(m.k * 61) % 360}deg"></i>`).join('');
    this.els.skim.classList.toggle('want', this.crumbs.length >= 3);
  }

  private skimAt(cx: number, cy: number): void {
    const r = this.root.getBoundingClientRect();
    const sc = r.width / 1280;
    const p = { x: (cx - r.left) / sc, y: (cy - r.top) / sc };
    this.els.skim.style.transform = `translate(${(p.x - 655).toFixed(0)}px, ${(p.y - 335).toFixed(0)}px)`;
    const before = this.crumbs.length;
    this.crumbs = this.crumbs.filter((m) => Math.hypot(m.x - p.x, m.y - p.y) > 34);
    if (this.crumbs.length === before) return;
    this.skim!.n += before - this.crumbs.length;
    this.skimmed += before - this.crumbs.length;
    play('plop');
    this.drawCrumbs();
    if (this.crumbs.length === 0) this.kit.pop(this.skim!.n >= 2 ? `기름이 맑아졌어요! ×${this.skim!.n}` : '말끔!', cx, cy - 40, 'gold');
    if (this.crumbs.length === 0) this.onClean?.();
  }

  private endSkim(): void {
    this.skim = null;
    this.els.skim.classList.remove('held');
    this.els.skim.style.transform = '';
  }

  private now(): number {
    return this.t.state().time;
  }

  private canWork(): boolean {
    const p = this.t.state().phase;
    return p === 'prep' || p === 'open' || p === 'closing';
  }

  say(text: string): void {
    this.msg = { text, until: performance.now() + 1500 };
  }

  private dispatch(cmd: FryCommand, quiet = false): boolean {
    const r = fryCommand(this.state, cmd, this.now());
    if (!r.ok) {
      if (!quiet) {
        play(r.sfx);
        if (r.error) this.say(r.error);
      }
      return false;
    }
    play(r.sfx);
    this.state = r.state;
    for (const op of r.ops) void this.t.send(op);
    return true;
  }

  /** 공유 패티 보관함에 그 종류를 더 넣을 수 있는 장수 */
  private phuRoom(type: string): number {
    const cap = BALANCE.phu.capacity;
    return this.t.state().phu.reduce((n, s) => n + (s.type === type ? cap - s.patties.length : s.type === null ? cap : 0), 0);
  }

  /** 타 버린 바스켓 위로 시커먼 연기가 피어오르는 모습(1.4초, 시간으로 직접 계산) */
  private burnPuff(i: number): string {
    const k = (performance.now() - (this.burntAt[i] ?? -1e9)) / 1400;
    if (k < 0 || k >= 1) return '';
    const blobs = [0, 1, 2]
      .map((j) => {
        const q = Math.max(0, Math.min(1, k * 1.4 - j * 0.2));
        return `<i style="left:${32 + j * 18}%;translate:0 ${(-80 * q).toFixed(0)}px;scale:${(0.6 + q * 1.4).toFixed(2)};opacity:${(0.9 * (1 - q)).toFixed(2)}"></i>`;
      })
      .join('');
    return `<div class="burn-puff">${blobs}<b style="opacity:${(1 - k * k).toFixed(2)}">탔어요!</b></div>`;
  }

  private act(action: string): void {
    if (!this.canWork()) return;
    const [name, arg] = action.split(':');
    if (name === 'restock') this.dispatch({ type: 'restock', bin: arg });
  }

  // ---------- 집어 들고 옮기기 ----------

  private onDown(ev: PointerEvent): void {
    if (ev.button !== 0) return;
    if (!this.carry && (ev.target as HTMLElement).closest('.skimmer')) {
      ev.stopPropagation();
      ev.preventDefault();
      this.skim = { n: 0 };
      this.els.skim.classList.add('held');
      this.skimAt(ev.clientX, ev.clientY);
      return;
    }
    if (this.carry) {
      ev.stopPropagation();
      ev.preventDefault();
      // 손에 든 채로 다른 곳을 누르면 거기에 내려놓습니다. 냉동고 재료는 계속 들고 있어 여러 번 넣을 수 있습니다.
      this.carry.held = true;
      this.carry.startX = ev.clientX;
      this.carry.startY = ev.clientY;
      this.carry.moved = false;
      if (this.carry.src === 'salt' || this.carry.src.startsWith('carton:') || this.carry.src.startsWith('basket:')) return;
      this.resolveDrop(ev.clientX, ev.clientY, true);
      return;
    }
    const srcEl = (ev.target as HTMLElement).closest<HTMLElement>('[data-src]');
    if (!srcEl || !this.root.contains(srcEl) || !this.canWork()) return;
    ev.stopPropagation();
    ev.preventDefault();
    const src = srcEl.dataset.src!;
    const [kind, arg] = src.split(':');
    if (kind === 'frz' && (this.state.freezer[arg] ?? 0) <= 0) {
      this.kit.reach(srcEl);
      this.dispatch({ type: 'restock', bin: arg });
      return;
    }
    if (isLocked(this.state, this.now())) {
      play('error');
      this.say('냉동고 채우는 중이에요');
      return;
    }
    if (kind === 'basket') {
      const b = this.state.baskets[Number(arg)];
      if (b.state === 'cooking' && !shakeDue(b, this.now()) && this.now() < b.doneAt) {
        this.say('아직 튀기는 중이에요');
        play('error');
        return;
      }
    }
    this.carry = { src, held: true, startX: ev.clientX, startY: ev.clientY, moved: false, pour: null, wiggle: null, fill: 0, over: false };
    if (kind === 'side' || kind === 'pan') this.carry.picks = [arg];
    if (src === 'salt') this.carry.wiggle = new Wiggle('y', 16);
    if (kind === 'basket' && shakeDue(this.state.baskets[Number(arg)], this.now())) this.carry.wiggle = new Wiggle('x', 14);
    this.kit.hold(this.ghostHtml(src), `carry-fry carry-${kind}`);
    play('place');
    this.kit.follow(ev.clientX, ev.clientY);
  }

  private ghostHtml(src: string): string {
    const [kind, arg] = src.split(':');
    if (kind === 'frz') return `<div class="g-frz">${itemArt(arg, 'frozen')}</div>`;
    if (kind === 'pan') {
      const list = this.carry?.picks ?? [arg];
      // 한 종류면 두 장 겹쳐, 여러 종류를 훑었으면 종류마다 한 장씩 비스듬히 쌓아 보여 줍니다.
      if (list.length === 1) return `<div class="g-pan">${chip(arg, 'l')}${chip(arg, 'l')}</div>`;
      return `<div class="g-pan multi">${list.map((t, i) => `<span class="gp" style="--i:${i}">${chip(t, 'l')}</span>`).join('')}<b class="g-count">×${list.length}</b></div>`;
    }
    if (kind === 'side') {
      const list = this.carry?.picks ?? [arg];
      return `<div class="g-side">${list.map((k, i) => `<span class="sbox" style="--i:${i}">${itemArt(k)}</span>`).join('')}${list.length > 1 ? `<b class="g-count">×${list.length}</b>` : ''}</div>`;
    }
    if (kind === 'salt') return '<div class="shaker"><i></i></div><em class="salt-meter"><i></i></em>';
    if (kind === 'carton') return `<div class="carton c-${arg}"><div class="carton-fill" style="--f:0"></div><b>${arg}</b></div>`;
    if (kind === 'basket') {
      const b = this.state.baskets[Number(arg)];
      return `<div class="g-basket">${this.basketArt(b.item, b.qty, this.cookLevel(b))}</div>`;
    }
    return '';
  }

  /** cook: 0 = 냉동, 1 = 황금빛, 1 이상 = 갈색(과조리 쪽) */
  private basketArt(item: string | null, qty: number, cook: number): string {
    const pieces = item ? Array.from({ length: qty }, (_, k) => `<span class="bp" style="--k:${k}">${itemArt(item, cook > 0 ? 'cooked' : 'frozen')}</span>`).join('') : '';
    return `<div class="basket-wire" style="--cook:${cook.toFixed(2)}"><div class="bpile">${pieces}</div></div><div class="basket-handle"></div>`;
  }

  private cookLevel(b: FryState['baskets'][number]): number {
    if (b.state !== 'cooking') return 0;
    const now = this.now();
    if (now < b.doneAt) return Math.max(0.05, (now - b.start) / (b.doneAt - b.start));
    return 1 + (now - b.doneAt) / BALANCE.fryer.grace;
  }

  private onMove(ev: PointerEvent): void {
    if (this.skim) {
      this.skimAt(ev.clientX, ev.clientY);
      return;
    }
    const c = this.carry;
    if (!c || !this.active) return;
    if (Math.hypot(ev.clientX - c.startX, ev.clientY - c.startY) > 8) c.moved = true;
    this.kit.follow(ev.clientX, ev.clientY);
    const [kind, arg] = c.src.split(':');
    if (!c.held) return;
    // 사이드를 든 채 받침의 다른 사이드 위를 지나가면 함께 집습니다.
    if (c.picks) {
      const over = this.kit.attrAt(ev.clientX, ev.clientY, 'src', this.root);
      const pre = `${kind}:`;
      if (over?.startsWith(pre) && !c.picks.includes(over.slice(pre.length))) {
        c.picks.push(over.slice(pre.length));
        this.kit.hold(this.ghostHtml(c.src), kind === 'pan' ? 'carry-fry' : 'carry-fry carry-side');
        this.root.querySelector(`[data-src="${over}"]`)?.classList.add('swept');
        playSweep(c.picks.length);
      }
    }
    // 흔들기(감자튀김 바스켓, 소금)
    if (c.wiggle) {
      const flips = c.wiggle.feed(ev.clientX, ev.clientY);
      if (kind === 'basket' && flips >= SHAKES) {
        if (this.dispatch({ type: 'basket.shake', basket: Number(arg) })) this.kit.pop('찰랑찰랑!', ev.clientX, ev.clientY - 40, 'gold');
        this.endCarry();
        return;
      }
      if (kind === 'salt') {
        const overBin = this.kit.attrAt(ev.clientX, ev.clientY, 'drop', this.root) === 'bin';
        if (overBin && flips >= SHAKES) {
          if (this.dispatch({ type: 'salt' })) {
            this.kit.land(ev.clientX, ev.clientY + 30, '#ffffff', 12);
            this.kit.pop('간이 딱!', ev.clientX, ev.clientY - 40, 'gold');
          }
          this.endCarry();
          return;
        }
        if (!overBin) c.wiggle = new Wiggle('y', 16);
        else {
          // 흔든 만큼 소금 게이지가 차고 소금이 떨어집니다.
          const meter = this.kit.ghost.querySelector<HTMLElement>('.salt-meter i');
          if (meter && meter.dataset.f !== String(flips)) {
            meter.dataset.f = String(flips);
            meter.style.width = `${(flips / SHAKES) * 100}%`;
            if (flips > 0) this.kit.land(ev.clientX, ev.clientY + 30, '#ffffff', 5);
          }
        }
      }
    }
    // 냉동고 재료를 바스켓 위에 대고 있으면 계속 부어집니다.
    if (kind === 'frz') {
      const target = this.kit.attrAt(ev.clientX, ev.clientY, 'drop', this.root);
      // 냉동 패티를 든 채 레인들을 훑으면 지나간 레인마다 한 장씩 들어갑니다.
      if (target?.startsWith('lane:')) {
        const li = Number(target.slice(5));
        c.lanes ??= [];
        if (!c.lanes.includes(li) && this.dispatch({ type: 'broiler.load', lane: li, patty: arg }, true)) {
          c.lanes.push(li);
          this.kit.land(ev.clientX, ev.clientY, '#8a4f2c', 4);
          if (c.lanes.length >= 2) this.kit.pop(`쓱! ×${c.lanes.length}`, ev.clientX, ev.clientY - 40, 'gold');
        }
      }
      const bi = target?.startsWith('basket:') ? Number(target.slice(7)) : null;
      if (bi === null) c.pour = null;
      else if (!c.pour || c.pour.basket !== bi) {
        // 지나가기만 해서는 붓지 않도록, 잠깐 대고 있어야 첫 1인분이 들어갑니다.
        c.pour = { basket: bi, last: performance.now() - BALANCE.fryer.pourEvery * 500, n: 0 };
      }
    }
    if (kind === 'carton') c.over = this.kit.attrAt(ev.clientX, ev.clientY, 'drop', this.root) === 'bin';
    // 다 튀긴 감자 바스켓: 통 위에서 위아래로 탈탈 털면 기름이 빠져 더 오래 바삭(안 해도 벌점 없음)
    if (kind === 'basket' && !c.wiggle && !c.crisp) {
      const b = this.state.baskets[Number(arg)];
      if (b?.state === 'cooking' && b.item === 'fries' && this.now() >= b.doneAt && this.kit.attrAt(ev.clientX, ev.clientY, 'drop', this.root) === 'bin') {
        c.drain ??= new Wiggle('y', 14);
        const before = c.drainN ?? 0;
        const n = c.drain.feed(ev.clientX, ev.clientY);
        c.drainN = n;
        // 털 때마다 기름 몇 방울이 통으로 떨어져요(손맛용, 점수와 무관).
        if (n > before && n < SHAKES) this.kit.land(ev.clientX, ev.clientY + 30, '#e9b949', 2);
        if (n >= SHAKES) {
          c.crisp = true;
          this.kit.land(ev.clientX, ev.clientY + 26, '#f2c94c', 8);
          this.kit.pop('탈탈! 바삭 유지', ev.clientX, ev.clientY - 40, 'gold');
        }
      }
    }
  }

  private pourOne(basket: number, cx: number, cy: number): void {
    const c = this.carry!;
    const item = c.src.slice(4) as FryItem;
    if (this.dispatch({ type: 'basket.add', basket, item }, (c.pour?.n ?? 0) > 0)) {
      if (c.pour) c.pour.n++;
      this.kit.land(cx, cy + 20, item === 'fries' ? '#f6d36b' : '#e7a446', 4);
    }
  }

  private onUp(ev: PointerEvent): void {
    if (this.skim) {
      if (this.skim.n === 0 && this.crumbs.length === 0) this.say('기름이 깨끗해요');
      this.endSkim();
      return;
    }
    const c = this.carry;
    if (!c || !c.held || !this.active) return;
    c.held = false;
    const [kind] = c.src.split(':');
    if (c.src === 'salt' || (kind === 'basket' && c.wiggle)) {
      if (c.moved) {
        this.say(c.src === 'salt' ? '통 위에서 위아래로 흔들어 주세요' : '좌우로 흔들어 주세요');
        this.endCarry();
      }
      return;
    }
    if (kind === 'carton') {
      if (!c.moved) return; // 한 번 누르면 손에 든 채로
      this.resolveDrop(ev.clientX, ev.clientY, false);
      return;
    }
    if (kind === 'basket' && this.state.baskets[Number(c.src.slice(7))].state === 'loading') {
      // 담긴 바스켓: 아래로 끌거나 한 번 누르면 기름에 담급니다.
      const i = Number(c.src.slice(7));
      if (!c.moved || ev.clientY - c.startY > 20 * this.kit.toStage(0, 0).scale) {
        this.endCarry();
        if (this.dispatch({ type: 'basket.drop', basket: i })) {
          this.kit.land(ev.clientX, ev.clientY, '#ffe28a', 10);
          play('sizzle');
        }
      } else {
        this.endCarry();
        this.kit.pop('아래로 끌어 기름에 담가요', ev.clientX, ev.clientY, 'dim');
      }
      return;
    }
    if (kind === 'frz' && c.pour) {
      // 바스켓 위에서 놓으면 끝(아직 하나도 안 부었으면 1인분)
      if (c.pour.n === 0) this.pourOne(c.pour.basket, ev.clientX, ev.clientY);
      c.pour = null;
      this.endCarry();
      return;
    }
    if (!c.moved) return; // 한 번 누르기: 손에 든 상태
    this.resolveDrop(ev.clientX, ev.clientY, false);
  }

  private resolveDrop(cx: number, cy: number, sticky: boolean): void {
    const c = this.carry!;
    const target = this.kit.attrAt(cx, cy, 'drop', this.root);
    const [kind, arg] = c.src.split(':');
    const keep = sticky && kind === 'frz';
    if (!keep) this.endCarry();
    if (!target) {
      if (keep) this.endCarry();
      else this.kit.pop('제자리에', cx, cy, 'dim');
      return;
    }
    const [tk, tv] = target.split(':');
    if (kind === 'frz') {
      if (tk === 'lane') {
        if (c.lanes?.includes(Number(tv))) return; // 지나가며 이미 넣음
        if (this.dispatch({ type: 'broiler.load', lane: Number(tv), patty: arg })) this.kit.land(cx, cy, '#8a4f2c', 4);
      } else if (tk === 'basket') {
        this.pourOne(Number(tv), cx, cy);
      } else {
        if (keep) this.endCarry();
        this.kit.pop('여기엔 못 놓아요', cx, cy, 'dim');
      }
      return;
    }
    if (kind === 'pan') {
      if (tk !== 'phu') return void this.kit.pop('패티 보관함으로 옮겨요', cx, cy, 'dim');
      // 팬의 다른 패티 묶음 위를 지나왔으면 그 종류들도 한꺼번에 옮깁니다.
      const types = c.picks?.length ? c.picks : [arg];
      const before = this.state.pan.length;
      let kinds = 0;
      for (const t of types) if (this.dispatch({ type: 'pan.move', patty: t, room: this.phuRoom(t) }, types.length > 1)) kinds++;
      const moved = before - this.state.pan.length;
      if (types.length > 1 && kinds > 0) {
        play('wrap');
        this.kit.pop(`착착! 패티 ${moved}장`, cx, cy - 30, 'gold');
      } else if (kinds > 0) this.kit.pop(`${ingName(arg)} +${moved}`, cx, cy - 30, 'hot');
      return;
    }
    if (kind === 'basket') {
      const i = Number(arg);
      const b = this.state.baskets[i];
      if (b.state === 'loading') {
        if (tk === 'oil' || (tk === 'basket' && Number(tv) === i)) {
          if (this.dispatch({ type: 'basket.drop', basket: i })) {
            this.kit.land(cx, cy, '#ffe28a', 10);
            play('sizzle');
          }
        } else this.kit.pop('기름에 담가요', cx, cy, 'dim');
        return;
      }
      if (tk === 'bin' || tk === 'tray' || tk === 'phu') {
        const item = b.item!;
        const late = b.state === 'cooking' ? this.now() - b.doneAt : 99;
        const crisp = tk === 'bin' && !!c.crisp;
        if (this.dispatch({ type: 'basket.lift', basket: i, to: tk, room: tk === 'phu' ? this.phuRoom(item) : undefined, ...(crisp ? { crisp } : {}) })) {
          this.kit.land(cx, cy, '#f6d36b', 10);
          this.addCrumb();
          // 다 익은 뒤 2초 안 = PERFECT(콤보), 5초 안 = 좋아요, 그 뒤 = 아슬아슬
          if (late < 2) {
            this.combo++;
            this.kit.pop('황금빛 PERFECT!', cx, cy - 40, 'gold');
            play('ding');
            if (this.combo >= 2) this.kit.pop(`콤보 ×${this.combo}`, 640, 300, 'combo', true);
          } else if (late < 5) this.kit.pop('바삭하게 좋아요', cx, cy - 40, 'big');
          else {
            this.combo = 0;
            this.kit.pop('아슬아슬… 조금 진해요', cx, cy - 40, 'dim');
          }
        }
      } else this.kit.pop(`${TO_NAME[itemDef(b.item!)!.to]}에 부어요`, cx, cy, 'dim');
      return;
    }
    if (kind === 'carton') {
      if (tk !== 'chute') return void this.kit.pop('슈트로 보내요', cx, cy, 'dim');
      const fill = c.fill / BALANCE.fryer.scoop[arg as Size].seconds;
      const ok = this.dispatch({ type: 'scoop', size: arg as Size, fill });
      if (!ok) return;
      this.flick(cx, cy, `감자튀김 ${arg}`);
      if (fill > BALANCE.fryer.overfill) this.kit.pop('넘쳤어요', cx, cy + 30, 'bad');
      else if (fill <= 1.2) this.kit.pop('딱 맞게!', cx, cy - 64, 'gold');
      const last = this.t.state().pass.at(-1);
      if (last?.fresh) this.kit.pop('갓 튀김 +200', cx + 60, cy + 10, 'hot');
      return;
    }
    if (kind === 'side') {
      if (tk !== 'chute') return void this.kit.pop('슈트로 보내요', cx, cy, 'dim');
      if ((c.picks?.length ?? 1) > 1) return this.sendSweep(c.picks!, cx, cy);
      if (this.dispatch({ type: 'side.send', side: arg })) this.flick(cx, cy, ingName(arg).replace(' 1인분', ''));
    }
  }

  /** 쓸어 모은 사이드를 지금 부족한 만큼 한꺼번에 슈트로 보냅니다. */
  private sendSweep(picks: string[], cx: number, cy: number): void {
    const st = this.t.state();
    const open = Object.values(st.orders).filter((o) => o.state === 'open');
    const short = computeShortage(open, st.pass, sharedBags(st), 'fry');
    let n = 0;
    for (const k of sideSendPlan(picks, this.state.tray, short)) if (this.dispatch({ type: 'side.send', side: k }, true)) n++;
    if (!n) return;
    this.flick(cx, cy, n > 1 ? `사이드 ×${n}` : '사이드');
    if (n > 1) this.kit.pop(`슝슝! ×${n}`, cx, cy - 64, n >= 3 ? 'gold' : 'hot');
  }

  private flick(cx: number, cy: number, name: string): void {
    this.combo++;
    this.els.chute.querySelector('.chute-slide')?.classList.add('whoosh');
    this.kit.pop(`${name} 완성!`, cx, cy - 20, 'big');
    if (this.combo >= 2) this.kit.pop(`콤보 ×${this.combo}`, 640, 300, 'combo', true);
  }

  private endCarry(): void {
    this.carry = null;
    this.kit.release();
  }

  // ---------- 그리기 ----------

  render(shared: SharedState): void {
    const now = shared.time;
    const frame = performance.now();
    const dt = Math.min(0.1, (frame - this.lastFrame) / 1000);
    this.lastFrame = frame;
    const up = updateFry(this.state, now);
    this.state = up.state;
    for (const op of up.ops) void this.t.send(op);
    if (this.canWork()) {
      const eta = cookEta(this.state);
      if (!sameEta(shared.eta, eta)) void this.t.send({ type: 'eta', eta });
    }
    if (up.burnt.length) {
      for (const i of up.burnt) this.burntAt[i] = performance.now();
      this.combo = 0;
      play('trash');
      this.say('바스켓이 타 버렸어요! 완료 후 10초 안에 건져요');
      this.kit.shake();
    }
    // 다 익은 순간 프라이어 "삐삐"(지금 건지면 PERFECT)
    this.state.baskets.forEach((b, i) => {
      if (b.state === 'cooking' && now >= b.doneAt && this.beeped[i] !== b.doneAt) {
        this.beeped[i] = b.doneAt;
        if (this.active) play('beep');
      }
    });
    // 혼자 하기, 또는 브로일러 3레인(자동 슬라이드)을 샀으면 다 구운 패티가 보관함으로 저절로 들어가요.
    const autoPan = this.solo || !!shared.owned.upgrades.broilerLane;
    if (autoPan && this.canWork()) {
      for (const t of BROIL_TYPES) if (this.state.pan.some((p) => p.type === t) && this.phuRoom(t) > 0 && this.dispatch({ type: 'pan.move', patty: t, room: this.phuRoom(t) }, true) && !this.solo) this.autoAt = performance.now();
    }
    if (this.solo && this.canWork()) {
      this.state.baskets.forEach((b, i) => shakeDue(b, now) && this.dispatch({ type: 'basket.shake', basket: i }, true));
      if (!this.state.salted && this.state.bin.length) this.dispatch({ type: 'salt' }, true);
    }
    const c = this.carry;
    // 누른 채 대고 있으면 계속 붓기
    if (c?.pour && c.held && frame - c.pour.last >= BALANCE.fryer.pourEvery * 1000) {
      c.pour.last = frame;
      const r = fryCommand(this.state, { type: 'basket.add', basket: c.pour.basket, item: c.src.slice(4) as FryItem }, now);
      if (r.ok) {
        this.dispatch({ type: 'basket.add', basket: c.pour.basket, item: c.src.slice(4) as FryItem }, true);
        c.pour.n++;
      } else if (c.pour.n === 0) {
        c.pour.n = -1; // 실패 이유를 한 번만 알려 줍니다
        this.dispatch({ type: 'basket.add', basket: c.pour.basket, item: c.src.slice(4) as FryItem });
      }
    }
    // 감자튀김 상자: 통 위에 대고 있는 동안 차오름
    if (c?.src.startsWith('carton:') && c.over && this.state.salted && binAmount(this.state) > 0) {
      c.fill += dt;
      const size = c.src.slice(7) as Size;
      const f = c.fill / BALANCE.fryer.scoop[size].seconds;
      const fillEl = this.kit.ghost.querySelector<HTMLElement>('.carton-fill');
      fillEl?.style.setProperty('--f', `${Math.min(1.5, f)}`);
      this.kit.ghost.querySelector('.carton')?.classList.toggle('ready', f >= 1 && f <= BALANCE.fryer.overfill);
      this.kit.ghost.querySelector('.carton')?.classList.toggle('over', f > BALANCE.fryer.overfill);
    } else if (c?.src.startsWith('carton:') && c.over && !this.state.salted) this.say('소금부터 쳐 주세요');

    const s = this.state;
    const bal = BALANCE;
    this.root.classList.toggle('locked', isLocked(s, now));

    // 벽: 튀김 시간표와 보드가 기다리는 패티
    const st = shared;
    const selling = sellingMenus(st.day, st.owned.menus);
    const open = Object.values(st.orders).filter((o) => o.state === 'open');
    const burgerShort = computeShortage(open, st.pass, sharedBags(st), 'board');
    const pattyNeed: Record<string, number> = {};
    for (const [k, n] of Object.entries(burgerShort)) {
      const b = burgerDef(k);
      if (b) for (const r of b.recipe) if (PATTY_TYPES.includes(r)) pattyNeed[r] = (pattyNeed[r] ?? 0) + n;
    }
    const usedPatties = PATTY_TYPES.filter((p) => [...selling].some((id) => burgerDef(id)?.recipe.includes(p)));
    const rows = usedPatties
      .map((p) => {
        const have = st.phu.filter((x) => x.type === p).reduce((a, x) => a + x.patties.length, 0);
        const need = pattyNeed[p] ?? 0;
        return `<div class="pn ${need > have ? 'short' : ''}">${chip(p, 's')}<span>${esc(ingName(p))}</span><b>${have}</b><em>${need ? `주문 ${need}` : ''}</em></div>`;
      })
      .join('');
    setHtml(
      this.els.card,
      `<div class="card-paper"><div class="tape"></div><div class="rc-title">패티 현황</div>${rows}
        <div class="rc-foot">빨간 줄 = 보드가 기다려요</div></div>`,
    );

    // 브로일러: 두 레인이 왼쪽에서 오른쪽으로 흐르고 출구 팬에 떨어집니다.
    const lanes = s.lanes
      .map((lane, i) => {
        const ready = now - s.laneLast[i] >= bal.broiler.laneGap;
        const ps = lane
          .map((p) => {
            const prog = Math.min(1, 1 - (p.doneAt - now) / broilerSeconds(s, bal));
            // 얼어 있던 패티가 레인을 지나며 점점 갈색으로 익어요(마지막 15%는 지글지글).
            // 레인 HTML은 매 프레임 바뀌어 CSS 애니메이션이 다시 시작되므로 떨림·불꽃도 시간으로 계산해요.
            const t = performance.now();
            const sz = prog > 0.85 ? `; --jit:${Math.floor(t / 60) % 2}; --sp:${((t % 400) / 400).toFixed(2)}` : '';
            return `<span class="bp-belt ${prog > 0.85 ? 'sizzle' : ''}" style="left:${(prog * 88).toFixed(1)}%; --prog:${prog.toFixed(2)}${sz}">${chip(p.type, 'm')}</span>`;
          })
          .join('');
        return `<div class="lane ${ready ? 'ready' : ''}" data-drop="lane:${i}"><div class="feed">${ready ? '넣기' : '…'}</div><div class="belt">${ps}<div class="flame"></div></div></div>`;
      })
      .join('');
    // 출구 팬에 패티가 떨어지면 '톡' 하고 튀어요(마지막 한 장).
    if (s.pan.length > this.panCount) {
      this.panDropAt = performance.now();
      if (this.canWork()) play('place');
    }
    this.panCount = s.pan.length;
    const dropping = performance.now() - this.panDropAt < 350;
    const panGroups = BROIL_TYPES.map((t) => [t, s.pan.filter((p) => p.type === t).length] as const)
      .filter(([, n]) => n > 0)
      .map(([t, n]) => `<div class="pan-grp" data-src="pan:${t}">${Array.from({ length: n }, (_, k) => `<span style="--k:${k}${dropping && k === n - 1 && s.pan.at(-1)?.type === t ? `; translate:0 ${dropY(this.panDropAt).toFixed(1)}px` : ''}">${chip(t, 'm')}</span>`).join('')}</div>`)
      .join('');
    const panFull = s.pan.length >= bal.broiler.exitTray;
    setHtml(
      this.els.broiler,
      `<div class="broiler lanes-${s.lanes.length}"><div class="br-top">BROILER <span>${broilerSeconds(s, bal)}초</span></div>${lanes}</div>
       <div class="exit-pan ${panFull ? 'full' : ''}">${panGroups || '<span class="hint">출구 팬</span>'}${panFull ? '<div class="stop">벨트 멈춤!</div>' : ''}</div>`,
    );

    // 보관함에 패티가 들어오면 그 트레이가 통통. 보드가 기다리던 종류를 내가 넣었으면 "보드가 기다리던 ○○!" 팝.
    const counts: Record<string, number> = {};
    for (const x of st.phu) if (x.type) counts[x.type] = (counts[x.type] ?? 0) + x.patties.length;
    const dayOn = st.phase === 'open' || st.phase === 'closing';
    for (const [t, n] of Object.entries(counts)) {
      if (n <= (this.phuCounts[t] ?? 0) || !dayOn) continue;
      this.phuInAt[t] = performance.now();
      if (this.boardWaited.has(t) && this.canWork()) {
        play('ding');
        const r = this.els.phu.getBoundingClientRect();
        if (r.width > 0) this.kit.pop(`보드가 기다리던 ${ingName(t)}!`, r.left + r.width / 2, r.top + 20, 'gold');
      }
    }
    this.phuCounts = counts;
    this.boardWaited = dayOn ? new Set(waitingPatties(st).map((w) => w.type)) : new Set();

    // 패티 보관함(공유)
    const ph = bal.phu;
    setHtml(
      this.els.phu,
      `<div class="uhc ${performance.now() - this.autoAt < 900 ? 'auto-in' : ''}" data-drop="phu"><div class="uhc-top">패티 보관함${performance.now() - this.autoAt < 900 ? '<b class="auto-chip">자동</b>' : ''}</div>${st.phu
        .map((slot, si) => {
          const oldest = slot.patties[0];
          const age = oldest ? now - oldest.enteredAt : 0;
          const ts = this.tossed[si];
          const toss = ts ? tossHtml(chip(ts.type, 'l'), ts.t) : '';
          const stg = !oldest ? '' : age <= ph.freshSeconds ? 'fresh' : age <= ph.warnSeconds ? 'warn' : 'old';
          const left = oldest && ph.holdSeconds > 0 ? Math.max(0, Math.ceil(ph.holdSeconds - age)) : null;
          const patties = slot.patties.map((_p, i) => `<span class="pp" style="--i:${i}">${chip(slot.type!, 'l')}</span>`).join('');
          const hop = slot.type && performance.now() - (this.phuInAt[slot.type] ?? -1e9) < 700 ? 'arrived' : '';
          const hopStyle = hop ? ` style="translate:0 ${hopY(this.phuInAt[slot.type!]).toFixed(1)}px"` : '';
          return `<div class="drawer ${stg} ${hop}"${hopStyle}><div class="pile">${patties}${toss}</div><div class="dlabel">${slot.type ? esc(ingName(slot.type)) : '빈 트레이'}</div>
            ${left !== null ? `<div class="timer"><i style="width:${(left / ph.holdSeconds) * 100}%"></i></div>` : ''}
            ${left !== null && left <= 20 ? `<div class="expire-tag">${left}초 뒤 폐기</div>` : ''}</div>`;
        })
        .join('')}</div>`,
    );

    // 프라이어: 바스켓 3개
    const baskets = s.baskets
      .map((b, i) => {
        let status = '';
        let cls = b.state;
        let src = '';
        if (b.state === 'empty') status = '<span class="bs dim">비었음</span>';
        else if (b.state === 'loading') {
          status = `<span class="bs">${esc(ingName(b.item!).replace(' 1인분', ''))} ${b.qty}/${itemDef(b.item!)!.max}<br>↓ 기름에</span>`;
          src = `data-src="basket:${i}"`;
        } else {
          const left = b.doneAt - now;
          const total = b.doneAt - b.start;
          const pct = Math.max(0, Math.min(100, (1 - left / total) * 100));
          if (shakeDue(b, now)) {
            cls += ' shake-due';
            status = '<span class="bs alert">흔들어!</span>';
            src = `data-src="basket:${i}"`;
          } else if (left <= 0) {
            const burn = Math.max(0, bal.fryer.grace + left);
            cls += burn < 4 ? ' done burning' : ' done';
            // 패티 바스켓인데 보관함에 자리가 없으면: 건져도 못 옮겨요(보드가 패티를 꺼내 가야 자리가 나요)
            const full = itemDef(b.item!)!.to === 'phu' && this.phuRoom(b.item!) < b.qty;
            status = full ? `<span class="bs alert">보관함 꽉 참! ${Math.ceil(burn)}</span>` : `<span class="bs go">건지기! ${Math.ceil(burn)}</span>`;
            src = `data-src="basket:${i}"`;
          } else status = `<span class="bs">${Math.ceil(left)}초</span><div class="ring" style="--p:${pct.toFixed(0)}"></div>`;
        }
        // 기름 거품: 익을수록 거세지고, 다 익으면 끓어오르고, 탈 때는 연기
        let froth = '';
        if (b.state === 'cooking') {
          const heat = Math.max(0.15, Math.min(1, 1 - (b.doneAt - now) / (b.doneAt - b.start)));
          const smoke = now - b.doneAt > bal.fryer.grace - 4 ? '<i class="smoke"></i><i class="smoke s2"></i>' : '';
          froth = `<div class="froth ${now >= b.doneAt ? 'boil' : ''}" style="--heat:${heat.toFixed(2)}"><i></i><i></i><i></i><i></i><i></i></div>${smoke}`;
        }
        return `<div class="bcol ${cls}" data-drop="basket:${i}"><div class="basket" ${src}>${this.basketArt(b.item, b.qty, this.cookLevel(b))}</div>${froth}${this.burnPuff(i)}<div class="ctrl">${status}</div></div>`;
      })
      .join('');
    setHtml(this.els.fryer, `<div class="fryer"><div class="fr-top">FRYER</div><div class="bcols">${baskets}</div><div class="oil" data-drop="oil"><div class="bubbles"></div></div></div>`);

    // 감자튀김 통, 소금, 상자, 사이드 받침
    const amt = binAmount(s);
    const fresh = s.bin.length > 0 && now - s.bin[0].at <= bal.fryer.freshSeconds;
    const sticks = Array.from({ length: Math.ceil(amt * 3) }, (_, k) => `<i style="--k:${k}"></i>`).join('');
    const sides = SIDE_IDS.filter((x) => (s.tray[x]?.length ?? 0) > 0)
      .map((x) => `<div class="tray-item" data-src="side:${x}">${itemArt(x, 'cooked')}<b>${s.tray[x].length}</b></div>`)
      .join('');
    setHtml(
      this.els.hold,
      `<div class="fry-bin ${s.salted || amt === 0 ? '' : 'unsalted'} ${fresh ? 'fresh' : ''}" data-drop="bin"><div class="sticks">${sticks}</div>
         <div class="bin-tag">${amt.toFixed(1)}인분${amt > 0 && !s.salted ? ' · 소금!' : ''}${amt > 0 && s.bin[0]?.crisp ? ' · 바삭' : ''}</div></div>
       <div class="shaker-stand" data-src="salt"><div class="shaker"><i></i></div></div>
       <div class="cartons">${SIZES.map((z) => `<div class="carton c-${z}" data-src="carton:${z}"><b>${z}</b></div>`).join('')}</div>
       <div class="side-tray" data-drop="tray">${sides || '<span class="hint">사이드 받침</span>'}</div>`,
    );

    // 슈트
    const passFry = shared.pass.filter((p) => p.kind.startsWith('fries:') || p.kind.startsWith('side:')).length;
    setHtml(
      this.els.chute,
      `<div class="chute-slide" data-drop="chute"><div class="chute-lip"></div>
        <div class="wrapped-pile">${Array.from({ length: Math.min(passFry, 6) }, (_, k) => `<span class="fbox" style="--k:${k}"></span>`).join('')}</div>
        <div class="chute-label">슈트 → 카운터 <b>${passFry}</b></div></div>`,
    );

    // 앞쪽 냉동고
    const sellingSides = new Set([...selling].filter((x) => x.startsWith('side:')).map((x) => x.slice(5)));
    const shown = FREEZER_ORDER.filter((x) => (x.startsWith('patty_') ? usedPatties.includes(x) : x === 'fries' || sellingSides.has(x)));
    setHtml(
      this.els.freezer,
      shown
        .map((x) => {
          const cap = (bal.freezer.bins as Record<string, number>)[x];
          const n = s.freezer[x];
          const restocking = s.lockBin === x;
          const pieces = Array.from({ length: Math.min(n, 5) }, (_, k) => `<span class="pc" style="--k:${k}">${itemArt(x, 'frozen')}</span>`).join('');
          const where = BROIL_TYPES.includes(x) ? '브로일러' : '프라이어';
          return `<div class="bin frz ${n === 0 ? 'out' : ''}" data-src="frz:${x}"><div class="bin-in">${pieces}</div>
            <div class="bin-lip">${esc(ingName(x).replace(' 1인분', ''))}<b>${n}</b></div><div class="where">${where}</div>
            ${restocking ? restockHtml(1 - (s.lockUntil - now) / bal.freezer.restockSeconds) : n <= Math.ceil(cap / 4) ? `<button class="tab warn" data-act="restock:${x}">${n === 0 ? '눌러서 채우기' : '채우기'}</button>` : ''}</div>`;
        })
        .join(''),
    );

    const m = this.msg && performance.now() < this.msg.until ? this.msg.text : isLocked(s, now) ? `냉동고 채우는 중… ${(s.lockUntil - now).toFixed(1)}초` : '';
    setHtml(this.els.msg, m ? `<span>${esc(m)}</span>` : '');
  }
}
