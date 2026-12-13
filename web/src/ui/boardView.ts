import { BALANCE, MENU } from '../data';
import type { Transport } from '../net/transport';
import { kindMod, modName, sellingMenus } from '../shared/orders';
import { computeShortage, sharedBags } from '../shared/coverage';
import type { SharedState } from '../shared/types';
import { boardCommand, canAddLayer, createBoard, isFreshBurger, isLocked, isPerfect, updateBoard, type BoardCommand, type BoardState } from '../stations/board';
import { delegate, el, esc, hopY, restockHtml, setHtml, tossHtml, trashHtml } from './dom';
import { ingName } from './format';
import { boardTarget, waitingPatties } from './coach';
import { chip, layer } from './art';
import { play, playLayer, playSweep } from './sfx';
import type { Kit } from './kit';

interface Carry {
  src: string;
  /** 누른 채 끌고 있는지(false면 한 번 눌러 손에 든 상태) */
  held: boolean;
  startX: number;
  startY: number;
  moved: boolean;
  /** 레일에서 쓸어 담은 재료(집은 순서) */
  handful: string[];
  lastBin: string | null;
  squeeze: { spot: number; len: number; lastX: number; lastY: number; sumDx: number; n: number; pts: string[]; dir: number; turns: number; pivot: number } | null;
}

const SQUEEZE_LEN = 150;
/** 레일에서 옆 통을 집으려면 그 위에 머무를 시간 */
const DWELL_MS = 90;
const BIN_ORDER = ['cheese', 'lettuce', 'tomato', 'onion', 'pickle', 'bacon', 'egg', 'ice', 'ketchup', 'mayo', 'bbq', 'bulgogi'];
/** 이색 메뉴 전용 재료: 그 메뉴를 팔 때만 레일에 놓습니다. */
const EXTRA_BINS = new Set(['egg', 'ice', 'bulgogi']);
const JITTER = 6;
const SAUCES = new Set(['ketchup', 'mayo', 'bbq', 'bulgogi']);
const CRUMB: Record<string, string> = {
  cheese: '#ffc928', lettuce: '#7fcf4a', tomato: '#e8392b', onion: '#efe3f5', pickle: '#6c9e2e', bacon: '#c2372a', egg: '#ffd23a', ice: '#dff4ff', ketchup: '#d8241a', mayo: '#fff6d8', bbq: '#6e2a10', bulgogi: '#5a3318',
};

/** 버거 품목 이름(변형 포함): '클래식 버거 (양파 추가)' */
function burgerName(kind: string): string {
  const base = MENU.burgers.find((b) => b.id === kind.split('|')[0])?.name ?? kind;
  const mod = kindMod(kind);
  return mod ? `${base} (${modName(mod)})` : base;
}

function canAddLayerOn(s: BoardState, spot: number, now: number): boolean {
  return canAddLayer({ ...s, selected: spot }, now);
}

/**
 * 보드 작업대: 조리대 앞에 선 1인칭 장면. 모든 조작은 물건을 직접 클릭합니다.
 * 규칙은 stations/board.ts에 있고 여기서는 입력·그리기만 합니다.
 */
export class BoardView {
  state: BoardState = createBoard();
  private msg: { text: string; until: number } | null = null;
  /** 안내 말이 떠 있는 동안(코치 말풍선이 가리지 않게) */
  get talking(): boolean {
    return !!this.msg && performance.now() < this.msg.until;
  }
  private els: Record<string, HTMLElement> = {};
  private busy = false;
  private hand: HTMLElement;
  private handTimer: ReturnType<typeof setTimeout> | null = null;
  private trails: SVGSVGElement[] = [];
  private ghost: HTMLElement;
  private dwell: { bin: string; timer: ReturnType<typeof setTimeout> } | null = null;
  private carry: Carry | null = null;
  /** 다 치웠을 때(동료 AI 한마디) */
  onClean: (() => void) | null = null;
  get messCount(): number {
    return this.mess.length;
  }
  /** 오늘 최고 콤보(정산 하이라이트) */
  bestCombo = 0;
  private combo = 0;
  /** 솔로 간소: 번이 늘 구워져 있음 */
  solo = false;
  /** 스테인리스 위 소스 자국(보기만, 점수 영향 없음). 한가할 때 행주로 닦아요. */
  private mess: { x: number; y: number; c: string; k: number }[] = [];
  private messKey = 0;
  private wipe: { n: number } | null = null;
  /** 오늘 닦은 자국 수 */
  wiped = 0;

  constructor(private root: HTMLElement, private t: Transport, private stage: HTMLElement, kit: Kit) {
    root.classList.add('board');
    for (const name of ['phu', 'toaster', 'spot0', 'spot1', 'chute', 'recipe', 'bins']) this.els[name] = el('div', `obj obj-${name}`, root);
    // 도마는 다시 그리는 내용과, 소스 자국을 그리는 고정 레이어를 따로 둡니다.
    for (const i of [0, 1]) {
      const box = this.els[`spot${i}`];
      this.els[`spot${i}`] = el('div', 'spot-content', box);
      this.trails[i] = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      this.trails[i].setAttribute('class', 'trail');
      box.appendChild(this.trails[i]);
    }
    this.ghost = kit.ghost;
    root.addEventListener('pointerdown', (ev) => this.onDown(ev), true);
    window.addEventListener('pointermove', (ev) => this.onMove(ev));
    window.addEventListener('pointerup', (ev) => this.onUp(ev));
    // 터치가 취소되면(전화·알림 등) 든 물건을 내려놓습니다.
    window.addEventListener('pointercancel', () => {
      this.lever = null; // 취소된 손가락이 레버를 쥔 채로 남으면, 다음 마우스 움직임에 혼자 내려가요
      if (this.wipe) this.endWipe();
      else if (this.carry) this.dropCarry();
    });
    window.addEventListener('contextmenu', (ev) => {
      if (this.carry) {
        ev.preventDefault();
        this.dropCarry();
      }
    });
    this.els.msg = el('div', 'board-msg', root);
    this.els.mess = el('div', 'mess-layer', root);
    this.els.rag = el('div', 'rag', root);
    this.els.rag.title = '행주: 누른 채 소스 자국 위를 문질러요';
    this.hand = kit.hand;
    delegate(root, (act, target) => {
      this.reach(target);
      this.act(act);
    });
  }

