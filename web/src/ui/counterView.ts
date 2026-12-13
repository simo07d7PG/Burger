import { BALANCE, EVENTS, MENU, dayDef } from '../data';
import type { Transport } from '../net/transport';
import { entryName, kindName, kindRole, sellingMenus } from '../shared/orders';
import type { Item, Order, SharedState } from '../shared/types';
import { packMissing } from './coach';
import { counterCommand, createCounter, cupKind, dessertKind, dessertReady, GOOD_FILL, passPlan, PERFECT_FILL, SHAKE_MAX, SHAKE_PERFECT, type CounterCommand, type CounterResult, type CounterState, type CupSize } from '../stations/counter';
import { delegate, el, esc, setHtml, trashHtml, won } from './dom';
import { CHANNEL_NAME } from './format';
import { Wiggle, type Kit } from './kit';
import { play, playSweep, stream } from './sfx';

interface Carry {
  src: string;
  held: boolean;
  startX: number;
  startY: number;
  moved: boolean;
  /** 컵·콘을 노즐 아래 대고 채우는 중 */
  pourAt: string | null;
  /** 지금 손이 머무는 노즐과 머물기 시작한 시각(스치기 방지) */
  overAt?: string | null;
  overSince?: number;
  /** 끌지 않고 떼면 실행할 버튼 동작 */
  tapAct: string | null;
  /** 말풍선 주문 줄을 쓸어 담은 목록(req의 인덱스 또는 'ch') */
  reqs?: string[];
  /** 전달대를 쓸어 모은 품목 종류 */
  picks?: string[];
  /** 셰이크를 좌우로 흔드는 중 */
  shake?: Wiggle;
  /** 뚜껑 버튼을 누른 채 훑으며 덮은 컵 자리 */
  lids?: number[];
  /** 시럽 병을 든 채 콘 위를 지그재그로 오간 횟수(방향 바뀜)와 마지막 위치 */
  zig?: { turns: number; lastX: number; dir: number; drops: number };
}

const FLAVORS = MENU.drinks.flavors.map((f) => f.id);
const FLAVOR_NAME: Record<string, string> = Object.fromEntries(MENU.drinks.flavors.map((f) => [f.id, f.name]));
const DRIP_MS = 900;
const FLAVOR_COLOR: Record<string, string> = { cola: '#4a1f10', zero: '#1d1d1d', cider: '#e9f5d0' };
const SYRUP_COLOR: Record<string, string> = { choco: '#4a2412', straw: '#e8476a' };
const HAIR = ['#2b1810', '#6b3a1e', '#d9a441', '#1d1d1d', '#a23a2a', '#7a7a7a'];
const SKIN = ['#f6d2b0', '#e8b48a', '#c98d5f', '#a86b43'];
/** 노즐 위에 이만큼 머물러야 따르기 시작(지나가며 스친 노즐 맛이 섞이지 않게) */
const POUR_DWELL_MS = 140;

/** 품목 하나의 작은 그림 */
export function itemIcon(kind: string): string {
  if (kind.startsWith('burger:')) return '<span class="wrapped mini"></span>';
  if (kind.startsWith('fries:')) return `<span class="fbox mini s-${kind.slice(6)}"></span>`;
  if (kind.startsWith('side:')) return `<span class="sbox mini side-${kind.slice(5)}"><span class="fr fr-${kind.slice(5)}"><i></i><i></i><i></i></span></span>`;
  if (kind.startsWith('drink:')) {
    const [, f, size] = kind.split(':');
    return `<span class="cup mini s-${size}" style="--drink:${FLAVOR_COLOR[f] ?? '#4a1f10'}"><i style="--f:1"></i><b class="lid"></b></span>`;
  }
  if (kind.startsWith('dessert:shake')) return `<span class="shake mini syrup" style="--syrup:${SYRUP_COLOR[kind.split(':')[2]] ?? '#4a2412'}"><i style="--f:1"></i><s></s></span>`;
  if (kind.startsWith('dessert:sundae')) return `<span class="sundae mini syrup" style="--syrup:${SYRUP_COLOR[kind.split(':')[2]] ?? '#4a2412'}"><i style="--f:1"></i></span>`;
  if (kind.startsWith('dessert:')) return '<span class="cone mini"><i style="--f:1"></i></span>';
  return '';
}

/**
 * 카운터 작업대: 1인칭으로 손님을 마주 보는 계산대.
 * 말풍선의 주문을 POS로 끌어 입력하고, 음료·콘을 노즐 아래 대고 채우고, 전달대 물건을 쟁반·봉투에 담아 손님에게 건넵니다.
 */
/** 오늘의 이벤트 포스터(창밖 벽): 비·축제는 풍경으로, 나머지는 붙여 둔 종이로 보여요 */
const EV_POSTER: Record<string, string> = {
  sale: '<div class="ev-poster p-sale"><b>재료 특가</b><span>오늘 20% ↓</span></div>',
  critics: '<div class="ev-poster p-critics"><b>평론가 주간</b><span>★ 맛 평가 중 ★</span></div>',
  tasting: '<div class="ev-poster p-tasting"><b>신메뉴 시식</b><span>오늘의 버거 +300원</span></div>',
};

export class CounterView {
  state: CounterState = createCounter();
  /** 전달대에서 이미 본 물건 id(새로 넘어온 것 연출용) */
  private passSeen = new Set<number>();
  /** 오래 기다려 경적을 울린 기사님 */
  private honked = new Set<number>();
  private passNew: Record<string, number> = {};
  private passWanted: Record<string, number> = {};
  private passInit = false;
  /** POS에 찍던 주문의 손님(맨 앞 손님이 떠나면 POS를 비웁니다) */
  private posFor = -1;
  private lastPour: Record<string, number> = {};
  private wasPouring = false;
  private wasSoft = false;
  private els: Record<string, HTMLElement> = {};
  /** 팁 항아리: 지난 렌더의 팁 (늘면 동전이 떨어집니다) */
  private jarTips = -1;
  private jarCoinAt = -1e9;
  private carry: Carry | null = null;
  private msg: { text: string; until: number } | null = null;
  /** 안내 말이 떠 있는 동안(코치 말풍선이 가리지 않게) */
  get talking(): boolean {
    return !!this.msg && performance.now() < this.msg.until;
  }
  private lastFrame = performance.now();
  /** 덜 담긴 용기를 건네려 할 때 한 번 더 확인 */
  private confirmGive: { spot: number; until: number } | null = null;
  private combo = 0;
  /** 오늘 최고 콤보(정산 하이라이트) */
  bestCombo = 0;
  /** 방금 건넨 주문: 손님 반응 연출 */
  private served: { at: number; ok: boolean; channel: string; kind?: string; zone?: string; perfect?: boolean } | null = null;
  active = false;
  /** 솔로 간소: 포장 도움 표시 켬(접수는 호스트가 자동) */
  solo = false;

  alerts(): number {
    return this.state.cups.filter((c) => c && !c.lid && c.fill >= GOOD_FILL).length + this.state.packs.filter(Boolean).length;
  }

  constructor(private root: HTMLElement, private t: Transport, private kit: Kit) {
    root.classList.add('counter');
    for (const name of ['window', 'pos', 'drinks', 'cone', 'pass', 'rail', 'packs', 'delivery', 'tipjar']) this.els[name] = el('div', `obj obj-${name}`, root);
    this.els.msg = el('div', 'board-msg counter-msg', root);
    root.addEventListener('pointerdown', (ev) => this.onDown(ev), true);
    window.addEventListener('pointermove', (ev) => this.onMove(ev));
    window.addEventListener('pointerup', (ev) => this.onUp(ev));
    // 터치가 취소되면(전화·알림 등) 든 물건을 내려놓습니다.
    window.addEventListener('pointercancel', () => this.active && this.carry && this.endCarry());
    window.addEventListener('contextmenu', (ev) => {
      if (this.active && this.carry) {
        ev.preventDefault();
        this.endCarry();
      }
    });
    delegate(root, (act, target) => {
      kit.reach(target);
      this.act(act, target);
    });
  }

  reset(): void {
    const up = this.t.state().owned.upgrades;
    this.state = { ...createCounter(BALANCE, BALANCE.counter.cupSlots + (up.dispenser ? 2 : 0), BALANCE.counter.bags + (up.packStation ?? 0)), ...(up.dispenser ? { autoLid: true } : {}) };
    this.endCarry();
  }

