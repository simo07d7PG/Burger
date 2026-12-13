import { BALANCE, INGREDIENTS, DAYS, EVENTS, MENU, dayDef, eventDef, type Balance } from '../data';
import type { Customer, Order, SharedState, Role } from './types';
import type { Op, Reply } from './ops';
import { Rng } from './rng';
import { arrivalGap, expandEntries, generateRequest, meanInterval, pickChannel, sameRequest, sellingMenus } from './orders';
import { clampRating, judgeOrder } from './judge';
import { emptyStats, fixedCost, settle, shopItem } from './economy';

export type HostEvent =
  | { type: 'order.created'; orderId: number }
  | { type: 'order.done'; orderId: number }
  | { type: 'order.failed'; orderId: number }
  | { type: 'customer.left'; customerId: number }
  | { type: 'driver.arrived'; driverId: number }
  | { type: 'ping'; from: string; kind: string }
  | { type: 'phu.expired'; pattyType: string; n: number; slot?: number }
  /** 무전기 부탁(asker)을 제때 들어줌(by). tip은 사람이 들어줬을 때만 */
  | { type: 'teamwork'; kind: string; asker: string; by: string; tip: number };

export interface CampaignSave { v: 1; day: number; money: number; rating: number; owned: SharedState['owned']; endless: boolean; lastSettlement: NonNullable<SharedState['lastSettlement']>; regular?: SharedState['regular'] }

export interface HostOptions { seed?: number; mode?: SharedState['mode']; balance?: Balance }

export function createSharedState(opts: HostOptions = {}): SharedState {
  const bal = opts.balance ?? BALANCE;
  return {
    phase: 'lobby',
    day: 1,
    time: 0,
    clock: 0,
    prepEndsAt: 0,
    mode: opts.mode ?? 'stub',
    line: [],
    nextCustomerId: 1,
    nextCustomerAt: 0,
    orders: {},
    nextOrderId: 101,
    phu: Array.from({ length: bal.phu.slots }, () => ({ type: null, patties: [] })),
    pass: [],
    bags: {},
    nextItemId: 1,
    deliveryShelf: [],
    drivers: [],
    nextDriverId: 1,
    deliveryPaused: false,
    event: null,
    money: bal.economy.startMoney,
    rating: bal.rating.start,
    owned: { menus: [], upgrades: {} },
    dayStats: emptyStats(bal.rating.start),
    lastSettlement: null,
    players: [],
    pings: [],
    ack: {},
    rngState: opts.seed ?? 12345,
  };
}

/**
 * 공유 상태를 계산하는 쪽. 혼자 할 때는 브라우저 안에서, 온라인에서는 서버에서 돕니다.
 * DOM을 쓰지 않고, 시간은 update(dt)의 인자로만 받습니다.
 */
export class Host {
  state: SharedState;
  readonly bal: Balance;
  private listeners: ((e: HostEvent) => void)[] = [];

  constructor(opts: HostOptions = {}) {
    this.bal = opts.balance ?? BALANCE;
    this.state = createSharedState(opts);
  }

  on(fn: (e: HostEvent) => void): void {
    this.listeners.push(fn);
  }
  /** 무전기 부탁을 다른 사람이 제때 들어줬나: 팀워크(사람이 들어주면 다음 주문에 작은 팁) */
  private answer(kind: string, by: string, what?: string): void {
    const s = this.state;
    const a = kind ? s.asks?.[kind] : undefined;
    if (!a) return;
    // 기다리는 패티가 정해진 부탁이면 그 종류여야 들어준 것
    if (a.need && what && !a.need.includes(what) && s.time - a.at <= this.bal.ping.askSeconds) return;
    if (s.time - a.at > this.bal.ping.askSeconds) {
      delete s.asks![kind];
      return;
    }
    if (a.from === by) return;
    delete s.asks![kind];
    const human = !by.startsWith('ai:');
    const tip = human ? this.bal.economy.teamworkTip : 0;
    if (human) {
      s.dayStats.teamwork = (s.dayStats.teamwork ?? 0) + 1;
      s.teamTip = (s.teamTip ?? 0) + tip;
    }
    this.emit({ type: 'teamwork', kind, asker: a.from, by, tip });
  }