  reset(): void {
    const up = this.t.state().owned.upgrades;
    this.state = createBoard(BALANCE, up.toaster4 ? 4 : BALANCE.board.toasterSlots);
    this.mess = [];
    this.wiped = 0;
    this.drawMess();
  }

  /** 소스를 짜고 나면 가끔 도마 위 스테인리스에 자국이 튀어요(최대 6개). */
  private splat(color: string): void {
    if (this.mess.length >= 6 || Math.random() > 0.5) return;
    this.mess.push({ x: 280 + Math.random() * 490, y: 392 + Math.random() * 58, c: color, k: this.messKey++ });
    this.drawMess();
  }

  /** 점검용: 소스 자국 4개 */
  messy(): void {
    for (let i = 0; i < 4 && this.mess.length < 6; i++) this.mess.push({ x: 300 + i * 120, y: 400 + (i % 2) * 40, c: ['#d8241a', '#fff6d8', '#6e2a10'][i % 3], k: this.messKey++ });
    this.drawMess();
  }

  private drawMess(): void {
    this.els.mess.innerHTML = this.mess
      .map((m) => `<i class="splat" style="left:${m.x.toFixed(0)}px;top:${m.y.toFixed(0)}px;background:${m.c};rotate:${(m.k * 47) % 360}deg"></i>`)
      .join('');
    this.els.rag.classList.toggle('want', this.mess.length >= 3);
  }

  /** 행주를 문지르는 중: 행주 아래 자국을 지워요. */
  private wipeAt(cx: number, cy: number): void {
    // 보드 화면은 무대보다 옆으로 밀려 있을 수 있어요: 보드 기준 좌표로 계산
    const r = this.root.getBoundingClientRect();
    const sc = r.width / 1280;
    const p = { x: (cx - r.left) / sc, y: (cy - r.top) / sc };
    this.els.rag.style.transform = `translate(${(p.x - 605).toFixed(0)}px, ${(p.y - 354).toFixed(0)}px) rotate(${((p.x % 40) - 20) / 4}deg)`;
    const before = this.mess.length;
    this.mess = this.mess.filter((m) => Math.hypot(m.x - p.x, m.y - p.y) > 38);
    if (this.mess.length === before) return;
    this.wipe!.n += before - this.mess.length;
    this.wiped += before - this.mess.length;
    play('squeak');
    this.drawMess();
    if (this.mess.length === 0) this.pop(this.wipe!.n >= 2 ? `반짝반짝! ×${this.wipe!.n}` : '반짝!', cx, cy - 40, 'gold');
    if (this.mess.length === 0) this.onClean?.();
  }

  private endWipe(): void {
    this.wipe = null;
    this.els.rag.classList.remove('held');
    this.els.rag.style.transform = '';
  }

  /** 장갑 낀 손이 누른 물건으로 뻗었다가 돌아옵니다. */
  private reach(target: HTMLElement): void {
    const sr = this.stage.getBoundingClientRect();
    const scale = sr.width / 1280;
    const r = target.getBoundingClientRect();
    const x = (r.left + r.width / 2 - sr.left) / scale;
    const y = (r.top + r.height / 2 - sr.top) / scale;
    const tilt = (x - 640) / 40;
    this.hand.classList.remove('idle');
    this.hand.style.transform = `translate(${x - 60}px, ${y - 30}px) rotate(${tilt}deg)`;
    if (this.handTimer) clearTimeout(this.handTimer);
    this.handTimer = setTimeout(() => {
      this.hand.classList.add('idle');
      this.hand.style.transform = '';
    }, 380);
  }

  private now(): number {
    return this.t.state().time;
  }

  private ctx() {
    const s = this.t.state();
    const selling = sellingMenus(s.day, s.owned.menus);
    const open = Object.values(s.orders).filter((o) => o.state === 'open');
    const needed = new Set(Object.keys(computeShortage(open, s.pass, sharedBags(s), 'board')));
    return { now: s.time, selling: MENU.burgers.filter((b) => selling.has(b.id)), needed };
  }

  private canWork(): boolean {
    const p = this.t.state().phase;
    return p === 'prep' || p === 'open' || p === 'closing';
  }

  say(text: string): void {
    this.msg = { text, until: performance.now() + 1500 };
  }

  private dispatch(cmd: BoardCommand, quiet = false): boolean {
    const r = boardCommand(this.state, cmd, this.ctx());
    if (!r.ok) {
      if (!quiet) {
        play(r.sfx);
        if (r.error) this.say(r.error);
      }
      return false;
    }
    if (cmd.type === 'add' && r.sfx === 'place') playLayer(cmd.ingredient);
    else if (cmd.type === 'patty.add' && r.sfx === 'place') playLayer(cmd.pattyType);
    else play(r.sfx);
    this.state = r.state;
    for (const op of r.ops) void this.t.send(op);
    return true;
  }

  /** 뚜껑 PERFECT가 이어지면 연속 수를 보여 줍니다(놓치면 0). */
  private perfectStreak = 0;
  private crownResult(perfect: boolean | undefined, cx: number, cy: number): void {
    if (!perfect) {
      this.perfectStreak = 0;
      return;
    }
    this.perfectStreak++;
    this.pop(this.perfectStreak >= 2 ? `PERFECT ×${this.perfectStreak}` : 'PERFECT!', cx, cy, 'gold');
    if (this.perfectStreak >= 3) play('fanfare');
  }

  /** 포장지가 버거를 감싸며 접히는 연출 */
  private foldFx(cx: number, cy: number): void {
    const p = this.toStage(cx, cy);
    const d = el('div', 'fold-fx', this.stage);
    d.innerHTML = '<i class="f1"></i><i class="f2"></i><i class="f3"></i>';
    d.style.left = `${p.x}px`;
    d.style.top = `${p.y}px`;
    setTimeout(() => d.remove(), 650);
  }