  private now(): number {
    return this.t.state().time;
  }

  private canWork(): boolean {
    const p = this.t.state().phase;
    return p === 'prep' || p === 'open' || p === 'closing';
  }

  private say(text: string): void {
    this.msg = { text, until: performance.now() + 1600 };
  }

  private run(cmd: CounterCommand, quiet = false): CounterResult | null {
    const r = counterCommand(this.state, cmd, this.now());
    if (!r.ok) {
      if (!quiet) {
        play(r.sfx);
        if (r.error) this.say(r.error);
      }
      return null;
    }
    play(r.sfx);
    this.state = r.state;
    for (const op of r.ops) void this.t.send(op);
    return r;
  }

  private act(action: string, target: HTMLElement): void {
    if (!this.canWork()) return;
    const [name, arg] = action.split(':');
    const r = target.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top;
    switch (name) {
      case 'pay':
        void this.pay(cx, cy);
        break;
      case 'posclear':
        this.run({ type: 'pos.clear' });
        break;
      case 'posrm':
        this.run({ type: 'pos.remove', index: Number(arg) });
        break;
      case 'ch':
        this.run({ type: 'pos.channel', channel: arg as 'dine' | 'take' });
        break;
      case 'open': {
        const spot = this.state.packs.findIndex((p) => p === null);
        if (spot < 0) return void this.say('포장 자리가 다 찼어요');
        this.run({ type: 'pack.open', spot, orderId: Number(arg) });
        break;
      }
      case 'lid': {
        // 누른 채 훑는 중이면 첫 컵은 여기서 덮이고, 나머지는 손이 지나갈 때 덮여요.
        this.lidCup(Number(arg), cx, cy);
        break;
      }
      case 'unpack': {
        const [spot, idx] = arg.split('.').map(Number);
        const item = this.state.packs[spot]?.items[idx];
        if (!item) return;
        if (this.run({ type: 'pack.remove', spot, index: idx })) {
          if (item.id >= 0) void this.t.send({ type: 'pass.return', item });
          else this.say('음료·디저트는 버렸어요');
        }
        break;
      }
      case 'hand':
        this.handover(Number(arg), cx, cy);
        break;
      case 'syrup':
        if (this.run({ type: 'cone.syrup', flavor: arg })) this.kit.land(cx, cy + 40, SYRUP_COLOR[arg], 8);
        break;
      case 'pause':
        void this.t.send({ type: 'delivery.pause', on: !this.t.state().deliveryPaused });
        break;
    }
  }

  private async pay(cx: number, cy: number): Promise<void> {
    const s = this.t.state();
    const c = s.line[0];
    if (!c) return void this.say('기다리는 손님이 없어요');
    if (this.state.pos.length === 0) return void this.say('말풍선의 주문을 POS로 끌어 오세요');
    const r = await this.t.send({ type: 'order.submit', customerId: c.id, entries: this.state.pos, channel: this.state.posChannel });
    if (!r.ok) {
      this.run({ type: 'pos.reject' });
      this.kit.shake();
      this.say(r.error === 'mismatch' ? '주문과 달라요! 말풍선을 다시 보세요' : '결제 실패');
      return;
    }
    this.printSlip(Number(r.data));
    this.run({ type: 'pos.clear' });
    this.kit.pop(`주문 ${r.data} 접수!`, cx, cy - 20, 'big');
    play('register');
  }

  /** 결제가 끝나면 POS 위로 영수증이 찌익 올라왔다가 떨어집니다 (화면 연출만, 조작은 막지 않아요). */
  private printSlip(orderId: number): void {
    const o = this.t.state().orders[orderId];
    const pos = this.state.pos;
    const lines = pos.slice(0, 3).map((e) => `<li>${esc(entryName(e))}</li>`).join('') + (pos.length > 3 ? `<li>외 ${pos.length - 3}줄</li>` : '');
    const slip = el('div', 'pos-receipt', this.root);
    slip.dataset.k = String(orderId);
    slip.innerHTML = `<b>BURGER TOWN</b><em>#${orderId} · ${CHANNEL_NAME[this.state.posChannel]}</em><ul>${lines}</ul><i>합계 ${o ? won(o.price) : ''}</i>`;
    setTimeout(() => slip.remove(), 2600);
  }

  /** 다 담은 배달 봉투를 기다리던 기사님께 바로: 선반에 올리고 곧장 건넵니다. */
  private giveDirect(spot: number, orderId: number, driverId: number, cx: number, cy: number): void {
    const d = this.t.state().drivers.find((x) => x.id === driverId);
    if (d && d.orderId !== orderId) {
      play('error');
      return void this.say(`${d.orderId}번 기사님이에요 · 이 봉투는 ${orderId}번`);
    }
    this.handover(spot, cx, cy);
    if (!this.t.state().deliveryShelf.some((b) => b.orderId === orderId)) return;
    void this.t.send({ type: 'driver.give', driverId, orderId }).then((r) => {
      if (!r.ok) return;
      this.msg = null;
      this.kit.pop('바로 출발!', cx, cy - 40, 'gold');
      try {
        localStorage.setItem('bt.deliv', '1');
      } catch {
        /* 저장 못 해도 괜찮음 */
      }
    });
  }

  private handover(spot: number, cx: number, cy: number): void {
    const p = this.state.packs[spot];
    if (!p) return;
    const ord = this.t.state().orders[p.orderId];
    const miss = ord ? packMissing(p.items, ord) : [];
    if (miss.length && p.items.length && !(this.confirmGive?.spot === spot && performance.now() < this.confirmGive.until)) {
      this.confirmGive = { spot, until: performance.now() + 4000 };
      play('error');
      this.kit.shake();
      const names = [...new Set(miss)].map((k) => kindName(k)).join(', ');
      this.say(`아직 빠졌어요: ${names} · 그래도 건네려면 한 번 더 끌어요`);
      return;
    }
    this.confirmGive = null;
    const r = this.run({ type: 'pack.close', spot });
    if (!r) return;
    const o = this.t.state().orders[p.orderId];
    const res = o?.result;
    if (!res) return;
    if (o.channel !== 'deliv') this.served = { at: performance.now(), ok: res.errors.length === 0, channel: o.channel, kind: o.kind, zone: res.zone, perfect: !!res.perfect };
    if (res.errors.length) {
      this.combo = 0;
      this.kit.shake();
      this.kit.pop(`빠진 것 ${res.errors.length}개 — 환불`, cx, cy, 'bad');
    } else {
      this.combo++;
      this.bestCombo = Math.max(this.bestCombo, this.combo);
      play('fanfare');
      this.kit.pop(`+${won(res.revenue + res.tip + res.freshBonus)}`, cx, cy - 20, 'big');
      if (res.perfect) {
        this.kit.pop('완벽한 쟁반! ✨', cx + 40, cy + 14, 'gold');
        this.kit.land(cx, cy, '#ffd23a', 14);
        play('ding');
      } else if (res.tip) this.kit.pop('빠르다! 팁', cx + 60, cy + 10, 'gold');
      if (this.combo >= 2) this.kit.pop(`콤보 ×${this.combo}`, 640, 300, 'combo', true);
    }
    if (o.channel === 'deliv') this.say('봉투가 배달 선반에 올라갔어요 · 기사님이 오시면 건네요');
  }

  // ---------- 집어 들고 옮기기 ----------