  private emit(e: HostEvent): void {
    for (const l of this.listeners) l(e);
  }

  private rng<T>(fn: (r: Rng) => T): T {
    const r = new Rng(this.state.rngState);
    const v = fn(r);
    this.state.rngState = r.state;
    return v;
  }

  /** 로비에서 모드 바꾸기(AI 동료 / 솔로 간소) */
  /** 캠페인 저장 데이터(정산 화면 시점). 로컬 모드에서만 씁니다. */
  saveData(): CampaignSave | null {
    const s = this.state;
    if (s.phase !== 'settlement' || !s.lastSettlement) return null;
    return { v: 1, day: s.day, money: s.money, rating: s.rating, owned: structuredClone(s.owned), endless: !!s.endless, lastSettlement: structuredClone(s.lastSettlement), ...(s.regular ? { regular: structuredClone(s.regular) } : {}) };
  }

  /** 저장한 정산 화면으로 돌아갑니다. 준비를 누르면 다음 날이 시작됩니다. */
  loadSave(d: CampaignSave): void {
    const keepPlayers = this.state.players;
    this.state = createSharedState({ seed: this.state.rngState, mode: this.state.mode, balance: this.bal });
    this.state.players = keepPlayers.map((p) => ({ ...p, ready: false }));
    Object.assign(this.state, { day: d.day, money: d.money, rating: d.rating, owned: structuredClone(d.owned), endless: d.endless, lastSettlement: structuredClone(d.lastSettlement), phase: 'settlement', regular: d.regular ? structuredClone(d.regular) : undefined });
  }

  setMode(mode: SharedState['mode']): void {
    this.state.mode = mode;
  }

  get solo(): boolean {
    return this.state.mode === 'solo';
  }

  addPlayer(id: string, name: string, role: Role | null, bot = false): void {
    if (this.state.players.some((p) => p.id === id)) return;
    this.state.players.push({ id, name, role, bot, ready: false });
  }

  /** 온라인: 접속이 끊긴 사람은 준비 판정에서 빼고(bot 표시), 다시 오면 되돌립니다. */
  setConnected(id: string, connected: boolean): void {
    const p = this.state.players.find((x) => x.id === id);
    if (p) {
      p.bot = !connected;
      if (!connected) p.ready = false;
    }
  }

  removePlayer(id: string): void {
    this.state.players = this.state.players.filter((p) => p.id !== id);
  }

  // ---------- 단계 ----------

  startDay(day = this.state.day): void {
    const s = this.state;
    s.day = day;
    s.phase = 'prep';
    s.prepEndsAt = s.time + this.bal.phase.prepSeconds;
    s.clock = 0;
    s.line = [];
    s.orders = {};
    s.nextOrderId = 101;
    s.pass = [];
    s.deliveryShelf = [];
    s.drivers = [];
    s.asks = {};
    s.eta = {};
    s.teamTip = 0;
    s.phu = Array.from({ length: this.bal.phu.slots + (s.owned.upgrades.phuSlot ?? 0) }, () => ({ type: null, patties: [] }));
    s.dayStats = emptyStats(s.rating);
    s.players.forEach((p) => (p.ready = false));
    // 2일 차부터 날마다 이벤트 하나
    s.event = day >= 2 ? this.rng((r) => r.weighted(EVENTS.events.map((e) => [e.id, e.weight] as [string, number]))) : null;
    // 신메뉴 시식: 오늘 파는 버거 중 하나를 '오늘의 버거'로
    this.pickFeatured();
  }

  private pickFeatured(): void {
    const s = this.state;
    s.featured = eventDef(s.event)?.featuredWeight ? this.rng((r) => r.pick(MENU.burgers.filter((b) => sellingMenus(s.day, s.owned.menus).has(b.id)).map((b) => b.id))) : null;
  }

  /** 개발자 도구: 오늘의 이벤트를 바꿉니다(null = 없음). */
  forceEvent(id: string | null): void {
    this.state.event = id && eventDef(id) ? id : null;
    this.pickFeatured();
  }