  /** 필요한데 보관함에 없는 패티: 무엇을 기다리는지 보여 주고 프라이에 바로 알릴 수 있게 합니다. */
  private waitStrip(s: SharedState): string {
    if (s.phase !== 'open' && s.phase !== 'closing') return '';
    const w = waitingPatties(s);
    if (!w.length) return '';
    // 프라이가 굽는 중이면 몇 초 뒤 나오는지(게임 시각)도 보여 줘요.
    const eta = (t: string) => {
      const at = s.eta?.[t];
      if (at === undefined) return '';
      const left = Math.ceil(at - s.time);
      return left > 0 ? `<b class="wp-eta">${left}초</b>` : '<b class="wp-eta soon">곧!</b>';
    };
    const names = w.slice(0, 2).map((x) => `${chip(x.type, 's')}${esc(ingName(x.type).replace(' 패티', ''))}${x.need > 1 ? ` ×${x.need}` : ''}${eta(x.type)}`).join(' ');
    const btn = s.mode === 'solo' ? '<button class="wp-ping" data-act="go:fry">프라이로 ▶</button>' : `<button class="wp-ping" data-act="ping:patty">${performance.now() - this.pingAt < 8000 ? '알렸어요 ✓' : '알리기'}</button>`;
    return `<div class="wait-patty"><span title="보관함에 없는 패티">⏳ ${names}</span>${btn}</div>`;
  }

  private pingAt = -1e9;
  /** 솔로: 다른 자리로 바로 가기(앱이 연결) */
  goto: ((r: 'board' | 'fry' | 'counter') => void) | null = null;

  act(action: string): void {
    if (!this.canWork()) return;
    const [name, arg] = action.split(':');
    switch (name) {
      case 'go':
        this.goto?.(arg as 'fry');
        break;
      case 'ping':
        if (performance.now() - this.pingAt < 8000) break;
        this.pingAt = performance.now();
        void this.t.send({ type: 'ping', kind: arg as 'patty' });
        play('ding');
        break;
      case 'toaster':
        if (performance.now() - this.leverAt < 400) break; // 레버를 당긴 직후의 클릭은 무시
        this.dispatch({ type: 'toaster.load' });
        break;
      case 'crown': {
        const i = Number(arg);
        if (this.state.selected !== i) this.dispatch({ type: 'spot.select', spot: i });
        const r = boardCommand(this.state, { type: 'crown', dx: 0 }, this.ctx());
        if (this.dispatch({ type: 'crown', dx: 0 })) {
          const box = this.els[`spot${i}`].getBoundingClientRect();
          this.crownResult(r.perfect, box.left + box.width / 2, box.top + 40);
        }
        break;
      }
      case 'trash':
        if (this.dispatch({ type: 'spot.trash' })) this.combo = 0;
        break;
      case 'restock':
        this.dispatch({ type: 'restock', bin: arg });
        break;
      case 'defect.send':
        this.dispatch({ type: 'defect.send' });
        break;
      case 'defect.trash':
        this.dispatch({ type: 'defect.trash' });
        break;
    }
  }

  // ---------- 집어 들고 옮기기 ----------

  private toStage(x: number, y: number): { x: number; y: number; scale: number } {
    const r = this.stage.getBoundingClientRect();
    const scale = r.width / 1280;
    return { x: (x - r.left) / scale, y: (y - r.top) / scale, scale };
  }

  /** 토스터 레버: 누른 채 아래로 당기면 빈 칸을 한 번에 채움(그냥 누르면 한 개) */
  private lever: { y: number } | null = null;
  private leverAt = -1e9;
  private pulledAt = -1e9;
  /** 4구 토스터가 번을 저절로 넣은 때(레버가 혼자 내려가고 AUTO 표시) */
  private autoAt = -1e9;
  /** 보관함에 없어서 기다리던 패티 종류(도착 연출용) */
  private waited = new Set<string>();
  /** 기다리던 패티가 도착한 때(종류별, 트레이가 통통 튀어요) */
  private arrivedAt: Record<string, number> = {};
  /** 보관 시간이 지나 버려진 패티: 트레이 번호 → 언제, 무엇 */
  private tossed: Record<number, { t: number; type: string }> = {};

  /** 보관 시간이 지나 패티를 버렸을 때(앱이 알려 줌) 트레이에서 떨어지는 모습을 보여 줍니다. */
  tossPatty(slot: number, type: string): void {
    this.tossed[slot] = { t: performance.now(), type };
  }
  private onDown(ev: PointerEvent): void {
    if (ev.button !== 0) return;
    if (!this.carry && (ev.target as HTMLElement).closest('.rag')) {
      ev.stopPropagation();
      ev.preventDefault();
      this.wipe = { n: 0 };
      this.els.rag.classList.add('held');
      this.wipeAt(ev.clientX, ev.clientY);
      return;
    }
    if (!this.carry && (ev.target as HTMLElement).closest('.lever') && this.canWork()) {
      ev.stopPropagation();
      ev.preventDefault();
      this.lever = { y: ev.clientY };
      return;
    }
    if (this.carry) {
      // 손에 든 상태에서 누르면: 소스는 누른 채 짜기 시작, 나머지는 그 자리에 내려놓기
      ev.stopPropagation();
      ev.preventDefault();
      this.carry.held = true;
      const binEl = (ev.target as HTMLElement).closest<HTMLElement>('[data-src^="ing:"]');
      if (binEl && this.carry.src === 'handful') {
        this.grab(binEl.dataset.src!.slice(4));
        this.carry.startX = ev.clientX;
        this.carry.startY = ev.clientY;
        this.carry.moved = false;
        return;
      }
      if (this.carry.src.startsWith('sauce:')) {
        this.carry.startX = ev.clientX;
        this.carry.startY = ev.clientY;
        this.onMove(ev);
        return;
      }
      this.resolveDrop(ev.clientX, ev.clientY);
      return;
    }
    const srcEl = (ev.target as HTMLElement).closest<HTMLElement>('[data-src]');
    if (!srcEl || !this.canWork()) return;
    ev.stopPropagation();
    ev.preventDefault();
    const src = srcEl.dataset.src!;
    const [kind, arg] = src.split(':');
    if ((kind === 'ing' || kind === 'sauce') && this.state.bins[arg] === 0) {
      this.reach(srcEl);
      this.dispatch({ type: 'restock', bin: arg });
      return;
    }
    if (isLocked(this.state, this.now())) {
      play('error');
      this.say('재료 채우는 중이에요');
      return;
    }
    if (this.state.defect) {
      play('error');
      this.say('불량 버거를 먼저 처리하세요');
      return;
    }
    this.carry = { src: kind === 'ing' ? 'handful' : src, held: true, startX: ev.clientX, startY: ev.clientY, moved: false, handful: [], lastBin: null, squeeze: null };
    if (kind === 'ing') {
      this.grab(arg);
      return;
    }
    this.ghost.innerHTML = this.ghostHtml(src);
    this.ghost.className = `carry carry-${kind}`;
    play('place');
    this.follow(ev.clientX, ev.clientY);
  }