  private onDown(ev: PointerEvent): void {
    if (ev.button !== 0) return;
    if (this.carry) {
      ev.stopPropagation();
      ev.preventDefault();
      this.carry.held = true;
      this.carry.moved = false;
      this.carry.startX = ev.clientX;
      this.carry.startY = ev.clientY;
      if (this.isPourable()) return void this.onMove(ev);
      this.resolveDrop(ev.clientX, ev.clientY);
      return;
    }
    const srcEl = (ev.target as HTMLElement).closest<HTMLElement>('[data-src]');
    if (!srcEl || !this.root.contains(srcEl) || !this.canWork()) return;
    const btn = (ev.target as HTMLElement).closest<HTMLElement>('[data-act]');
    // 물건 위의 버튼(뚜껑 등)은 버튼으로. 쟁반·봉투 안의 물건은 끌면 용기째, 누르면 꺼내기.
    const tapAct = btn && srcEl.contains(btn) ? btn.dataset.act! : null;
    // 뚜껑 버튼: 누르면 그 컵이 덮이고(버튼 동작), 누른 채 다른 컵들 위로 훑으면 차례로 착착 덮여요.
    if (tapAct?.startsWith('lid:')) {
      this.carry = { src: 'lid', held: true, startX: ev.clientX, startY: ev.clientY, moved: false, pourAt: null, tapAct: null, lids: [Number(tapAct.slice(4))] };
      this.kit.hold('<span class="lid-ghost"></span>', 'carry-ct');
      this.kit.follow(ev.clientX, ev.clientY);
      return;
    }
    // 쟁반·봉투, 주문표: 누르면 버튼 동작, 끌면 들고 옮겨요.
    if (tapAct && !/^(pack|ticket|syrup):/.test(srcEl.dataset.src!)) return;
    ev.stopImmediatePropagation();
    ev.stopPropagation();
    ev.preventDefault();
    let src = srcEl.dataset.src!;
    const [kind, arg] = src.split(':');
    // 컵 더미에서 컵을 집으면 바로 빈 컵 자리에 놓인 컵이 손에 들립니다.
    if (kind === 'cupstack') {
      const slot = this.state.cups.findIndex((x) => x === null);
      if (!this.run({ type: 'cup.place', size: arg as CupSize })) return;
      play('clink');
      src = `cup:${slot}`;
    }
    if (kind === 'conestack') {
      if (!this.run({ type: 'cone.take', kind: (arg || 'cone') as 'cone' | 'sundae' | 'shake' })) return;
      src = 'cone';
    }
    if (kind === 'cup' && this.state.cups[Number(arg)]?.lid) src = `drink:${arg}`;
    let shake: Wiggle | undefined;
    if (kind === 'cone' && this.state.cone?.done) {
      const cone = this.state.cone;
      if (cone.kind !== 'cone' && !cone.syrup) return void this.say(cone.kind === 'shake' ? '맛을 먼저 골라요' : '시럽을 먼저 골라요');
      // 셰이크: 맛을 고른 뒤 들고 좌우로 흔들어 섞어요.
      if (cone.kind === 'shake' && (cone.shake ?? 0) < 1) {
        src = 'shake';
        shake = new Wiggle('x', 14);
      } else src = 'dessert';
    }
    this.carry = { src, held: true, startX: ev.clientX, startY: ev.clientY, moved: false, pourAt: null, tapAct, ...(kind === 'syrup' ? { zig: { turns: 0, lastX: ev.clientX, dir: 0, drops: 0 } } : {}), ...(kind === 'req' ? { reqs: [arg] } : {}), ...(kind === 'pass' ? { picks: [src.slice(5)] } : {}), ...(shake ? { shake } : {}) };
    this.kit.hold(this.ghostHtml(src), `carry-fry carry-ct`);
    play('place');
    this.kit.follow(ev.clientX, ev.clientY);
  }

  private isPourable(): boolean {
    const c = this.carry;
    if (!c) return false;
    return (c.src.startsWith('cup:') && !this.state.cups[Number(c.src.slice(4))]?.lid) || (c.src === 'cone' && !!this.state.cone && !this.state.cone.done);
  }

  private ghostHtml(src: string): string {
    const kind = src.split(':')[0];
    const arg = src.slice(kind.length + 1);
    if (kind === 'req') {
      const list = this.carry?.reqs ?? [src.slice(4)];
      return `<div class="g-reqs">${list.map((a, i) => `<div class="g-req" style="--i:${i}">${this.reqLabel(`req:${a}`)}</div>`).join('')}${list.length > 1 ? `<b class="g-count">×${list.length}</b>` : ''}</div>`;
    }
    if (kind === 'pass') {
      const list = this.carry?.picks ?? [arg];
      if (list.length < 2) return `<div class="g-item">${itemIcon(arg)}</div>`;
      return `<div class="g-item g-picks">${list.map((k, i) => `<span style="--i:${i}">${itemIcon(k)}</span>`).join('')}<b class="g-count">×${list.length}</b></div>`;
    }
    if (kind === 'syrup') return `<div class="syrup-bottle ghost" style="--syrup:${SYRUP_COLOR[arg]}"><i></i></div>`;
    if (kind === 'ticket') {
      const o = this.t.state().orders[Number(arg)];
      return o ? `<div class="slip ghost ch-${o.channel}"><b>${o.id}</b>${CHANNEL_NAME[o.channel]}</div>` : '';
    }
    if (kind === 'card') return '<div class="pay-card ghost" style="--cc:#2a6fd6"><i></i><b>CARD</b></div>';
    if (kind === 'cup' || kind === 'drink') return `<div class="g-item">${this.cupArt(Number(arg))}</div>`;
    if (kind === 'cone' || kind === 'dessert') return `<div class="g-item">${this.coneArt()}</div>`;
    if (kind === 'shake') {
      const f = ((this.state.cone?.shake ?? 0) / SHAKE_MAX) * 100;
      const [lo, hi] = SHAKE_PERFECT;
      return `<div class="g-item g-shake">${this.coneArt()}<div class="shake-meter"><em style="left:${(lo / SHAKE_MAX) * 100}%;width:${((hi - lo) / SHAKE_MAX) * 100}%"></em><i style="width:${f}%"></i></div><b class="shake-tip">↔ 흔들기</b></div>`;
    }
    if (kind === 'pack') return `<div class="g-pack">${this.packArt(Number(arg))}</div>`;
    if (kind === 'bag') return `<div class="g-item"><span class="bag-paper">${arg}</span></div>`;
    return '';
  }

  private reqLabel(src: string): string {
    const c = this.t.state().line[0];
    if (!c) return '';
    const arg = src.split(':')[1];
    if (arg === 'ch') return c.channel === 'dine' ? '매장' : '포장';
    const e = c.request[Number(arg)];
    return e ? esc(entryName(e)) : '';
  }

  private cupArt(slot: number): string {
    const c = this.state.cups[slot];
    if (!c) return '';
    return `<span class="cup s-${c.size} ${c.lid ? 'lidded' : ''}" style="--drink:${FLAVOR_COLOR[c.flavor ?? 'cola']}"><i style="--f:${Math.min(1.2, c.fill).toFixed(3)}"></i>${!c.lid && c.fill > 0.9 ? `<u class="foam ${c.fill > 1 ? 'over' : ''}" style="--f:${Math.min(1.2, c.fill).toFixed(3)}"></u>` : ''}${c.lid ? '<b class="lid"></b>' : '<em class="band ok"></em><em class="band gold"></em>'}<em class="line"></em></span>`;
  }

  private coneArt(): string {
    const c = this.state.cone;
    if (!c) return '';
    const syrup = c.syrup ? ` style="--syrup:${SYRUP_COLOR[c.syrup]}"` : '';
    const mixed = c.kind === 'shake' && (c.shake ?? 0) >= 1 ? 'mixed' : '';
    return `<span class="${c.kind} ${c.done ? 'done' : ''} ${c.syrup ? 'syrup' : ''} ${mixed}"${syrup}><i style="--f:${Math.min(1.2, c.fill).toFixed(3)}"></i>${c.kind === 'shake' ? '<s></s>' : ''}</span>`;
  }

  private packArt(spot: number): string {
    const p = this.state.packs[spot];
    if (!p) return '';
    const o = this.t.state().orders[p.orderId];
    const bag = o && o.channel !== 'dine';
    return `<span class="${bag ? 'bag-paper' : 'tray-red'}">${p.items.map((it) => itemIcon(it.kind)).join('')}</span>`;
  }