  /** 오늘의 버거(신메뉴 시식): 주문 생성 가중치와 추가 금액 */
  private featured(): { id: string; mult: number; bonus: number } | undefined {
    const s = this.state;
    const ev = eventDef(s.event);
    return s.featured && ev?.featuredWeight ? { id: s.featured, mult: ev.featuredWeight, bonus: ev.featuredBonus ?? 0 } : undefined;
  }

  /** 특별 손님 종류: 날짜별 비율(이벤트가 평론가 비율을 키우기도 함) */
  private pickKind(): Customer['kind'] {
    const s = this.state;
    const mix = EVENTS.mixByDay[Math.min(s.day, EVENTS.mixByDay.length) - 1];
    const ev = eventDef(s.event);
    const critic = mix.critic * (ev?.criticMult ?? 1);
    const group = mix.group * (dayDef(s.day).groupMult ?? 1);
    const x = this.rng((r) => r.next());
    if (x < mix.rush) return 'rush';
    if (x < mix.rush + critic) return 'critic';
    if (x < mix.rush + critic + group) return 'group';
    if (x < mix.rush + critic + group + (mix.kid ?? 0)) return 'kid';
    if (x < mix.rush + critic + group + (mix.kid ?? 0) + (mix.regular ?? 0)) return 'regular';
    if (x < mix.rush + critic + group + (mix.kid ?? 0) + (mix.regular ?? 0) + (mix.influencer ?? 0)) return 'influencer';
    return undefined;
  }

  private openShop(): void {
    const s = this.state;
    s.phase = 'open';
    s.clock = 0;
    // 첫 손님은 문을 열고 곧 옵니다(오픈 직후 1~2분씩 아무 일 없이 서 있지 않게).
    s.nextCustomerAt = Math.min(this.rng((r) => arrivalGap(r, this.meanInterval(), this.solo, this.bal)), this.bal.phase.firstArrivalMax ?? Infinity);
    s.players.forEach((p) => (p.ready = false));
  }

  private meanInterval(): number {
    const s = this.state;
    return meanInterval(s.clock, { day: s.day, rating: s.rating, boughtMenus: s.owned.menus.filter((m) => !m.startsWith('dessert:')).length, solo: this.solo }, this.bal) / (eventDef(s.event)?.rateMult ?? 1);
  }

  private finishDay(): void {
    const s = this.state;
    const fixed = fixedCost(s.day, this.solo, this.bal.multipliers.modeSoloFixed, this.bal.multipliers.soloFixedGrowth ?? 1);
    const result = settle(s.day, s.money, s.rating, s.dayStats, fixed);
    s.lastSettlement = result;
    s.money = result.moneyAfter;
    if (s.money < 0) s.phase = 'gameover';
    else if (s.day >= DAYS.length && !s.endless) s.phase = 'clear';
    else s.phase = 'settlement';
    s.players.forEach((p) => (p.ready = false));
  }

  private allReady(): boolean {
    const humans = this.state.players.filter((p) => !p.bot);
    return humans.length > 0 && humans.every((p) => p.ready);
  }

  /** 게임 오버·클리어 뒤 1일 차부터 다시 */
  restart(): void {
    const keepPlayers = this.state.players;
    const seed = this.state.rngState;
    const mode = this.state.mode;
    this.state = createSharedState({ seed, mode, balance: this.bal });
    this.state.players = keepPlayers;
    this.startDay(1);
  }

  // ---------- 틱 ----------