  /** 레일의 재료 하나를 손에 더 쥡니다. */
  private grab(ing: string): void {
    const c = this.carry;
    if (!c) return;
    const inHand = c.handful.filter((x) => x === ing).length;
    if (this.state.bins[ing] - inHand <= 0) {
      this.say(`${ingName(ing)}가 떨어졌어요`);
      return;
    }
    c.handful.push(ing);
    c.lastBin = ing;
    if (c.handful.length > 1) playSweep(c.handful.length);
    this.ghost.className = 'carry carry-handful';
    this.ghost.innerHTML = `<div class="handful">${c.handful.map((x, i) => `<span style="--i:${i}">${chip(x, 'l')}</span>`).join('')}</div>`;
    play('place');
  }

  private ghostHtml(src: string): string {
    const [kind, arg] = src.split(':');
    if (kind === 'ing' || kind === 'patty') return layer(arg);
    if (kind === 'bun') return layer('bun_bottom');
    if (kind === 'crown') return layer('bun_top');
    if (kind === 'sauce') return `<span class="bottle c-${arg}"></span>`;
    if (kind === 'burger') return `<div class="burger-art">${this.state.spots[Number(arg)].map((l) => layer(l.ing)).join('')}</div>`;
    return '';
  }

  private follow(cx: number, cy: number): void {
    const p = this.toStage(cx, cy);
    this.ghost.style.transform = `translate(${p.x}px, ${p.y}px)`;
    if (this.handTimer) clearTimeout(this.handTimer);
    this.hand.classList.remove('idle');
    this.hand.classList.add('holding');
    this.hand.style.transform = `translate(${p.x - 52}px, ${p.y + 6}px) rotate(${(p.x - 640) / 60}deg)`;
  }

  private onMove(ev: PointerEvent): void {
    if (this.wipe) {
      this.wipeAt(ev.clientX, ev.clientY);
      return;
    }
    if (this.lever && ev.clientY - this.lever.y > 26 * this.toStage(0, 0).scale) {
      this.lever = null;
      this.leverAt = performance.now();
      const before = this.state.toaster.filter((t) => t !== null).length;
      if (this.dispatch({ type: 'toaster.fill' })) {
        this.pulledAt = performance.now();
        const n = this.state.toaster.filter((t) => t !== null).length - before;
        if (n >= 2) this.pop(`철컥! 번 ×${n}`, ev.clientX, ev.clientY - 30, 'gold');
      }
      return;
    }
    const c = this.carry;
    if (!c) return;
    if (Math.hypot(ev.clientX - c.startX, ev.clientY - c.startY) > 8) c.moved = true;
    this.follow(ev.clientX, ev.clientY);
    if (c.src === 'handful' && c.held) {
      // 누른 채 레일 위를 쓸면 지나가는 재료를 하나씩 집습니다.
      // 스치기만 한 옆 통은 집지 않도록, 통 위에 잠깐(90ms) 머물러야 집습니다.
      const bin = this.binAt(ev.clientX, ev.clientY);
      if (bin !== this.dwell?.bin) {
        if (this.dwell) clearTimeout(this.dwell.timer);
        this.root.querySelectorAll('.bin.dwell').forEach((e) => e.classList.remove('dwell'));
        this.dwell = null;
        if (!bin) c.lastBin = null;
        else if (bin !== c.lastBin) {
          this.root.querySelector(`[data-src="ing:${bin}"]`)?.classList.add('dwell');
          this.dwell = {
            bin,
            timer: setTimeout(() => {
              if (this.carry === c && c.held && this.dwell?.bin === bin) this.grab(bin);
            }, DWELL_MS),
          };
        }
      }
      return;
    }
    if (!c.src.startsWith('sauce:') || !c.held) return;
    // 소스: 누른 채 버거 위를 좌우로 그으면 짜집니다.
    const spot = this.spotAt(ev.clientX, ev.clientY);
    const p = this.toStage(ev.clientX, ev.clientY);
    if (spot === null || !canAddLayerOn(this.state, spot, this.now())) {
      if (c.squeeze) this.cancelSqueeze();
      return;
    }
    const box = this.trails[spot].getBoundingClientRect();
    const lx = (ev.clientX - box.left) / p.scale;
    const ly = (ev.clientY - box.top) / p.scale;
    if (!c.squeeze || c.squeeze.spot !== spot) {
      this.cancelSqueeze();
      c.squeeze = { spot, len: 0, lastX: lx, lastY: ly, sumDx: 0, n: 0, pts: [], dir: 0, turns: 0, pivot: lx };
      play('place');
    }
    const q = c.squeeze;
    // 지그재그: 좌우 방향이 8px 이상 꺾일 때마다 한 번 (보기 좋은 소스 줄, 점수엔 영향 없음)
    const d = Math.sign(lx - q.pivot);
    if (d !== 0 && Math.abs(lx - q.pivot) >= 8) {
      if (q.dir !== 0 && d !== q.dir) q.turns++;
      q.dir = d;
      q.pivot = lx;
    } else if (d === q.dir) q.pivot = lx;
    q.len += Math.hypot(lx - q.lastX, ly - q.lastY);
    q.lastX = lx;
    q.lastY = ly;
    q.sumDx += lx - box.width / p.scale / 2;
    q.n++;
    q.pts.push(`${lx.toFixed(0)},${ly.toFixed(0)}`);
    const color = { ketchup: '#d8241a', mayo: '#fff6d8', bbq: '#6e2a10', bulgogi: '#5a3318' }[c.src.slice(6)] ?? '#d8241a';
    this.trails[spot].innerHTML = `<polyline points="${q.pts.join(' ')}" stroke="${color}" />`;
    this.trails[spot].style.setProperty('--fill', `${Math.min(1, q.len / SQUEEZE_LEN)}`);
    if (q.len >= SQUEEZE_LEN) {
      const sauce = c.src.slice(6);
      if (this.state.selected !== spot) this.dispatch({ type: 'spot.select', spot });
      const dx = this.clampDx(q.sumDx / q.n, spot);
      this.applyAdd({ type: 'add', ingredient: sauce, dx }, ev.clientX, ev.clientY);
      if (q.turns >= 2) this.pop(`지그재그 소스! ×${q.turns}`, ev.clientX, ev.clientY - 54, 'gold');
      this.splat(color);
      this.fadeTrail(spot);
      c.squeeze = null;
      this.endCarry();
    }
  }