  private onMove(ev: PointerEvent): void {
    const c = this.carry;
    if (!c || !this.active) return;
    if (Math.hypot(ev.clientX - c.startX, ev.clientY - c.startY) > 8) c.moved = true;
    this.kit.follow(ev.clientX, ev.clientY);
    // 말풍선 위를 누른 채 쓸면 지나간 주문 줄이 손에 한 줌씩 모입니다.
    if (c.held && c.reqs) {
      const over = this.kit.attrAt(ev.clientX, ev.clientY, 'src', this.root);
      if (over?.startsWith('req:') && !c.reqs.includes(over.slice(4))) {
        c.reqs.push(over.slice(4));
        this.kit.hold(this.ghostHtml(c.src), 'carry-fry carry-ct');
        this.root.querySelector(`[data-src="${over}"]`)?.classList.add('swept');
        playSweep(c.reqs.length);
      }
    }
    // 전달대 물건을 든 채 다른 묶음 위를 지나가면 그 종류도 함께 집습니다.
    if (c.held && c.picks) {
      const over = this.kit.attrAt(ev.clientX, ev.clientY, 'src', this.root);
      if (over?.startsWith('pass:') && !c.picks.includes(over.slice(5))) {
        c.picks.push(over.slice(5));
        this.kit.hold(this.ghostHtml(c.src), 'carry-fry carry-ct');
        this.root.querySelector(`[data-src="${over}"]`)?.classList.add('swept');
        playSweep(c.picks.length);
      }
    }
    // 시럽 병: 콘 위에서 좌우로 오가면 방향이 바뀔 때마다 시럽 줄이 떨어져요.
    if (c.held && c.zig) {
      const z = c.zig;
      const dx = ev.clientX - z.lastX;
      if (Math.abs(dx) >= 6) {
        const dir = Math.sign(dx);
        const over = this.kit.attrAt(ev.clientX, ev.clientY + 30, 'src', this.root);
        if (over === 'cone' || over === 'dessert') {
          if (z.dir && dir !== z.dir) {
            z.turns++;
            playSweep(Math.min(6, z.turns));
          }
          if (z.drops++ % 3 === 0) this.kit.land(ev.clientX, ev.clientY + 30, SYRUP_COLOR[c.src.slice(6)] ?? '#4a2412', 3);
        }
        z.dir = dir;
        z.lastX = ev.clientX;
      }
    }
    if (c.held && c.lids) {
      const over = this.kit.attrAt(ev.clientX, ev.clientY, 'src', this.root);
      const slot = over?.startsWith('cup:') ? Number(over.slice(4)) : -1;
      if (slot >= 0 && !c.lids.includes(slot) && this.lidReady(slot) && this.lidCup(slot, ev.clientX, ev.clientY, true)) {
        c.lids.push(slot);
        playSweep(c.lids.length);
        this.kit.land(ev.clientX, ev.clientY, '#ffffff', 3);
      }
    }
    if (c.held && c.shake && this.state.cone) {
      const amount = c.shake.feed(ev.clientX, ev.clientY) / BALANCE.counter.shakeFlips;
      if (amount > (this.state.cone.shake ?? 0) && this.run({ type: 'cone.shake', amount }, true)) {
        const meter = this.kit.ghost.querySelector<HTMLElement>('.shake-meter i');
        if (meter) meter.style.width = `${(Math.min(SHAKE_MAX, amount) / SHAKE_MAX) * 100}%`;
        this.kit.land(ev.clientX, ev.clientY - 20, SYRUP_COLOR[this.state.cone.syrup ?? 'choco'], 2);
      }
    }
    if (c.held && this.isPourable()) {
      const at = this.kit.attrAt(ev.clientX, ev.clientY, 'drop', this.root);
      const over = at && (at.startsWith('nozzle:') || at === 'softserve') ? at : null;
      // 지나가다 스친 노즐에서는 따르지 않아요: 잠깐(POUR_DWELL_MS) 머물러야 나옵니다.
      if (over !== c.overAt) {
        c.overAt = over;
        c.overSince = performance.now();
      }
      c.pourAt = over && performance.now() - (c.overSince ?? 0) >= POUR_DWELL_MS ? over : null;
    } else c.pourAt = null;
  }

  private onUp(ev: PointerEvent): void {
    const c = this.carry;
    if (!c || !c.held || !this.active) return;
    c.held = false;
    if (c.lids) {
      const n = c.lids.length;
      this.endCarry();
      if (n > 1) {
        this.kit.pop(`착착! 뚜껑 ×${n}`, ev.clientX, ev.clientY - 30, n >= 3 ? 'gold' : 'hot');
        play('clink');
      }
      return;
    }
    if (c.shake) {
      const r = this.run({ type: 'cone.shake', amount: this.state.cone?.shake ?? 0, end: true }, true);
      const done = (this.state.cone?.shake ?? 0) >= 1;
      if (r?.perfect) this.kit.pop('쉐킷 PERFECT!', ev.clientX, ev.clientY - 40, 'gold');
      else if (done) this.kit.pop('완성! 쟁반에 담아요', ev.clientX, ev.clientY - 40, 'gold');
      else this.say('좌우로 더 흔들어요');
      this.endCarry();
      // 흔들어 완성한 채 쟁반·봉투 위에서 놓으면 바로 담겨요.
      const target = this.kit.attrAt(ev.clientX, ev.clientY, 'drop', this.root);
      if (done && target?.startsWith('pack:') && this.run({ type: 'pack.take.cone', spot: Number(target.slice(5)) })) this.kit.land(ev.clientX, ev.clientY, '#fff6d8', 4);
      return;
    }
    if (this.isPourable()) {
      // 노즐에서 손을 떼면 판정, 컵·콘은 제자리에
      const wasPouring = c.pourAt !== null;
      c.pourAt = null;
      if (c.src === 'cone') {
        const r = this.run({ type: 'cone.release' }, true);
        if (r?.spilled) this.spill(ev.clientX, ev.clientY, '넘쳤어요!');
        else if (r?.perfect) this.kit.pop('PERFECT!', ev.clientX, ev.clientY - 40, 'gold');
        else if (wasPouring && this.state.cone && !this.state.cone.done) this.say('조금 더 채워요');
      } else {
        const slot = Number(c.src.slice(4));
        const r = this.run({ type: 'cup.release', slot }, true);
        if (r?.spilled) this.spill(ev.clientX, ev.clientY, '넘쳤어요!');
        else if (r?.autoLid) this.kit.pop('찰랑 PERFECT! 뚜껑 착', ev.clientX, ev.clientY - 40, 'gold');
        else if (r?.perfect) this.kit.pop('찰랑 PERFECT!', ev.clientX, ev.clientY - 40, 'gold');
        else if (wasPouring && (this.state.cups[slot]?.fill ?? 1) < GOOD_FILL) this.say('조금 더 채워요');
        if (c.moved) {
          const target = this.kit.attrAt(ev.clientX, ev.clientY, 'drop', this.root);
          if (target === 'trash') this.run({ type: 'cup.trash', slot });
        }
      }
      if (c.moved || wasPouring) this.endCarry();
      return;
    }
    if (c.zig && c.moved) {
      const z = c.zig;
      const flavor = c.src.slice(6);
      this.endCarry();
      const over = this.kit.attrAt(ev.clientX, ev.clientY + 30, 'src', this.root) ?? this.kit.attrAt(ev.clientX, ev.clientY, 'src', this.root);
      if (over !== 'cone' && over !== 'dessert' && z.turns === 0) return void this.kit.pop('콘 위에서 좌우로 뿌려요', ev.clientX, ev.clientY, 'dim');
      if (this.run({ type: 'cone.syrup', flavor })) {
        this.kit.land(ev.clientX, ev.clientY + 30, SYRUP_COLOR[flavor], 8);
        if (z.turns >= 3) this.kit.pop(`지그재그 PERFECT! ×${z.turns}`, ev.clientX, ev.clientY - 40, 'gold');
        else this.kit.pop('시럽 촤르르', ev.clientX, ev.clientY - 30, 'hot');
      }
      return;
    }
    if (!c.moved) {
      if (c.tapAct) {
        const act = c.tapAct;
        this.endCarry();
        this.act(act, ev.target as HTMLElement);
      }
      return;
    }
    this.resolveDrop(ev.clientX, ev.clientY);
  }