  update(dt: number): void {
    const s = this.state;
    s.time += dt;
    s.pings = s.pings.filter((p) => s.time - p.at < this.bal.ping.showSeconds);

    if (s.phase === 'prep') {
      if (s.time >= s.prepEndsAt || this.allReady()) this.openShop();
      return;
    }
    if (s.phase !== 'open' && s.phase !== 'closing') return;

    s.clock += dt;
    if (s.phase === 'open') {
      while (s.clock >= s.nextCustomerAt && s.clock < this.bal.phase.openSeconds) {
        this.spawnArrival();
        s.nextCustomerAt += this.rng((r) => arrivalGap(r, this.meanInterval(), this.solo, this.bal));
      }
      if (s.clock >= this.bal.phase.openSeconds) s.phase = 'closing';
    }

    // 솔로 간소 모드: 매장·포장 손님은 3초 뒤 자동 접수(POS 입력 없음)
    if (this.solo) {
      for (const c of [...s.line]) {
        if (s.time - c.arrivedAt >= 3) {
          s.line = s.line.filter((x) => x !== c);
          this.createOrder(c.channel, c.request, c.kind);
        }
      }
    }

    // 패티 보관 시간 초과 → 폐기
    const hold = this.bal.phu.holdSeconds;
    if (hold > 0) {
      for (const [si, slot] of s.phu.entries()) {
        const before = slot.patties.length;
        slot.patties = slot.patties.filter((p) => s.time - p.enteredAt <= hold);
        if (slot.patties.length < before) {
          s.dayStats.wasted += before - slot.patties.length;
          s.dayStats.expired = (s.dayStats.expired ?? 0) + before - slot.patties.length;
          this.emit({ type: 'phu.expired', pattyType: slot.type ?? '', n: before - slot.patties.length, slot: si });
          if (slot.patties.length === 0) slot.type = null;
        }
      }
    }

    // 줄 인내심
    const patience = this.bal.line.patience;
    for (const c of [...s.line]) {
      if (s.time - c.arrivedAt > patience * (c.kind === 'rush' ? EVENTS.customers.rush.patienceMult : c.kind === 'kid' ? EVENTS.customers.kid.patienceMult : c.kind === 'regular' ? EVENTS.customers.regular.patienceMult : 1)) {
        s.line = s.line.filter((x) => x !== c);
        s.dayStats.customersLeft++;
        s.dayStats.lostLeft = (s.dayStats.lostLeft ?? 0) + expandEntries(c.request, this.featured()).price;
        s.rating = clampRating(s.rating + this.bal.rating.leave, this.bal);
        this.emit({ type: 'customer.left', customerId: c.id });
      }
    }

    // SOS 초과
    for (const o of Object.values(s.orders)) {
      if (o.state === 'open' && s.time - o.createdAt > this.bal.sos.limit) this.failOrder(o);
    }

    // 기사
    const d = this.bal.delivery;
    for (const dr of s.drivers) {
      if (s.time >= dr.arrivedAt && !dr.announced) {
        dr.announced = true;
        this.emit({ type: 'driver.arrived', driverId: dr.id });
      }
      if (!dr.penalized && s.time - dr.arrivedAt > d.driverWaitPenaltyAfter) {
        dr.penalized = true;
        s.rating = clampRating(s.rating + d.driverWaitPenalty, this.bal);
      }
    }

    if (s.phase === 'closing' && s.line.length === 0 && !Object.values(s.orders).some((o) => o.state === 'open')) {
      this.finishDay();
    }
  }