  private cancelSqueeze(): void {
    const q = this.carry?.squeeze;
    if (q) this.fadeTrail(q.spot);
    if (this.carry) this.carry.squeeze = null;
  }

  private fadeTrail(spot: number): void {
    const t = this.trails[spot];
    t.classList.add('fade');
    setTimeout(() => {
      t.innerHTML = '';
      t.classList.remove('fade');
    }, 250);
  }

  private onUp(ev: PointerEvent): void {
    if (this.wipe) {
      if (this.wipe.n === 0 && this.mess.length === 0) this.say('지금은 깨끗해요');
      this.endWipe();
      return;
    }
    if (this.lever) {
      // 당기지 않고 놓으면 그냥 한 개
      this.lever = null;
      this.leverAt = performance.now();
      this.dispatch({ type: 'toaster.load' });
      return;
    }
    const c = this.carry;
    if (!c || !c.held) return;
    c.held = false;
    if (c.src.startsWith('sauce:')) {
      if (c.squeeze) {
        this.say('조금 더 길게 짜 주세요');
        this.cancelSqueeze();
      }
      if (c.moved && this.spotAt(ev.clientX, ev.clientY) === null) this.dropCarry();
      return; // 계속 손에 든 채로
    }
    if (c.src === 'handful' && (!c.moved || this.binAt(ev.clientX, ev.clientY))) return; // 계속 쥔 채로
    if (!c.moved && c.src.startsWith('crown:')) {
      // 뚜껑은 눌러도 덮여요(가운데에). 끌어서 버거 위에 놓으면 놓은 자리에 덮여 쌓인 쪽에 맞출 수 있어요.
      const act = c.src;
      this.endCarry();
      this.act(act);
      return;
    }
    if (!c.moved) {
      // 한 번 누르기: 버거의 맨 위를 누르면 되돌리기, 그 밖에는 손에 든 상태 유지
      if (c.src.startsWith('burger:')) {
        const i = Number(c.src.slice(7));
        this.endCarry();
        if (this.state.selected !== i) this.dispatch({ type: 'spot.select', spot: i });
        if (this.dispatch({ type: 'undo' })) this.pop('되돌림', ev.clientX, ev.clientY, 'dim');
      }
      return;
    }
    this.resolveDrop(ev.clientX, ev.clientY);
  }

  private binAt(cx: number, cy: number): string | null {
    for (const e of document.elementsFromPoint(cx, cy)) {
      const d = (e as HTMLElement).closest?.('[data-src^="ing:"]') as HTMLElement | null;
      if (d) return d.dataset.src!.slice(4);
    }
    return null;
  }

  private spotAt(cx: number, cy: number): number | null {
    for (const e of document.elementsFromPoint(cx, cy)) {
      const d = (e as HTMLElement).closest?.('[data-drop]') as HTMLElement | null;
      if (d?.dataset.drop?.startsWith('spot:')) return Number(d.dataset.drop.slice(5));
    }
    return null;
  }

  private dropAt(cx: number, cy: number): string | null {
    for (const e of document.elementsFromPoint(cx, cy)) {
      const d = (e as HTMLElement).closest?.('[data-drop]') as HTMLElement | null;
      if (d) return d.dataset.drop!;
    }
    return null;
  }

  private clampDx(dx: number, _spot: number): number {
    return Math.max(-110, Math.min(110, Math.round(dx)));
  }

  /** 도마 가운데에서 떨어진 거리(무대 px) */
  private dxOn(spot: number, cx: number): number {
    const r = (this.els[`spot${spot}`].parentElement as HTMLElement).getBoundingClientRect();
    const p = this.toStage(cx, 0);
    return this.clampDx((cx - (r.left + r.width / 2)) / p.scale, spot);
  }

  private resolveDrop(cx: number, cy: number): void {
    const c = this.carry!;
    const target = this.dropAt(cx, cy);
    const [kind, arg] = c.src.split(':');
    this.endCarry();
    if (!target) {
      this.pop('제자리에', cx, cy, 'dim');
      return;
    }
    const [tk, tv] = target.split(':');
    if (tk === 'spot') {
      const i = Number(tv);
      if (this.state.selected !== i) this.dispatch({ type: 'spot.select', spot: i });
      const dx = this.dxOn(i, cx);
      if (c.src === 'handful') this.dropHandful(c.handful, cx, cy);
      else if (kind === 'patty') void this.takePatty(arg, dx, cx, cy);
      else if (kind === 'bun') {
        if (this.dispatch({ type: 'bun.place' })) this.land(cx, cy, '#e0a85a');
      } else if (kind === 'crown') {
        const r = boardCommand(this.state, { type: 'crown', dx }, this.ctx());
        if (r.spilled) {
          this.perfectStreak = 0;
          this.spill(cx, cy, '뚜껑이 미끄러졌어요');
        }
        else if (this.dispatch({ type: 'crown', dx })) {
          this.land(cx, cy, '#e3a24d');
          this.crownResult(r.perfect, cx, cy - 40);
        }
      } else if (kind === 'burger' && Number(arg) !== i) this.say('다 만든 버거는 슈트로 밀어 보내요');
      return;
    }
    if (kind === 'burger') {
      const i = Number(arg);
      if (this.state.selected !== i) this.dispatch({ type: 'spot.select', spot: i });
      if (tk === 'chute') this.wrapBurger(cx, cy);
      else if (tk === 'trash') {
        if (this.dispatch({ type: 'spot.trash' })) {
          this.combo = 0;
          this.pop('버림', cx, cy, 'dim');
        }
      }
      return;
    }
    if (c.src === 'handful' && tk !== 'spot') {
      this.pop('제자리에', cx, cy, 'dim');
      return;
    }
    this.pop('여기엔 못 놓아요', cx, cy, 'dim');
  }