  private resolveDrop(cx: number, cy: number): void {
    const c = this.carry!;
    const target = this.kit.attrAt(cx, cy, 'drop', this.root);
    const kind = c.src.split(':')[0];
    const arg = c.src.slice(kind.length + 1);
    this.endCarry();
    if (!target) return void this.kit.pop('제자리에', cx, cy, 'dim');
    const [tk, tv] = target.split(':');
    if (kind === 'ticket') {
      if (tk !== 'pack') return void this.kit.pop('빈 포장 자리에 놓아요', cx, cy, 'dim');
      const spot = Number(tv);
      if (this.state.packs[spot]) return void this.say('그 자리엔 이미 주문이 있어요');
      if (this.run({ type: 'pack.open', spot, orderId: Number(arg) })) {
        play('place');
        const o = this.t.state().orders[Number(arg)];
        this.kit.pop(o?.channel === 'dine' ? '쟁반 탁!' : '봉투 촥!', cx, cy - 30, 'hot');
      }
      return;
    }
    if (kind === 'card') {
      if (tk !== 'pos') return void this.kit.pop('POS에 대고 긁어요', cx, cy, 'dim');
      play('ding');
      this.kit.pop('카드 삑!', cx, cy - 30, 'hot');
      void this.pay(cx, cy);
      return;
    }
    if (kind === 'req') {
      if (tk !== 'pos') return void this.kit.pop('POS에 놓아요', cx, cy, 'dim');
      const cust = this.t.state().line[0];
      if (!cust) return;
      let n = 0;
      for (const a of c.reqs ?? [arg]) {
        if (a === 'ch') {
          if (this.run({ type: 'pos.channel', channel: cust.channel })) n++;
          continue;
        }
        const e = cust.request[Number(a)];
        const already = (c.reqs?.length ?? 1) > 1 && this.state.pos.some((x) => x.menuId === e?.menuId && x.set === e?.set && x.flavor === e?.flavor && x.mod === e?.mod && x.qty >= e.qty);
        if (e && !already && this.run({ type: 'pos.add', entry: e })) n++;
      }
      if (n > 1) this.kit.pop(`삑삑! ×${n}`, cx, cy, n >= 3 ? 'gold' : 'hot');
      else if (n === 1) this.kit.pop('삑!', cx, cy, 'hot');
      return;
    }
    if (kind === 'pass') {
      if (tk !== 'pack') return void this.kit.pop('쟁반·봉투에 담아요', cx, cy, 'dim');
      if ((c.picks?.length ?? 1) > 1) void this.packSweep(Number(tv), c.picks!, cx, cy);
      else void this.packFromPass(Number(tv), arg, cx, cy);
      return;
    }
    if (kind === 'drink') {
      const cup = this.state.cups[Number(arg)];
      if (tk === 'pack' && cup?.lid && this.notNeeded(Number(tv), cupKind(cup), cx, cy)) return;
      if (tk === 'pack' && this.run({ type: 'pack.take.cup', spot: Number(tv), slot: Number(arg) })) this.kit.land(cx, cy, '#d8241a', 4);
      else if (tk === 'trash') this.run({ type: 'cup.trash', slot: Number(arg) });
      else if (tk !== 'pack') this.kit.pop('쟁반·봉투에 담아요', cx, cy, 'dim');
      return;
    }
    if (kind === 'dessert') {
      const cone = this.state.cone;
      if (tk === 'pack' && dessertReady(cone) && cone && this.notNeeded(Number(tv), dessertKind(cone), cx, cy)) return;
      if (tk === 'pack' && this.run({ type: 'pack.take.cone', spot: Number(tv) })) this.kit.land(cx, cy, '#fff6d8', 4);
      return;
    }
    if (kind === 'pack') {
      const po = this.state.packs[Number(arg)];
      const deliv = !!po && this.t.state().orders[po.orderId]?.channel === 'deliv';
      if (tk === 'driverzone' && !deliv) return void this.kit.pop('배달 봉투만 선반에 놓아요', cx, cy, 'dim');
      if (tk === 'handoff' || tk === 'driverzone') return this.handover(Number(arg), cx, cy);
      // 기사님이 이미 와 계시면 봉투를 바로 건넬 수 있습니다(선반을 거치지 않고).
      if (tk === 'driver' && deliv && po) return this.giveDirect(Number(arg), po.orderId, Number(tv), cx, cy);
      return void this.kit.pop(deliv ? '배달 선반이나 기사님께 놓아요' : '손님에게 건네요', cx, cy, 'dim');
    }
    if (kind === 'bag') {
      if (tk !== 'driver') return void this.kit.pop('기사님께 건네요', cx, cy, 'dim');
      void this.t.send({ type: 'driver.give', driverId: Number(tv), orderId: Number(arg) }).then((r) => {
        if (r.ok) {
          this.kit.pop('배달 출발!', cx, cy, 'big');
          try {
            localStorage.setItem('bt.deliv', '1');
          } catch {
            /* 저장 못 해도 괜찮음 */
          }
        }
        else {
          play('error');
          this.say('다른 주문의 기사님이에요');
        }
      });
    }
  }

  /** 이 용기의 주문에 필요 없는 품목이면 막고 알려 줍니다. */
  private notNeeded(spot: number, kind: string, cx: number, cy: number): boolean {
    const p = this.state.packs[spot];
    const o = p && this.t.state().orders[p.orderId];
    if (!p || !o) return false;
    if (packMissing(p.items, o).includes(kind)) return false;
    play('error');
    this.kit.pop(o.lines.some((l) => l.kind === kind) ? '이미 다 담았어요' : `${o.id}번 주문엔 없어요`, cx, cy, 'bad');
    return true;
  }

  private async packFromPass(spot: number, kind: string, cx: number, cy: number): Promise<void> {
    if (!this.state.packs[spot]) return void this.say('먼저 주문표를 눌러 용기를 놓으세요');
    if (this.notNeeded(spot, kind, cx, cy)) return;
    const s = this.t.state();
    const cand = s.pass.filter((p) => p.kind === kind).sort((a, b) => Number(a.defect) - Number(b.defect) || Number(b.fresh) - Number(a.fresh));
    if (!cand.length) return;
    const r = await this.t.send({ type: 'pass.take', itemId: cand[0].id });
    if (!r.ok) return;
    if (!this.run({ type: 'pack.add', spot, item: r.data as Item })) void this.t.send({ type: 'pass.return', item: r.data as Item });
    else this.kit.land(cx, cy, '#e3a24d', 4);
  }

  /** 쓸어 모은 종류들을 이 용기에 빠진 만큼 한꺼번에 담습니다. */
  private async packSweep(spot: number, picks: string[], cx: number, cy: number): Promise<void> {
    const p = this.state.packs[spot];
    if (!p) return void this.say('먼저 주문표를 눌러 용기를 놓으세요');
    const o = this.t.state().orders[p.orderId];
    if (!o) return;
    const plan = passPlan(picks, p.items, o, this.t.state().pass);
    if (!plan.length) {
      play('error');
      return void this.kit.pop(`${o.id}번 주문에 더 담을 게 없어요`, cx, cy, 'bad');
    }
    let n = 0;
    for (const kind of plan) {
      const cand = this.t.state().pass.filter((x) => x.kind === kind).sort((a, b) => Number(a.defect) - Number(b.defect) || Number(b.fresh) - Number(a.fresh));
      if (!cand.length) continue;
      const r = await this.t.send({ type: 'pass.take', itemId: cand[0].id });
      if (!r.ok) continue;
      if (this.run({ type: 'pack.add', spot, item: r.data as Item })) n++;
      else void this.t.send({ type: 'pass.return', item: r.data as Item });
    }
    if (!n) return;
    this.kit.land(cx, cy, '#e3a24d', 4 + n * 2);
    this.kit.pop(n > 1 ? `착착! ×${n}` : '착!', cx, cy - 10, n >= 3 ? 'gold' : 'hot');
    const skipped = new Set(picks).size - new Set(plan).size;
    if (skipped > 0) this.kit.pop(`필요 없는 ${skipped}가지는 두고`, cx + 40, cy + 20, 'dim');
  }

  private spill(cx: number, cy: number, text: string): void {
    this.combo = 0;
    this.kit.shake();
    this.kit.pop(text, cx, cy, 'bad');
  }

  /** 컵에 뚜껑 덮기(금색 눈금 93~100%면 PERFECT·콤보) */
  private lidCup(slot: number, cx: number, cy: number, quiet = false): boolean {
    const fill = this.state.cups[slot]?.fill ?? 0;
    if (!this.run({ type: 'cup.lid', slot })) return false;
    if (fill >= PERFECT_FILL) {
      this.combo++;
      this.bestCombo = Math.max(this.bestCombo, this.combo);
      this.kit.pop('꾹! 찰랑 PERFECT', cx, cy - 10, 'gold');
      if (this.combo >= 2) this.kit.pop(`콤보 ×${this.combo}`, 640, 300, 'combo', true);
    } else if (!quiet) this.kit.pop('꾹!', cx, cy, 'hot');
    return true;
  }

  private lidReady(slot: number): boolean {
    const cup = this.state.cups[slot];
    return !!cup && !cup.lid && cup.fill >= GOOD_FILL && cup.fill <= 1;
  }

  private endCarry(): void {
    this.carry = null;
    this.kit.release();
  }

  // ---------- 그리기 ----------