  /** 손님 한 명(또는 배달 주문 하나) 생성. 디버그의 "주문 즉시 생성"도 이것을 씁니다. */
  spawnArrival(forceChannel?: Customer['channel'] | 'deliv', forceKind?: Customer['kind']): void {
    const s = this.state;
    const channel = forceChannel ?? this.rng((r) => pickChannel(s.day, r, eventDef(s.event)));
    const selling = sellingMenus(s.day, s.owned.menus);
    if (channel === 'deliv') {
      if (s.deliveryPaused) return;
      const entries = this.rng((r) => generateRequest('deliv', selling, r, this.bal, dayDef(s.day).modChance, this.solo, this.featured()));
      const order = this.createOrder('deliv', entries);
      const d = this.bal.delivery;
      const wait = this.rng((r) => r.range(d.driverMin, d.driverMax));
      s.drivers.push({ id: s.nextDriverId++, orderId: order.id, arrivedAt: s.time + wait });
      return;
    }
    const kind = forceKind ?? this.pickKind();
    let request = this.rng((r) => generateRequest(channel, selling, r, this.bal, dayDef(s.day).modChance, this.solo, this.featured()));
    // 어린이 손님: 작은 버거 하나 + 감자튀김 S + 소프트콘
    if (kind === 'kid') {
      const small = ['burger:cheese', 'burger:chicken', 'burger:classic'].filter((id) => selling.has(id));
      request = [
        { menuId: small[this.rng((r) => Math.floor(r.next() * small.length))] ?? 'burger:classic', set: 'none', qty: 1 },
        { menuId: 'fries:S', set: 'none', qty: 1 },
        { menuId: 'dessert:cone', set: 'none', qty: 1 },
      ];
    }
    // 단골: 첫 방문의 주문이 '늘 먹던 것'이 되고, 다음부터는 그대로 주문(아직 파는 메뉴일 때)
    let usual = false;
    if (kind === 'regular') {
      // 감자튀김·음료는 늘 팔아요: 메뉴판에 오르내리는 버거·사이드·디저트만 확인(전엔 감자가 섞이면 단골이 매번 새 주문을 했어요)
      const onMenu = (id: string) => { const base = id.split('|')[0]; return !/^(burger|side|dessert):/.test(base) || selling.has(base); };
      if (s.regular && s.regular.every((e) => onMenu(e.menuId))) {
        request = structuredClone(s.regular);
        usual = true;
      } else s.regular = structuredClone(request);
    }
    if (kind === 'group') {
      for (let k = 0; k < EVENTS.customers.group.extraRequests; k++) request = [...request, ...this.rng((r) => generateRequest(channel, selling, r, this.bal, dayDef(s.day).modChance, this.solo, this.featured()))];
    }
    // 줄이 꽉 차면 손님은 그냥 갑니다(키오스크가 있어도 손님 수는 그대로).
    if (s.line.length >= this.bal.line.max) return;
    // 키오스크: 매장·포장 손님의 절반은 직접 주문해 줄을 서지 않습니다(카운터 주문 받기 일만 줄어듦).
    // 주방에 열린 주문이 많으면 키오스크는 '잠시 후 주문'을 띄워 손님이 줄을 섭니다(주방 과부하 방지).
    const busy = Object.values(s.orders).filter((o) => o.state === 'open').length >= this.bal.line.kioskMaxOpen;
    if (s.owned.upgrades.kiosk && this.rng((r) => r.next()) < 0.5 && !busy) {
      this.createOrder(channel, request, kind);
      return;
    }
    s.line.push({ id: s.nextCustomerId++, channel, request, arrivedAt: s.time, ...(kind ? { kind } : {}), ...(usual ? { usual } : {}) });
  }

  private createOrder(channel: Order['channel'], entries: Customer['request'], kind?: Customer['kind']): Order {
    const s = this.state;
    const { lines, price } = expandEntries(entries, this.featured());
    const order: Order = { id: s.nextOrderId++, channel, lines, price, createdAt: s.time, state: 'open', ...(kind ? { kind } : {}) };
    s.orders[order.id] = order;
    this.emit({ type: 'order.created', orderId: order.id });
    return order;
  }

  private failOrder(o: Order): void {
    const s = this.state;
    o.state = 'failed';
    o.closedAt = s.time;
    delete s.bags[o.id];
    s.dayStats.ordersFailed++;
    s.dayStats.lostFailed = (s.dayStats.lostFailed ?? 0) + o.price;
    s.rating = clampRating(s.rating + this.bal.rating.fail + (o.kind === 'critic' ? EVENTS.customers.critic.ratingBad : 0), this.bal);
    s.drivers = s.drivers.filter((d) => d.orderId !== o.id);
    this.emit({ type: 'order.failed', orderId: o.id });
  }

  // ---------- 공유 요청 ----------

  apply(playerId: string, op: Op, seq?: number): Reply {
    const r = this.handle(playerId, op);
    if (seq !== undefined) this.state.ack[playerId] = seq;
    return r;
  }