  /** 쥔 재료를 한꺼번에 버거 위에 올립니다. */
  private dropHandful(list: string[], cx: number, cy: number): void {
    let n = 0;
    for (const ing of list) {
      const dx = Math.round((Math.random() - 0.5) * 2 * JITTER);
      const r = boardCommand(this.state, { type: 'add', ingredient: ing, dx }, this.ctx());
      if (!r.ok) {
        if (n === 0) this.dispatch({ type: 'add', ingredient: ing, dx });
        break;
      }
      this.dispatch({ type: 'add', ingredient: ing, dx });
      n++;
    }
    if (n > 0) {
      this.land(cx, cy, CRUMB[list[0]] ?? '#c98d4f');
      if (n >= 3) this.pop(`한 번에 ${n}개!`, cx, cy - 30, 'hot');
    }
  }

  private wrapBurger(cx: number, cy: number): void {
    const before = this.state.spots[this.state.selected];
    const perfect = isPerfect(before);
    const fresh = isFreshBurger(before, this.now());
    const r = boardCommand(this.state, { type: 'wrap' }, this.ctx());
    if (!this.dispatch({ type: 'wrap' })) return;
    if (r.state.defect) {
      this.combo = 0;
      this.shake();
      return;
    }
    this.combo++;
    this.bestCombo = Math.max(this.bestCombo, this.combo);
    this.foldFx(cx, cy);
    const put = r.ops.find((o) => o.type === 'pass.put');
    const name = put && put.type === 'pass.put' ? burgerName(put.kind) : '';
    this.els.chute.querySelector('.chute-slide')?.classList.add('whoosh');
    this.pop(`${name} 완성!`, cx, cy - 20, 'big');
    if (perfect) this.pop('깔끔하게!', cx, cy - 64, 'gold');
    if (fresh) this.pop('갓 구움 +300', cx + 60, cy + 10, 'hot');
    if (this.combo >= 2) this.pop(`콤보 ×${this.combo}`, 640, 300, 'combo');
  }

  private applyAdd(cmd: BoardCommand, cx: number, cy: number): void {
    const r = boardCommand(this.state, cmd, this.ctx());
    if (!this.dispatch(cmd)) return;
    if (r.spilled) this.spill(cx, cy, '떨어졌어요!');
    else if (cmd.type === 'add') this.land(cx, cy, CRUMB[cmd.ingredient] ?? '#c98d4f');
  }

  private spill(cx: number, cy: number, text: string): void {
    this.combo = 0;
    this.shake();
    this.pop(text, cx, cy, 'bad');
    play('trash');
  }

  private land(cx: number, cy: number, color: string): void {
    const p = this.toStage(cx, cy);
    for (let k = 0; k < 7; k++) {
      const d = el('i', 'crumb', this.stage);
      // 화면 가장자리에서 글자가 잘리지 않게 안쪽으로 당깁니다.
    d.style.left = `${Math.min(1280 - 150, Math.max(150, p.x))}px`;
      d.style.top = `${p.y}px`;
      d.style.background = color;
      d.style.setProperty('--vx', `${(Math.random() - 0.5) * 120}px`);
      d.style.setProperty('--vy', `${-30 - Math.random() * 50}px`);
      setTimeout(() => d.remove(), 600);
    }
  }

  private pop(text: string, cx: number, cy: number, cls = ''): void {
    const p = cx > 2000 ? { x: cx, y: cy } : cls === 'combo' ? { x: cx, y: cy } : this.toStage(cx, cy);
    const d = el('div', `pop ${cls}`, this.stage);
    d.textContent = text;
    d.style.left = `${p.x}px`;
    d.style.top = `${p.y}px`;
    setTimeout(() => d.remove(), 1100);
  }

  private shake(): void {
    this.stage.classList.remove('jolt');
    void this.stage.offsetWidth;
    this.stage.classList.add('jolt');
  }

  private endCarry(): void {
    this.carry = null;
    if (this.dwell) clearTimeout(this.dwell.timer);
    this.dwell = null;
    this.root.querySelectorAll('.bin.dwell').forEach((e) => e.classList.remove('dwell'));
    this.ghost.className = 'carry hidden';
    this.hand.classList.remove('holding');
    this.hand.classList.add('idle');
    this.hand.style.transform = '';
  }

  /** 손에 든 것을 제자리에 돌려놓기 */
  private dropCarry(): void {
    this.cancelSqueeze();
    this.endCarry();
  }

  /** 패티는 공유물(PHU)이라 호스트에 꺼내기를 요청한 뒤 올립니다. */
  private async takePatty(type: string, dx: number, cx: number, cy: number): Promise<void> {
    if (this.busy) return;
    if (!canAddLayer(this.state, this.now())) {
      this.dispatch({ type: 'patty.add', pattyType: type, enteredAt: 0 });
      return;
    }
    this.busy = true;
    try {
      const r = await this.t.send({ type: 'phu.take', pattyType: type });
      if (!r.ok) {
        play('error');
        this.say(`${ingName(type)}가 없어요`);
        return;
      }
      const cmd: BoardCommand = { type: 'patty.add', pattyType: type, enteredAt: r.data as number, dx };
      const res = boardCommand(this.state, cmd, this.ctx());
      if (!this.dispatch(cmd)) {
        void this.t.send({ type: 'phu.return', pattyType: type, enteredAt: r.data as number });
      } else if (res.spilled) this.spill(cx, cy, '패티가 떨어졌어요!');
      else this.land(cx, cy, '#5d3418');
    } finally {
      this.busy = false;
    }
  }