  render(shared: SharedState): void {
    const frame = performance.now();
    const dt = Math.min(0.1, (frame - this.lastFrame) / 1000);
    this.lastFrame = frame;
    const now = shared.time;
    const c = this.carry;
    if (c?.held && !c.pourAt && c.overAt && frame - (c.overSince ?? frame) >= POUR_DWELL_MS) c.pourAt = c.overAt;
    if (c?.pourAt && c.held) {
      if (c.src === 'cone') this.run({ type: 'cone.pour', dt }, true);
      else this.run({ type: 'cup.pour', slot: Number(c.src.slice(4)), flavor: c.pourAt.slice(7), dt }, true);
      this.kit.ghost.innerHTML = this.ghostHtml(c.src);
      this.kit.ghost.classList.add('pouring');
      stream(c.src === 'cone' ? 'soft' : 'soda', c.src === 'cone' ? 0 : (this.state.cups[Number(c.src.slice(4))]?.fill ?? 0));
    } else {
      this.kit.ghost.classList.remove('pouring');
      stream(null);
    }
    // 시간이 지나 실패한 주문의 용기는 치우고 주방 물건은 전달대로 돌려놓습니다.
    this.state.packs.forEach((p, i) => {
      if (p && shared.orders[p.orderId]?.state !== 'open') {
        for (const it of p.items) if (it.id >= 0) void this.t.send({ type: 'pass.return', item: it });
        this.state.packs[i] = null;
        this.say(`${p.orderId}번 주문이 취소됐어요`);
      }
    });
    // 맨 앞 손님이 바뀌면(떠났거나 결제 끝) 앞 손님 것으로 찍어 둔 POS를 비웁니다. 안 그러면 다음 손님 주문과 섞여 결제가 계속 실패해요.
    const frontId = shared.line[0]?.id ?? -1;
    if (frontId !== this.posFor) {
      if (this.posFor !== -1 && this.state.pos.length) { this.run({ type: 'pos.clear' }); this.say('손님이 바뀌어 POS를 비웠어요'); }
      this.posFor = frontId;
    }
    const s = this.state;

    // 손님 창: 맨 앞 손님 얼굴(기다림 표정)과 말풍선. 말풍선의 줄을 POS로 끌어 입력합니다.
    const cust = shared.line[0];
    const patience = BALANCE.line.patience * (cust?.kind === 'rush' ? EVENTS.customers.rush.patienceMult : cust?.kind === 'kid' ? EVENTS.customers.kid.patienceMult : cust?.kind === 'regular' ? EVENTS.customers.regular.patienceMult : 1);
    const umb = shared.event === 'rain' ? '<i class="umb"></i>' : ''; // 비 오는 날 손님은 우산을 들고 와요
    const queue = shared.line
      .slice(1)
      .map((q, i) => `<span class="head small ${q.kind ? `k-${q.kind}` : ''}" style="--hair:${HAIR[q.id % HAIR.length]};--skin:${SKIN[q.id % SKIN.length]};--i:${i}"><i class="eyes"></i><i class="mouth"></i>${q.kind ? '<i class="acc"></i>' : ''}${umb}</span>`)
      .join('');
    let front = '<div class="nobody">손님을 기다리는 중…</div>';
    if (cust) {
      const wait = now - cust.arrivedAt;
      const mood = wait < patience * 0.4 ? 'happy' : wait < patience * 0.75 ? 'meh' : 'angry';
      const inPos = (e: (typeof cust.request)[number]) => s.pos.some((x) => x.menuId === e.menuId && x.set === e.set && x.flavor === e.flavor && x.mod === e.mod && x.qty >= e.qty);
      const bubble = cust.request
        .map((e, i) => `<div class="req ${inPos(e) ? 'in' : ''}" data-src="req:${i}">${esc(entryName(e))}</div>`)
        .join('');
      const k = cust.kind;
      const kidArt = k === 'kid' ? `<span class="head kid-head" style="--hair:${HAIR[(cust.id + 3) % HAIR.length]};--skin:${SKIN[(cust.id + 1) % SKIN.length]}"><i class="eyes"></i><i class="mouth"></i></span><i class="balloon" style="--bc:${['#e5392b', '#3f8fe5', '#ffc21a', '#3fbf6a'][cust.id % 4]}"></i>` : '';
      const pals = k === 'group' ? [1, 2].map((n) => `<span class="head pal p${n}" style="--hair:${HAIR[(cust.id + n) % HAIR.length]};--skin:${SKIN[(cust.id + n * 2) % SKIN.length]}"><i class="eyes"></i><i class="mouth"></i></span>`).join('') : '';
      const tag = k ? `<b class="cust-tag">${k === 'rush' ? '급해요! 팁 두 배' : k === 'critic' ? '맛 평론가 · 빠르고 정확하면 평점 UP' : k === 'kid' ? '어린이 손님 · 느긋해요, 팁은 조금' : k === 'regular' ? (cust.usual ? '단골 · 늘 먹던 걸로! 팁 1.6배' : '단골 손님 · 오늘 주문이 "늘 먹던 것"이 돼요') : k === 'influencer' ? '인플루언서 · 완벽한 쟁반이면 사진 보고 친구들이 와요' : '단체 손님 · 팁 1.5배'}</b>` : '';
      // 주문을 다 찍으면 손님이 카드를 내밀어요: POS로 끌어 긁으면 결제(결제 버튼도 그대로)
      const allIn = cust.request.every(inPos) && s.posChannel === cust.channel && s.pos.length > 0;
      const card = allIn ? `<div class="pay-card" data-src="card" style="--cc:${['#2a6fd6', '#d6492a', '#2a9d4b', '#7a3fd6'][cust.id % 4]}"><i></i><b>CARD</b></div>` : '';
      front = `${card}<div class="cust ${mood} ${k ? `k-${k}` : ''}">${pals}${kidArt}<span class="head big" style="--hair:${HAIR[cust.id % HAIR.length]};--skin:${SKIN[cust.id % SKIN.length]}"><i class="eyes"></i><i class="mouth"></i><i class="brow"></i>${k ? '<i class="acc"></i><i class="acc2"></i>' : ''}</span><i class="body"></i>${umb}${tag}
        <div class="patience"><i style="width:${Math.max(0, 100 - (wait / patience) * 100)}%"></i></div></div>
        <div class="bubble">${cust.usual ? `<div class="usual-say">늘 먹던 걸로요!</div><div class="reqs polaroid">${bubble}</div>` : `<div class="reqs">${bubble}</div>`}<div class="req ch ${s.pos.length && s.posChannel === cust.channel ? 'in' : ''}" data-src="req:ch">${cust.channel === 'dine' ? '여기서 먹을게요' : '포장해 주세요'}</div></div>`;
    }
    // 방금 받은 손님이 쟁반·봉투를 들고 떠나는 모습
    let leaving = '';
    if (this.served && performance.now() - this.served.at < 1600) {
      const sv = this.served;
      const good = sv.ok && (sv.zone === 'green' || sv.zone === 'yellow');
      // 특별 손님은 반응이 다릅니다: 평론가 별점 카드, 급한 손님은 달려 나감, 단체는 환호
      let say = sv.ok ? '고마워요!' : '이거 빠졌잖아요!';
      let extra = '';
      if (sv.kind === 'critic') {
        const stars = !sv.ok ? 1 : sv.zone === 'green' ? 5 : sv.zone === 'yellow' ? 3 : 2;
        say = stars >= 5 ? '훌륭하군요. 기사에 쓰겠어요' : stars >= 3 ? '음… 나쁘지 않네요' : '실망스럽군요';
        extra = `<div class="critic-card s${stars}"><small>평론가 노트</small><span>${'★'.repeat(stars)}${'☆'.repeat(5 - stars)}</span></div>`;
      } else if (sv.kind === 'rush') say = good ? '딱 맞췄다! 고마워요!' : '늦었잖아요! 뛰어야 해!';
      else if (sv.kind === 'kid') {
        say = good ? '와! 아이스크림이다!' : '으앙… 내 거 없어';
        extra = `<span class="head kid-head leave" style="--hair:#3a2a1a;--skin:#f6d2b0"><i class="eyes"></i><i class="mouth"></i></span><i class="balloon leave" style="--bc:#e5392b"></i>`;
      } else if (sv.kind === 'influencer') {
        say = sv.perfect ? '찰칵! 바로 올릴게요, 친구들 부를게요!' : good ? '맛있네요. 사진은… 다음에' : '이건 못 올리겠어요…';
        if (sv.perfect) extra = '<i class="flash"></i>';
      } else if (sv.kind === 'regular') say = good ? '역시 여기가 최고야! 내일 또 올게요' : '오늘은 좀 이상하네…';
      else if (sv.kind === 'group') {
        say = good ? '와아! 잘 먹겠습니다!' : '하나 빠졌어요…';
        extra = [1, 2].map((n) => `<span class="head pal-leave p${n}" style="--hair:${HAIR[n % HAIR.length]};--skin:${SKIN[(n * 2) % SKIN.length]}"><i class="eyes"></i><i class="mouth"></i></span>`).join('');
      }
      leaving = `<div class="leaving ${sv.ok ? 'happy' : 'angry'} ${sv.kind ? `k-${sv.kind}` : ''}">${extra}<span class="head big" style="--hair:#6b3a1e;--skin:#f6d2b0"><i class="eyes"></i><i class="mouth"></i><i class="brow"></i></span>
        <span class="${sv.channel === 'dine' ? 'tray-red' : 'bag-paper'} mini-held"></span><b>${say}</b></div>`;
    }
    const ready = Object.values(shared.orders).filter((o) => o.state === 'open').length;
    setHtml(
      this.els.window,
      `<div class="front-window" data-drop="handoff"><div class="backdrop ${shared.event ? `ev-${shared.event}` : ''}" style="--dusk:${Math.max(0, Math.min(1, (shared.clock / BALANCE.phase.openSeconds - 0.55) / 0.45)).toFixed(2)}"><div class="weather"></div>${EV_POSTER[shared.event ?? ''] ?? ''}<div class="door"></div><div class="menu-board"><b>BURGER TOWN</b><span>주문 ${ready}건 준비 중</span></div></div>
        <div class="queue">${queue}</div><div class="front ${leaving ? 'arriving' : ''}">${front}</div>${leaving}<div class="hand-zone">여기로 건네요</div></div>`,
    );

    // 팁 항아리: 오늘 받은 팁만큼 동전이 차오릅니다 (5만 원이면 가득).
    const tips = shared.dayStats.tips;
    if (this.jarTips >= 0 && tips > this.jarTips) this.jarCoinAt = performance.now();
    this.jarTips = tips;
    const coin = performance.now() - this.jarCoinAt < 800;
    const jf = Math.min(1, tips / 50000);
    setHtml(
      this.els.tipjar,
      `<div class="tip-jar ${coin ? 'clink' : ''}" style="--jf:${jf.toFixed(3)}"><i class="jar-coins"></i><i class="jar-glass"></i><b>TIPS</b>${coin ? `<em class="jar-coin" data-k="c${Math.round(this.jarCoinAt)}"></em>` : ''}<span class="jar-tag">${tips >= 10000 ? `${(tips / 10000).toFixed(1)}만` : won(tips)}</span></div>`,
    );

    // POS
    const err = now < s.posErrorUntil;
    setHtml(
      this.els.pos,
      `<div class="pos ${err ? 'err' : ''}" data-drop="pos"><div class="pos-head">POS <span>${cust ? `손님 ${shared.line.length}명` : ''}</span></div>
        <div class="pos-lines">${s.pos.map((e, i) => `<div class="pl" data-act="posrm:${i}">${esc(entryName(e))}<span>✕</span></div>`).join('') || '<div class="pos-empty">말풍선의 주문을<br>여기로 끌어 오세요</div>'}</div>
        <div class="pos-btns"><button class="pch ${s.posChannel === 'dine' ? 'on' : ''}" data-act="ch:dine">매장</button><button class="pch ${s.posChannel === 'take' ? 'on' : ''}" data-act="ch:take">포장</button>
        <button class="pbtn grey" data-act="posclear">지우기</button><button class="pbtn pay" data-act="pay">결제</button></div></div>`,
    );

    // 음료 디스펜서: 컵을 노즐 아래에 대고 있으면 채워집니다.
    // 따르기를 멈추면 노즐에서 몇 방울 더 떨어지고, 받침 그릴이 잠깐 젖어 보입니다(시간으로 그려 모프에도 안 끊겨요).
    const pouringNow = !!(c?.pourAt?.startsWith('nozzle:') && c.held);
    if (pouringNow) this.lastPour[c!.pourAt!.slice(7)] = frame;
    else if (this.wasPouring) play('drip'); // 컵을 떼는 순간 '똑'
    this.wasPouring = pouringNow;
    let wet = 0;
    const nozzles = FLAVORS.map((f) => {
      const since = frame - (this.lastPour[f] ?? -1e9);
      const pouring = c?.pourAt === `nozzle:${f}` && c.held;
      wet = Math.max(wet, pouring ? 1 : Math.max(0, 1 - since / 2500));
      const drop = !pouring && since < DRIP_MS ? `<em class="ndrop" style="top:${(54 + ((since % 300) / 300) * 46).toFixed(0)}px;opacity:${(1 - since / DRIP_MS).toFixed(2)};background:${FLAVOR_COLOR[f] ?? '#4a1f10'}"></em>` : '';
      return `<div class="nozzle n-${f}" data-drop="nozzle:${f}"><b>${esc(FLAVOR_NAME[f])}</b><i></i>${c?.pourAt === `nozzle:${f}` ? '<em class="stream"></em>' : ''}${drop}</div>`;
    }).join('');
    const cups = s.cups
      .map((cup, i) => {
        if (!cup) return '<div class="cup-slot"></div>';
        const lifted = c && (c.src === `cup:${i}` || c.src === `drink:${i}`);
        return `<div class="cup-slot ${lifted ? 'lifted' : ''}" data-src="cup:${i}">${this.cupArt(i)}${cup.flavor ? `<span class="cl">${esc(FLAVOR_NAME[cup.flavor])}</span>` : ''}
          ${!cup.lid && cup.fill >= GOOD_FILL && cup.fill <= 1 ? `<button class="tab on lid-btn" data-act="lid:${i}">뚜껑</button>` : ''}</div>`;
      })
      .join('');
    setHtml(
      this.els.drinks,
      `<div class="dispenser"><div class="disp-top">DRINKS</div><div class="nozzles">${nozzles}</div><div class="drip" style="--wet:${wet.toFixed(2)}"></div></div>
       <div class="cup-stacks"><div class="cupstack" data-src="cupstack:M"><span class="cup s-M empty"></span><b>M</b></div><div class="cupstack" data-src="cupstack:L"><span class="cup s-L empty"></span><b>L</b></div></div>
       <div class="cup-slots">${cups}</div>`,
    );

    // 소프트콘
    const cone = s.cone;
    const sundae = sellingMenus(shared.day, shared.owned.menus).has('dessert:sundae');
    const shakeSold = sellingMenus(shared.day, shared.owned.menus).has('dessert:shake');
    const syrupBtns = cone && cone.kind !== 'cone' && cone.done && !cone.syrup
      ? `<div class="syrups">${Object.keys(SYRUP_COLOR).map((f) => `<button class="syrup-bottle" style="--syrup:${SYRUP_COLOR[f]}" data-act="syrup:${f}" data-src="syrup:${f}" title="끌어서 콘 위에 지그재그로 (눌러도 뿌려져요)"><i></i><b>${f === 'choco' ? '초코' : '딸기'}</b></button>`).join('')}</div>`
      : '';
    // 아이스크림을 다 짜고 떼면 노즐 끝에 작은 꼬리가 잠깐 매달렸다 사라져요.
    const ssNow = c?.pourAt === 'softserve' && !!c.held;
    if (ssNow) this.lastPour.soft = frame;
    else if (this.wasSoft) play('plop'); // 콘을 떼면 '퐁'
    this.wasSoft = ssNow;
    const ssSince = frame - (this.lastPour.soft ?? -1e9);
    const ssCurl = ssSince < DRIP_MS ? `<em class="ss-curl" style="opacity:${(1 - ssSince / DRIP_MS).toFixed(2)};height:${(6 + 8 * (1 - ssSince / DRIP_MS)).toFixed(0)}px"></em>` : '';
    setHtml(
      this.els.cone,
      `<div class="softserve" data-drop="softserve"><div class="ss-top">SOFT</div><i class="ss-nozzle"></i>${c?.pourAt === 'softserve' ? '<em class="stream ice"></em>' : ssCurl}</div>
       <div class="cone-holder">${cone ? `<div data-src="cone">${this.coneArt()}</div>${syrupBtns}` : `<div class="conestack" data-src="conestack:cone"><span class="cone empty"></span><span class="cone empty"></span></div>${sundae ? '<div class="conestack" data-src="conestack:sundae"><span class="sundae empty"></span></div>' : ''}${shakeSold ? '<div class="conestack" data-src="conestack:shake"><span class="shake empty"><s></s></span></div>' : ''}`}${cone?.kind === 'shake' && cone.done && cone.syrup && (cone.shake ?? 0) < 1 ? '<b class="shake-hint">들고 ↔ 흔들기</b>' : ''}</div>`,
    );

    // 전달대: 주방에서 넘어온 물건(종류별)
    const groups = new Map<string, Item[]>();
    for (const it of shared.pass) groups.set(it.kind, [...(groups.get(it.kind) ?? []), it]);
    // 펼친 쟁반·봉투에 아직 없는 것부터 앞에(전달대가 넘쳐도 필요한 것이 보이게)
    const want = new Set(s.packs.flatMap((p) => (p && shared.orders[p.orderId] ? packMissing(p.items, shared.orders[p.orderId]) : [])));
    const passList = [...groups.entries()].sort((a, b) => Number(want.has(b[0])) - Number(want.has(a[0])));
    // 새로 넘어온 물건: 펼친 쟁반·봉투가 기다리던 것이면 "왔어요!" + 딩 + 금빛으로 통통, 아니면 살짝 미끄러져 들어와요.
    const nowMs = performance.now();
    if (shared.phase === 'open' || shared.phase === 'closing') {
      let called = false;
      for (const it of shared.pass) {
        if (this.passSeen.has(it.id)) continue;
        this.passNew[it.kind] = nowMs;
        if (want.has(it.kind) && !called && this.passInit) {
          called = true;
          this.passWanted[it.kind] = nowMs;
          play('ding');
          const r = this.els.pass.getBoundingClientRect();
          if (r.width > 0) this.kit.pop(`${kindName(it.kind)} 왔어요!`, r.left + r.width / 2, r.top + 10, 'gold');
        }
      }
    }
    this.passSeen = new Set(shared.pass.map((it) => it.id));
    this.passInit = true;
    const fx = (k: string) => (nowMs - (this.passWanted[k] ?? -1e9) < 700 ? 'arrived' : nowMs - (this.passNew[k] ?? -1e9) < 400 ? 'new' : '');
    setHtml(
      this.els.pass,
      `<div class="pass-shelf"><div class="ps-label">전달대</div>${passList
        .map(([k, list]) => `<div class="pass-grp ${fx(k)}" data-src="pass:${k}" title="${esc(kindName(k))}">${itemIcon(k)}<span>${esc(kindName(k))}</span><b>${list.length}</b></div>`)
        .join('') || '<span class="hint">주방에서 만든 것이 여기로 와요</span>'}</div>`,
    );

    // 주문표 레일: 누르면 빈 포장 자리에 쟁반·봉투가 놓입니다.
    const packed = new Set(s.packs.filter(Boolean).map((p) => p!.orderId));
    const open = Object.values(shared.orders)
      .filter((o) => o.state === 'open' && !packed.has(o.id) && !shared.deliveryShelf.some((b) => b.orderId === o.id))
      .sort((a, b) => a.createdAt - b.createdAt);
    setHtml(
      this.els.rail,
      `<div class="ticket-rail">${open
        .slice(0, 7)
        .map((o) => `<button class="slip ch-${o.channel}" data-act="open:${o.id}" data-src="ticket:${o.id}"><b>${o.id}</b>${CHANNEL_NAME[o.channel]}<span>${Math.max(0, Math.ceil(BALANCE.sos.limit - (now - o.createdAt)))}</span></button>`)
        .join('') || '<span class="hint">열 주문표가 없어요</span>'}${open.length > 7 ? `<span class="slip-more">+${open.length - 7}</span>` : ''}</div>`,
    );

    // 포장 자리 2개
    const assist = this.solo || dayDef(shared.day).packingAssist;
    setHtml(
      this.els.packs,
      s.packs
        .map((p, i) => {
          if (!p) return `<div class="pack empty" data-drop="pack:${i}"><span class="hint">주문표를 끌어 놓거나 누르면<br>쟁반·봉투가 놓여요</span></div>`;
          const o = shared.orders[p.orderId] as Order | undefined;
          if (!o) return `<div class="pack" data-drop="pack:${i}"></div>`;
          const have = new Map<string, number>();
          for (const it of p.items) have.set(it.kind, (have.get(it.kind) ?? 0) + 1);
          const lines = o.lines
            .map((l) => {
              const got = have.get(l.kind) ?? 0;
              const mark = assist ? (got >= l.qty ? '<span class="ok">✓</span>' : got > 0 ? `<span>${got}/${l.qty}</span>` : '') : '';
              return `<li class="r-${kindRole(l.kind)}">${esc(kindName(l.kind))} ×${l.qty}${mark}</li>`;
            })
            .join('');
          const items = p.items.map((it, k) => `<span class="pi" data-act="unpack:${i}.${k}">${itemIcon(it.kind)}</span>`).join('');
          const bag = o.channel !== 'dine';
          const dense = p.items.length > 8 || o.lines.length > 6 ? ' dense' : '';
          return `<div class="pack ${bag ? 'is-bag' : 'is-tray'}${dense}" data-drop="pack:${i}">
            <div class="container" data-src="pack:${i}"><span class="${bag ? 'bag-paper' : 'tray-red'}">${items || '<em>비어 있음</em>'}</span></div>
            <div class="pack-order"><div class="po-head"><b>${o.id}</b> ${CHANNEL_NAME[o.channel]}</div><ul>${lines}</ul>
            <button class="arcade red small" data-act="hand:${i}">${o.channel === 'deliv' ? '선반으로' : '전달'}</button></div></div>`;
        })
        .join(''),
    );

    // 배달 선반과 기사, 휴지통
    const shelf = shared.deliveryShelf.map((b) => `<div class="bag-on-shelf" data-src="bag:${b.orderId}"><span class="bag-paper">${b.orderId}</span></div>`).join('');
    const drivers = shared.drivers
      .filter((d) => now >= d.arrivedAt)
      .map((d) => {
        // 기다림이 길어지면 시계를 톡톡(초조), 벌점 시간을 넘기면 화난 얼굴로 경적 빵빵.
        const wait = now - d.arrivedAt;
        const limit = BALANCE.delivery.driverWaitPenaltyAfter;
        const mood = wait > limit ? 'angry' : wait > limit * 0.5 ? 'impatient' : '';
        return `<div class="driver ${mood}" data-k="${d.id}" data-drop="driver:${d.id}"><span class="head small helmet" style="--skin:${SKIN[d.id % SKIN.length]}"><i class="eyes"></i><i class="mouth"></i></span><b>${d.orderId}번 기사</b><span class="dw">${mood ? '⌚ ' : ''}${Math.floor(wait)}초</span></div>`;
      })
      .join('');
    const angry = shared.drivers.find((d) => now - d.arrivedAt > BALANCE.delivery.driverWaitPenaltyAfter && !this.honked.has(d.id));
    const hasDeliv = dayDef(shared.day).channels.deliv > 0;
    setHtml(
      this.els.delivery,
      `${hasDeliv ? `<div class="deliv-shelf" data-drop="driverzone"><div class="ds-label">배달 선반 <button class="tab ${shared.deliveryPaused ? 'warn' : 'on'}" data-act="pause">${shared.deliveryPaused ? '접수 멈춤' : '접수 중'}</button></div><div class="ds-bags">${shelf || '<span class="hint">비어 있음</span>'}</div></div>
       <div class="drivers">${drivers || '<span class="hint">기사님 대기 없음</span>'}</div>` : '<div class="deliv-off">배달은 2일 차부터</div>'}
       ${trashHtml(shared.dayStats.wasted, 'ct-trash', 'data-drop="trash"')}`,
    );
    if (angry && (shared.phase === 'open' || shared.phase === 'closing')) {
      this.honked.add(angry.id);
      play('honk');
      const r = this.els.delivery.querySelector(`[data-drop="driver:${angry.id}"]`)?.getBoundingClientRect();
      if (r && r.width > 0) this.kit.pop('빵빵! 늦어요', r.left + r.width / 2, r.top, 'hot');
    }

    const m = this.msg && performance.now() < this.msg.until ? this.msg.text : '';
    setHtml(this.els.msg, m ? `<span>${esc(m)}</span>` : '');
  }
}