  private handle(playerId: string, op: Op): Reply {
    const s = this.state;
    const bal = this.bal;
    switch (op.type) {
      case 'order.submit': {
        const c = s.line.find((x) => x.id === op.customerId);
        if (!c) return { ok: false, error: 'no-customer' };
        if (!sameRequest(c.request, op.entries) || c.channel !== op.channel) return { ok: false, error: 'mismatch' };
        s.line = s.line.filter((x) => x !== c);
        const order = this.createOrder(c.channel, c.request, c.kind);
        return { ok: true, data: order.id };
      }
      case 'pass.take': {
        const i = s.pass.findIndex((x) => x.id === op.itemId);
        if (i < 0) return { ok: false, error: 'no-item' };
        const [item] = s.pass.splice(i, 1);
        return { ok: true, data: item };
      }
      case 'pass.return':
        s.pass.push(op.item);
        return { ok: true };
      case 'pass.put': {
        const item = { id: s.nextItemId++, kind: op.kind, fresh: op.fresh, defect: op.defect };
        s.pass.push(item);
        if (!op.defect) this.answer(op.kind.startsWith('burger:') ? 'burger' : op.kind.startsWith('fries:') || op.kind.startsWith('side:') ? 'side' : '', playerId);
        return { ok: true, data: item };
      }
      case 'bag.set':
        if (op.kinds.length) s.bags[op.orderId] = [...op.kinds];
        else delete s.bags[op.orderId];
        return { ok: true };
      case 'order.handover': {
        delete s.bags[op.orderId];
        const o = s.orders[op.orderId];
        if (!o || o.state !== 'open') return { ok: false, error: 'no-order' };
        const result = judgeOrder(o, op.items, s.time, bal);
        // 특별 손님·이벤트 보정
        const C = EVENTS.customers;
        result.tip = Math.round(result.tip * (eventDef(s.event)?.tipMult ?? 1) * (o.kind === 'rush' ? C.rush.tipMult : o.kind === 'group' ? C.group.tipMult : o.kind === 'kid' ? C.kid.tipMult : o.kind === 'regular' ? C.regular.tipMult : o.kind === 'influencer' ? C.influencer.tipMult : 1));
        if (o.kind === 'critic') result.ratingDelta += result.zone === 'green' && result.errors.length === 0 ? C.critic.ratingGood : C.critic.ratingBad;
        o.state = 'done';
        o.closedAt = s.time;
        o.result = result;
        const st = s.dayStats;
        st.ordersDone++;
        st.sosTotal += s.time - o.createdAt;
        if (result.zone !== 'over') st.zones[result.zone]++;
        st.itemErrors += result.errors.length;
        st.revenue += result.revenue;
        st.tips += result.tip;
        if (result.perfect) st.perfects = (st.perfects ?? 0) + 1;
        if (s.teamTip) {
          result.tip += s.teamTip;
          st.tips += s.teamTip;
          s.teamTip = 0;
        }
        st.freshBonus += result.freshBonus;
        s.rating = clampRating(s.rating + result.ratingDelta, bal);
        if (o.channel === 'deliv') s.deliveryShelf.push({ orderId: o.id });
        // 인플루언서: 완벽한 쟁반이면 사진을 올려 친구들이 바로 찾아와요(줄 자리가 있는 만큼).
        if (o.kind === 'influencer' && result.perfect) for (let k = 0; k < C.influencer.friends; k++) this.spawnArrival('dine');
        this.emit({ type: 'order.done', orderId: o.id });
        return { ok: true, data: result };
      }
      case 'driver.give': {
        const dr = s.drivers.find((d) => d.id === op.driverId && s.time >= d.arrivedAt);
        if (!dr) return { ok: false, error: 'no-driver' };
        if (dr.orderId !== op.orderId || !s.deliveryShelf.some((b) => b.orderId === op.orderId)) return { ok: false, error: 'wrong-bag' };
        s.drivers = s.drivers.filter((d) => d !== dr);
        s.deliveryShelf = s.deliveryShelf.filter((b) => b.orderId !== op.orderId);
        return { ok: true };
      }
      case 'delivery.pause':
        s.deliveryPaused = op.on;
        return { ok: true };
      case 'phu.take': {
        // 그 종류의 칸 중 가장 오래된 패티
        let best: { slot: number; at: number } | null = null;
        s.phu.forEach((slot, i) => {
          if (slot.type === op.pattyType && slot.patties.length > 0) {
            const at = slot.patties[0].enteredAt;
            if (!best || at < best.at) best = { slot: i, at };
          }
        });
        if (!best) return { ok: false, error: 'empty' };
        const { slot } = best as { slot: number; at: number };
        const p = s.phu[slot].patties.shift()!;
        if (s.phu[slot].patties.length === 0) s.phu[slot].type = null;
        return { ok: true, data: p.enteredAt };
      }
      case 'phu.put':
      case 'phu.return': {
        const count = op.type === 'phu.put' ? op.count : 1;
        const enteredAt = op.type === 'phu.put' ? s.time : op.enteredAt;
        const cap = bal.phu.capacity;
        let put = 0;
        while (put < count) {
          const slot =
            s.phu.find((x) => x.type === op.pattyType && x.patties.length < cap) ??
            s.phu.find((x) => x.type === null);
          if (!slot) break;
          slot.type = op.pattyType;
          slot.patties.push({ enteredAt });
          slot.patties.sort((a, b) => a.enteredAt - b.enteredAt);
          put++;
        }
        if (put > 0 && op.type === 'phu.put') this.answer('patty', playerId, op.pattyType);
        return { ok: put > 0, data: put, error: put > 0 ? undefined : 'full' };
      }
      case 'stock.use': {
        const ing = INGREDIENTS[op.ingredientId];
        if (!ing) return { ok: false, error: 'unknown-ingredient' };
        s.dayStats.ingredientCost += ing.cost * op.qty * (eventDef(s.event)?.costMult ?? 1);
        return { ok: true };
      }
      case 'eta':
        s.eta = op.eta;
        return { ok: true };
      case 'stat.waste':
        s.dayStats.wasted += op.qty;
        if (op.burnt) {
          s.dayStats.burnt = (s.dayStats.burnt ?? 0) + 1;
          s.dayStats.burntWaste = (s.dayStats.burntWaste ?? 0) + op.qty;
        }
        return { ok: true };
      case 'ping':
        const ping = { from: playerId, kind: op.kind, at: s.time, ...(op.need?.length ? { need: op.need } : {}) };
        s.pings.push(ping);
        if (op.kind !== 'wait') (s.asks ??= {})[op.kind] = ping;
        this.emit({ type: 'ping', from: playerId, kind: op.kind });
        return { ok: true };
      case 'ready': {
        const p = s.players.find((x) => x.id === playerId);
        if (p) p.ready = op.on;
        if (op.on && this.allReady()) {
          if (s.phase === 'prep') this.openShop();
          else if (s.phase === 'settlement') this.startDay(s.day + 1);
          else if (s.phase === 'gameover' || s.phase === 'clear') this.restart();
          else if (s.phase === 'lobby') this.startDay(1);
        }
        return { ok: true };
      }
      case 'endless':
        if (s.phase !== 'clear') return { ok: false, error: 'not-now' };
        // 정산(상점) 화면으로 돌아가 장비를 사고 6일 차를 시작합니다.
        s.endless = true;
        s.phase = 'settlement';
        s.players.forEach((p) => (p.ready = false));
        return { ok: true };
      case 'shop.buy': {
        if (s.phase !== 'settlement') return { ok: false, error: 'not-now' };
        const item = shopItem(op.id);
        if (!item) return { ok: false, error: 'unknown' };
        if (item.kind === 'menu' ? s.owned.menus.includes(op.id) : (s.owned.upgrades[op.id] ?? 0) >= item.max) return { ok: false, error: 'owned' };
        if (s.money < item.price) return { ok: false, error: 'money' };
        s.money -= item.price;
        if (item.kind === 'menu') s.owned.menus.push(op.id);
        else s.owned.upgrades[op.id] = (s.owned.upgrades[op.id] ?? 0) + 1;
        return { ok: true };
      }
      case 'role.select': {
        if (s.players.some((p) => p.role === op.role && p.id !== playerId && !p.bot)) return { ok: false, error: 'taken' };
        const p = s.players.find((x) => x.id === playerId);
        if (p) p.role = op.role;
        return { ok: true };
      }
    }
  }

  // ---------- 디버그 ----------

  debugSetClock(clock: number): void {
    const s = this.state;
    if (s.phase === 'prep') this.openShop();
    if (s.phase !== 'open') return;
    s.clock = clock;
    s.nextCustomerAt = clock;
  }
}