  render(shared: SharedState): void {
    const now = shared.time;
    const bal0 = BALANCE;
    // 혼자 영업·토스터 4칸: 받침이 비어 가면 번이 저절로 토스터에 들어가요.
    const autoToast = this.solo || (!!shared.owned.upgrades.toaster4 && shared.phase !== 'closing');
    if (autoToast && this.canWork()) {
      const st = this.state;
      const loading = st.toaster.filter((t) => t !== null).length;
      if (st.rack + loading < bal0.board.rackMax && st.bins.bun > 0 && st.toaster.some((t) => t === null) && this.dispatch({ type: 'toaster.load' }, true) && !this.solo) {
        this.autoAt = this.pulledAt = performance.now();
      }
    }
    if (this.solo && this.canWork()) {
      this.state = { ...this.state, toaster: this.state.toaster.map((t) => (t === null ? null : Math.min(t, now))) };
    }
    const rackBefore = this.state.rack;
    this.state = updateBoard(this.state, now);
    if (this.state.rack > rackBefore && this.canWork() && this.root.getBoundingClientRect().width > 0) {
      play('toast');
      // 번이 튀어 오르면 토스터 위로 빵가루가 살짝 흩날려요.
      const tr = this.root.querySelector('.toaster-body')?.getBoundingClientRect();
      if (tr) this.land(tr.left + tr.width / 2, tr.top + 6, '#d9a45b');
    }
    const s = this.state;
    const bal = BALANCE;
    const locked = isLocked(s, now);
    this.root.classList.toggle('locked', locked);

    // 기다리던 패티가 보관함에 들어오면: "도착!" 팝 + 딩 + 트레이가 통통
    if (shared.phase === 'open' || shared.phase === 'closing') {
      const waitingNow = new Set(waitingPatties(shared).map((w) => w.type));
      for (const t of this.waited) {
        if (waitingNow.has(t) || !shared.phu.some((x) => x.type === t && x.patties.length > 0)) continue;
        this.arrivedAt[t] = performance.now();
        play('ding');
        const r = this.els.phu.getBoundingClientRect();
        if (r.width > 0) this.pop(`${ingName(t)} 도착!`, r.left + r.width / 2, r.top + 40, 'gold');
      }
      this.waited = waitingNow;
    } else this.waited.clear();

    // 패티 보관함(UHC): 트레이마다 보관 시간 색 표시
    const ph = bal.phu;
    setHtml(
      this.els.phu,
      `<div class="uhc"><div class="uhc-top">패티 보관함</div>${this.waitStrip(shared)}${shared.phu
        .map((slot, si) => {
          const oldest = slot.patties[0];
          const age = oldest ? now - oldest.enteredAt : 0;
          const ts = this.tossed[si];
          const toss = ts ? tossHtml(chip(ts.type, 'l'), ts.t) : '';
          // 다 익은 같은 종류 패티가 프라이에서 기다리는데 칸이 꽉 찼어요(바스켓 패티는 10초 뒤 타요)
          const doneAt = slot.type ? shared.eta?.[slot.type] : undefined;
          const jammed = doneAt !== undefined && doneAt <= now && slot.patties.length >= ph.capacity;
          const stage = !oldest ? '' : age <= ph.freshSeconds ? 'fresh' : age <= ph.warnSeconds ? 'warn' : 'old';
          const left = oldest && ph.holdSeconds > 0 ? Math.max(0, Math.ceil(ph.holdSeconds - age)) : null;
          const patties = slot.patties.map((_p, i) => `<span class="pp" style="--i:${i}">${chip(slot.type!, 'l')}</span>`).join('');
          const arrived = slot.type && performance.now() - (this.arrivedAt[slot.type] ?? -1e9) < 700 ? 'arrived' : '';
          const hop = arrived ? ` style="translate:0 ${hopY(this.arrivedAt[slot.type!]).toFixed(1)}px"` : '';
          return `<div class="drawer ${slot.type ? 'has' : ''} ${stage} ${arrived}"${hop} ${slot.type ? `data-src="patty:${slot.type}"` : ''}>
            <div class="pile">${patties}${toss}</div>
            <div class="dlabel">${slot.type ? esc(ingName(slot.type)) : '빈 트레이'}</div>
            ${left !== null ? `<div class="timer"><i style="width:${(left / ph.holdSeconds) * 100}%"></i></div>` : ''}
            ${left !== null && left <= 20 ? `<div class="expire-tag">${left}초 뒤 폐기</div>` : jammed ? '<div class="expire-tag jam-tag">새 패티가 못 들어와요 · 먼저 써요</div>' : ''}
            ${stage === 'old' ? '<div class="smoke"></div>' : ''}
          </div>`;
        })
        .join('')}</div>`,
    );

    // 토스터와 구운 번 받침
    const slots = s.toaster
      .map((doneAt) => {
        if (doneAt === null) return `<div class="tslot"></div>`;
        const left = Math.max(0, doneAt - now);
        const pct = Math.round((1 - left / bal.board.toastSeconds) * 100);
        return `<div class="tslot on"><div class="tbun" style="--p:${pct}; --up:${left <= 0 ? 1 : 0}"></div><div class="tglow"></div></div>`;
      })
      .join('');
    const crisp = s.rackAt.length > 0 && now - s.rackAt[0] <= bal.board.perfectToastWindow;
    const rack = Array.from({ length: bal.board.rackMax }, (_, i) => (i < s.rack ? `<div class="rbun">${layer('bun_bottom')}</div>` : '')).join('');
    setHtml(
      this.els.toaster,
      `<div class="toaster-body ${performance.now() - this.autoAt < 900 ? 'auto' : ''}" data-act="toaster"><div class="tslots">${slots}</div><div class="lever-groove"></div><div class="lever ${performance.now() - this.pulledAt < 350 ? 'pulled' : ''}" title="아래로 당기면 한 번에"></div><div class="tag">${performance.now() - this.autoAt < 900 ? 'AUTO' : 'TOAST'}</div></div>
       <div class="tray-rack ${crisp ? 'crisp' : ''}" ${s.rack > 0 ? 'data-src="bun"' : ''}>${rack || '<span class="hint">구운 번</span>'}</div>
       <div class="bun-cart"><b>${s.bins.bun}</b> 번 ${s.bins.bun <= 3 ? `<button class="tab ${s.lockBin === 'bun' ? 'on' : 'warn'}" data-act="restock:bun">${s.lockBin === 'bun' ? '채우는 중' : '채우기'}</button>` : ''}</div>`,
    );

    // 포장지 두 자리: 포장지 위에서 바로 조립합니다.
    for (let i = 0; i < s.spots.length; i++) {
      const stack = s.spots[i];
      const sel = s.selected === i;
      const defect = s.defect?.spot === i;
      const fresh = stack.length > 0 && isFreshBurger(stack, now);
      const layers = stack.map((l, j) => layer(l.ing, j === stack.length - 1 ? 'new' : '', l.dx ?? 0)).join('');
      const lean = (stack.at(-1)?.dx ?? 0) / 14;
      const done = stack.at(-1)?.ing === 'bun_top';
      const crownReady = stack.length > 0 && !done && !defect;
      let hint = '';
      if (stack.length === 0) hint = s.rack > 0 ? '구운 번을 끌어오세요' : sel ? '토스터를 눌러 번을 구우세요' : '';
      else if (done && !defect) hint = '슈트로 밀어 보내세요 →';
      // 만드는 중인 버거 꼬리표: 변경 주문(피클 빼기 등)을 KDS까지 안 봐도 알 수 있게
      let tag = '';
      if (stack.length >= 2 && !done && !defect) {
        const t = boardTarget(stack.map((l) => l.ing), shared);
        if (t) {
          const base = MENU.burgers.find((b) => b.id === t.kind.split('|')[0])?.name ?? t.kind;
          const mod = kindMod(t.kind);
          tag = `<div class="build-tag">${esc(base)}${mod ? ` <em>${esc(modName(mod))}</em>` : ''}<small>${t.left > 1 ? `남은 재료 ${t.left - 1}개 + 뚜껑` : '뚜껑만 덮으면 끝'}</small></div>`;
        } else tag = '<div class="build-tag off">주문에 없는 조합이에요</div>';
      }
      let defectBox = '';
      if (defect) {
        const name = burgerName(s.defect!.kind);
        const head = s.defect!.unordered
          ? `<b>지금 주문에 없는 버거예요</b><p>${esc(name)} · 재료를 다시 확인하세요</p>`
          : `<b>주문과 다른 버거예요</b><p>내보내면 ${esc(name)}(으)로 나가고 환불돼요</p>`;
        defectBox = `<div class="defect-pop">${head}
          <div class="dbtns"><button class="arcade yellow" data-act="defect.send">그냥 보내기</button><button class="arcade grey" data-act="defect.trash">버리기</button></div></div>`;
      }
      setHtml(
        this.els[`spot${i}`],
        `<div class="wrapper ${sel ? 'selected' : ''} ${defect ? 'defect' : ''}" data-drop="spot:${i}"><div class="paper-sheet"></div></div>
         <div class="stack ${stack.length ? 'has' : ''} ${Math.abs(lean) > 2 ? 'wobbly' : ''}" style="--lean:${lean.toFixed(1)}deg" ${stack.length ? `data-src="burger:${i}" data-drop="spot:${i}"` : ''}>${layers}</div>
         ${crownReady ? `<div class="crown-side" data-act="crown:${i}" data-src="crown:${i}">${layer('bun_top')}<span>뚜껑 덮기</span></div>` : ''}
         ${hint ? `<div class="cut-hint ${done ? 'top-hint' : ''}">${hint}</div>` : ''}
         ${fresh ? '<div class="fresh-tag">갓 구움!</div>' : ''}
         ${tag}${defectBox}`,
      );
    }

    // 전달 슈트: 완성품이 쌓여 카운터로 넘어갑니다.
    const passBurgers = shared.pass.filter((p) => p.kind.startsWith('burger:')).length;
    setHtml(
      this.els.chute,
      `<div class="chute-slide" data-drop="chute"><div class="chute-lip"></div>
        <div class="wrapped-pile">${Array.from({ length: Math.min(passBurgers, 6) }, (_, k) => `<span class="wrapped" style="--k:${k}"></span>`).join('')}</div>
        <div class="chute-label">슈트 → 카운터 <b>${passBurgers}</b></div></div>
       ${trashHtml(shared.dayStats.wasted, '', 'data-drop="trash" data-act="trash"')}`,
    );

    // 벽에 붙인 레시피 카드
    setHtml(
      this.els.recipe,
      `<div class="card-paper"><div class="tape"></div><div class="rc-title">레시피</div>${this.ctx()
        .selling.map((b) => `<div class="recipe${shared.featured === b.id ? ' featured' : ''}"><span class="rn">${shared.featured === b.id ? '★ ' : ''}${esc(b.name)}</span><span class="rc">${b.recipe.slice(1, -1).map((r) => chip(r, 's')).join('')}</span></div>`)
        .join('')}<div class="rc-foot">재료 순서는 상관없어요</div></div>`,
    );

    // 앞쪽 재료 레일
    const used = new Set(this.ctx().selling.flatMap((m) => m.recipe));
    const bins = BIN_ORDER.filter((b) => !EXTRA_BINS.has(b) || used.has(b)).map((b) => {
      const cap = (bal.board.bins as Record<string, number>)[b];
      const n = s.bins[b];
      const low = n <= Math.ceil(cap / 4);
      const restocking = s.lockBin === b;
      const show = Math.min(n, SAUCES.has(b) ? 1 : 7);
      const pieces = Array.from({ length: show }, (_, k) => `<span class="pc" style="--k:${k}">${chip(b, 'l')}</span>`).join('');
      return `<div class="bin ${n === 0 ? 'out' : ''} ${SAUCES.has(b) ? 'sauce' : ''}" data-src="${SAUCES.has(b) ? 'sauce' : 'ing'}:${b}">
          <div class="bin-in">${SAUCES.has(b) ? `<span class="bottle c-${b}"></span>` : pieces}</div>
          <div class="bin-lip">${esc(ingName(b))}<b>${n}</b></div>
          ${restocking ? restockHtml(1 - (s.lockUntil - now) / bal.board.restockSeconds) : low ? `<button class="tab warn" data-act="restock:${b}">${n === 0 ? '눌러서 채우기' : '채우기'}</button>` : ''}
        </div>`;
    }).join('');
    setHtml(this.els.bins, bins);

    const m = this.msg && performance.now() < this.msg.until ? this.msg.text : locked ? `재료 채우는 중… ${(s.lockUntil - now).toFixed(1)}초` : '';
    setHtml(this.els.msg, m ? `<span>${esc(m)}</span>` : '');
  }
}
