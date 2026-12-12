import { BALANCE, MENU } from '../data';
import type { Host } from '../shared/host';
import type { Op } from '../shared/ops';
import type { Item, Order, Role } from '../shared/types';
import { computeShortage, sharedBags } from '../shared/coverage';
import { burgerDef, kindMod, recipeWithMod, sellingMenus } from '../shared/orders';
import { PATTY_TYPES, boardCommand, createBoard, updateBoard, type BoardCommand, type BoardState } from '../stations/board';
import { BROIL_TYPES, binAmount, cookEta, createFry, fryCommand, itemDef, sameEta, shakeDue, updateFry, type FryCommand, type FryItem, type FryState, type Size } from '../stations/fry';
import { counterCommand, createCounter, cupKind, dessertKind, dessertReady, type CounterCommand, type CounterState, type CupSize } from '../stations/counter';

/**
 * 규칙 기반 AI 팀원(6절). 사람과 똑같은 작업대 규칙·공유 요청을 쓰고, 정해진 간격마다 한 동작만 합니다.
 * 매 동작마다 우선순위 목록에서 처음 가능한 일을 합니다.
 */
export type Skill = 'rookie' | 'pro';
export const SKILL_INTERVAL: Record<Skill, number> = { rookie: 1.3, pro: 0.9 };

abstract class Worker<S> {
  state!: S;
  private timer = 0;
  /** 이 시각까지는 손이 묶여 있음(음료 채우기 등) */
  protected busyUntil = 0;
  actions = 0;
  /** 밸런스 진단: 하고 싶은 일을 못 한 이유별 횟수 */
  stalls: Record<string, number> = {};
  protected stall(why: string): void {
    this.stalls[why] = (this.stalls[why] ?? 0) + 1;
  }
  private lastPhase = '';
  /** 밸런스 진단용: 동작 간격(초)을 직접 지정(느린 사람 흉내) */
  intervalOverride = 0;
  /** 밸런스 진단용: 솔로 화면이 자동으로 해 주는 동작(사람 손이 들지 않음) */
  soloFree = new Set<string>();
  /** 마지막 동작이 soloFree였는지 */
  lastFree = false;
  /** 밸런스 진단용: 손이 든 동작 종류별 횟수 */
  handCounts: Record<string, number> = {};
  protected mark(type: string): void {
    this.lastFree = this.soloFree.has(type);
    if (!this.lastFree) this.handCounts[type] = (this.handCounts[type] ?? 0) + 1;
  }

  constructor(protected host: Host, readonly role: Role, public skill: Skill) {}

  protected op(op: Op) {
    return this.host.apply(`ai:${this.role}`, op);
  }

  protected abstract create(): S;
  protected abstract act(): boolean;

  reset(): void {
    this.state = this.create();
  }

  /** 온라인: 끊긴 사람의 작업대 상태를 그대로 이어받습니다. */
  takeOver(state: unknown): void {
    this.state = structuredClone(state) as S;
    this.afterTakeOver();
  }

  protected afterTakeOver(): void {}

  /** 건너뛴 준비 시간(초)만큼 미리 해 둔 일(기본은 없음) */
  protected headStart(_sec: number): void {}

  tick(dt: number): void {
    const s = this.host.state;
    if (s.phase !== this.lastPhase) {
      // 새 하루(준비 시작)마다 작업대를 새로 차립니다. 산 장비가 반영됩니다.
      if (s.phase === 'prep' || this.state === undefined) this.reset();
      // 모두 '준비 완료'를 눌러 준비 시간을 건너뛰면, AI는 그 시간 동안 미리 해 둔 것으로 칩니다.
      if (s.phase === 'open' && (this.lastPhase === 'prep' || this.lastPhase === '') && s.prepEndsAt - s.time > 1) this.headStart(s.prepEndsAt - s.time);
      this.lastPhase = s.phase;
    }
    if (s.phase !== 'open' && s.phase !== 'closing' && s.phase !== 'prep') return;
    this.timer += dt;
    if (this.timer < (this.intervalOverride || SKILL_INTERVAL[this.skill]) || s.time < this.busyUntil) return;
    this.timer = 0;
    if (this.act()) this.actions++;
  }

  /** AiTeam이 채움: 이 자리를 사람이 맡고 있나(AI 모드) */
  humanAt: (r: Role) => boolean = () => false;
  private askedAt: Record<string, number> = {};
  /** 사람이 맡은 자리를 기다릴 때 무전기로 알립니다(종류마다 `ping.askSeconds`에 한 번). */
  protected ask(kind: string, role: Role, need?: string[]): void {
    const st = this.host.state;
    if (st.mode !== 'ai' || !this.humanAt(role)) return;
    if (st.time - (this.askedAt[kind] ?? -1e9) < BALANCE.ping.askSeconds) return;
    this.askedAt[kind] = st.time;
    this.op({ type: 'ping', kind, ...(need?.length ? { need } : {}) });
  }

  private pingSeen: Record<string, number> = {};
  /** 다른 사람이 무전기로 이 종류를 알린 지 `ping.urgentSeconds` 안인가 */
  protected urgent(kind: string): boolean {
    const st = this.host.state;
    for (const p of st.pings) if (p.kind === kind && p.from !== `ai:${this.role}` && p.at > (this.pingSeen[kind] ?? -1e9)) this.pingSeen[kind] = p.at;
    return st.time < (this.pingSeen[kind] ?? -1e9) + BALANCE.ping.urgentSeconds;
  }

  protected openOrders(): Order[] {
    return Object.values(this.host.state.orders)
      .filter((o) => o.state === 'open')
      .sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
  }
}

// ---------------------------------------------------------------- 보드

export class BoardAI extends Worker<BoardState> {
  private targets: (string | null)[] = [];

  protected create(): BoardState {
    const up = this.host.state.owned.upgrades;
    const b = createBoard(BALANCE, up.toaster4 ? 4 : BALANCE.board.toasterSlots);
    this.targets = b.spots.map(() => null);
    return b;
  }

  /** 사람이 만들던 버거: 지금 쌓인 재료를 모두 포함하는 부족한 메뉴를 목표로 잡고, 없으면 버립니다. */
  protected afterTakeOver(): void {
    this.targets = this.state.spots.map(() => null);
    const short = computeShortage(this.openOrders(), this.host.state.pass, sharedBags(this.host.state), 'board');
    this.state.spots.forEach((sp, i) => {
      if (sp.length === 0) return;
      const have = sp.map((l) => l.ing);
      const kind = Object.keys(short).find((k) => {
        const def = burgerDef(k);
        if (!def) return false;
        const rest = [...recipeWithMod(def.recipe, kindMod(k))];
        return have.every((ing) => {
          const j = rest.indexOf(ing);
          if (j < 0) return false;
          rest.splice(j, 1);
          return true;
        });
      });
      if (kind) this.targets[i] = kind;
      else {
        this.select(i);
        this.run({ type: 'spot.trash' });
      }
    });
  }

  /** 토스터 4칸: 받침+토스터 안 번이 받침 한도보다 적으면 번이 저절로 들어가요(손이 들지 않음). */
  private autoToast(): void {
    if (!this.host.state.owned.upgrades.toaster4 || this.host.state.phase === 'closing') return;
    for (;;) {
      const b = this.state;
      const toasting = b.toaster.filter((t) => t !== null).length;
      if (b.rack + toasting >= BALANCE.board.rackMax || !b.toaster.some((t) => t === null) || b.bins.bun <= 0) return;
      const r = boardCommand(b, { type: 'toaster.load' }, { now: this.host.state.time, selling: [] });
      if (!r.ok) return;
      this.state = r.state;
      for (const o of r.ops) this.op(o);
    }
  }

  private run(cmd: BoardCommand): boolean {
    this.mark(cmd.type);
    const s = this.host.state;
    const selling = sellingMenus(s.day, s.owned.menus);
    const r = boardCommand(this.state, cmd, { now: s.time, selling: MENU.burgers.filter((b) => selling.has(b.id)) });
    if (!r.ok) return false;
    this.state = r.state;
    for (const o of r.ops) this.op(o);
    return true;
  }

  private pingAt = -1e9;

  private select(i: number): void {
    if (this.state.selected !== i) this.run({ type: 'spot.select', spot: i });
  }

  private phuCount(type: string): number {
    return this.host.state.phu.filter((p) => p.type === type).reduce((n, p) => n + p.patties.length, 0);
  }

  protected act(): boolean {
    const now = this.host.state.time;
    this.state = updateBoard(this.state, now);
    this.autoToast();
    const s = this.state;
    if (s.defect) return this.run({ type: 'defect.send' });
    // ① 완성된 버거 포장
    for (let i = 0; i < s.spots.length; i++) {
      if (s.spots[i].at(-1)?.ing === 'bun_top') {
        this.select(i);
        this.targets[i] = null;
        return this.run({ type: 'wrap' });
      }
    }
    // ①-2 번이 모자라기 전에: 받침+토스터 안 번이 2개 미만이면 조립보다 먼저 한 번 넣어 둡니다(8초 기다림 방지).
    const toasting = s.toaster.filter((t) => t !== null).length;
    if (s.rack + toasting < 2 && s.toaster.some((t) => t === null) && s.bins.bun > 0 && this.host.state.phase !== 'closing') {
      return this.run({ type: this.intervalOverride && s.toaster.filter((t) => t === null).length > 1 ? 'toaster.fill' : 'toaster.load' });
    }
    // ② 진행 중인 버거의 다음 재료('버거 급해요'를 들으면 거의 다 된 버거부터 마무리)
    const order = s.spots.map((_, i) => i);
    if (this.urgent('burger')) order.sort((a, b) => s.spots[b].length - s.spots[a].length);
    for (const i of order) {
      const kind = this.targets[i];
      if (!kind || s.spots[i].length === 0) continue;
      const def = burgerDef(kind);
      if (!def) continue;
      // 남은 재료(레시피 − 이미 쌓인 것). 순서는 상관없지만 위 번은 맨 마지막.
      const recipe = [...recipeWithMod(def.recipe, kindMod(kind))];
      for (const l of s.spots[i]) {
        const j = recipe.indexOf(l.ing);
        if (j >= 0) recipe.splice(j, 1);
      }
      const next = recipe[0] ?? 'bun_top';
      this.select(i);
      if (next === 'bun_top') return this.run({ type: 'crown', dx: 0 });
      if (PATTY_TYPES.includes(next)) {
        const r = this.op({ type: 'phu.take', pattyType: next });
        if (!r.ok) {
          this.stall('mid-no-patty');
          this.ask('patty', 'fry', [next]);
          continue;
        }
        if (!this.run({ type: 'patty.add', pattyType: next, enteredAt: r.data as number, dx: 0 })) this.op({ type: 'phu.return', pattyType: next, enteredAt: r.data as number });
        return true;
      }
      if (s.bins[next] <= 0) return this.run({ type: 'restock', bin: next });
      // 사람이 레일을 한 번에 쓸어 담듯, 이어지는 토핑을 한 동작에 올립니다.
      let ok = false;
      for (let k = 0; k < recipe.length; k++) {
        const ing = recipe[k];
        if (ing === 'bun_top' || PATTY_TYPES.includes(ing) || (this.state.bins[ing] ?? 0) <= 0) {
          // 느린 사람 흉내: 쌓는 순서는 상관없어서 실제 화면에서는 패티 칸을 건너뛰고 토핑을 한 번에 쓸어 담습니다.
          if (this.intervalOverride) continue;
          break;
        }
        if (!this.run({ type: 'add', ingredient: ing, dx: 0 })) break;
        ok = true;
      }
      return ok;
    }
    // ③ 부족한 버거 시작(패티가 있을 때)
    const empty = s.spots.findIndex((sp) => sp.length === 0);
    const wanted = Object.values(computeShortage(this.openOrders(), this.host.state.pass, sharedBags(this.host.state), 'board')).reduce((a, b) => a + b, 0) - this.targets.filter(Boolean).length;
    if (wanted > 0 && empty < 0) this.stall('spots-full');
    if (wanted > 0 && empty >= 0 && s.rack === 0) this.stall('no-bun');
    if (empty >= 0 && s.rack > 0) {
      const short = computeShortage(this.openOrders(), this.host.state.pass, sharedBags(this.host.state), 'board');
      for (const k of this.targets) if (k && short[k]) short[k]--;
      const lacking = new Set<string>();
      for (const o of this.openOrders()) {
        const line = o.lines.find((l) => (short[l.kind] ?? 0) > 0);
        if (!line) continue;
        const def = burgerDef(line.kind)!;
        const patties = def.recipe.filter((r) => PATTY_TYPES.includes(r));
        if (patties.every((p) => this.phuCount(p) >= patties.filter((x) => x === p).length)) {
          this.select(empty);
          this.targets[empty] = line.kind;
          return this.run({ type: 'bun.place' });
        }
        for (const p of patties) if (this.phuCount(p) < patties.filter((x) => x === p).length) lacking.add(p);
      }
      if (wanted > 0) {
        this.stall('no-patty');
        this.ask('patty', 'fry', [...lacking]);
        // 느린 사람 흉내: 화면의 '알리기' 버튼처럼 8초에 한 번 프라이에 패티를 부탁합니다.
        if (this.intervalOverride && this.host.state.mode !== 'solo' && this.host.state.time - this.pingAt >= 8) {
          this.pingAt = this.host.state.time;
          this.op({ type: 'ping', kind: 'patty' });
        }
      }
    }
    // ④ 토스터에 번(남는 칸도 미리 채워 두면 몰릴 때 덜 기다려요. 4구 토스터만 빼 봤더니 손해였음)
    if (s.toaster.some((t) => t === null) && s.bins.bun > 0) {
      return this.run({ type: this.intervalOverride && s.toaster.filter((t) => t === null).length > 1 ? 'toaster.fill' : 'toaster.load' });
    }
    if (s.bins.bun <= 0) return this.run({ type: 'restock', bin: 'bun' });
    // ⑤ 재료통 보충
    for (const [bin, n] of Object.entries(s.bins)) if (n <= 4) return this.run({ type: 'restock', bin });
    return false;
  }
}

// ---------------------------------------------------------------- 프라이

export class FryAI extends Worker<FryState> {
  private want: number[] = [];

  protected create(): FryState {
    const up = this.host.state.owned.upgrades;
    const f = createFry(BALANCE, BALANCE.broiler.lanes + (up.broilerLane ?? 0), BALANCE.fryer.baskets + (up.fryerBasket ?? 0));
    this.want = f.baskets.map(() => 0);
    return f;
  }

  private run(cmd: FryCommand): boolean {
    this.mark(cmd.type);
    const r = fryCommand(this.state, cmd, this.host.state.time);
    if (!r.ok) return false;
    this.state = r.state;
    for (const o of r.ops) this.op(o);
    return true;
  }

  private room(type: string): number {
    const cap = BALANCE.phu.capacity;
    return this.host.state.phu.reduce((n, s) => n + (s.type === type ? cap - s.patties.length : s.type === null ? cap : 0), 0);
  }

  /** 지금 열린 버거 주문이 기다리는 패티 수(종류별) */
  private pattyNeed(): Record<string, number> {
    const st = this.host.state;
    const need: Record<string, number> = {};
    for (const [k, n] of Object.entries(computeShortage(this.openOrders(), st.pass, sharedBags(this.host.state), 'board'))) {
      const b = burgerDef(k);
      if (b) for (const r of recipeWithMod(b.recipe, kindMod(k))) if (PATTY_TYPES.includes(r)) need[r] = (need[r] ?? 0) + n;
    }
    return need;
  }

  /** 최근 60초 주문 속도 × 40초 = 앞으로 필요할 패티 예상(PLAN 6절은 55초, 시뮬레이션에서 40초가 폐기가 적음) */
  private forecast(type: string): number {
    const st = this.host.state;
    let n = 0;
    for (const o of Object.values(st.orders)) {
      if (st.time - o.createdAt > 60) continue;
      for (const l of o.lines) {
        const b = burgerDef(l.kind);
        if (b) n += recipeWithMod(b.recipe, kindMod(l.kind)).filter((r) => r === type).length * l.qty;
      }
    }
    // 영업 첫 1분(과 준비 시간)에는 기록이 없으니 종류마다 2장을 미리 굽습니다.
    if (st.phase === 'prep' || st.clock < 60) n = Math.max(n, 2 * (60 / 40));
    return Math.round((n / 60) * 40);
  }

  /** 주문에 필요한데 보관함에 자리가 없는 패티 종류가 있나 */
  private slotJam(need: Record<string, number>): boolean {
    return Object.entries(need).some(([t, n]) => n > this.havePatty(t) && this.room(t) === 0);
  }

  /** 준비 시간을 건너뛰면: 그동안 넣었을 패티·바스켓을 넣고, 건너뛴 시간만큼 먼저 익은 것으로 칩니다. */
  protected headStart(sec: number): void {
    const n = Math.max(1, Math.floor(sec / (this.intervalOverride || SKILL_INTERVAL[this.skill])));
    for (let i = 0; i < n; i++) if (!this.act()) break;
    const now = this.host.state.time;
    const f = this.state;
    for (const lane of f.lanes) for (const p of lane) p.doneAt = Math.max(now, p.doneAt - sec);
    f.laneLast = f.laneLast.map((t) => t - sec);
    for (const b of f.baskets) if (b.state === 'cooking') {
      b.start -= sec;
      b.doneAt = Math.max(now, b.doneAt - sec);
    }
  }

  private havePatty(type: string): number {
    const st = this.host.state;
    const s = this.state;
    return (
      st.phu.filter((p) => p.type === type).reduce((n, p) => n + p.patties.length, 0) +
      s.pan.filter((p) => p.type === type).length +
      s.lanes.reduce((n, l) => n + l.filter((p) => p.type === type).length, 0) +
      s.baskets.filter((b) => b.item === type).reduce((n, b) => n + b.qty, 0)
    );
  }

  protected act(): boolean {
    const st = this.host.state;
    const now = st.time;
    const up = updateFry(this.state, now);
    this.state = up.state;
    for (const o of up.ops) this.op(o);
    // 굽는 중인 패티가 언제 나오는지 보드에 알려 줘요(보드 화면 '⏳ 비프 12초').
    const eta = cookEta(this.state);
    if (!sameEta(st.eta, eta)) this.op({ type: 'eta', eta });
    const s = this.state;
    // ① 완료된 바스켓 건지기
    for (let i = 0; i < s.baskets.length; i++) {
      const b = s.baskets[i];
      if (b.state === 'cooking' && now >= b.doneAt) {
        const to = itemDef(b.item!)!.to;
        if (this.run({ type: 'basket.lift', basket: i, to, room: to === 'phu' ? this.room(b.item!) : undefined })) return true;
      }
    }
    // ② 흔들기
    for (let i = 0; i < s.baskets.length; i++) if (shakeDue(s.baskets[i], now)) return this.run({ type: 'basket.shake', basket: i });
    // '사이드 급해요': 소금 치고 모자란 감자·사이드부터 보냅니다.
    const sideRush = this.urgent('side');
    if (sideRush && this.sendShort()) return true;
    // ③ 출구 팬 → 보관함(브로일러 3레인은 다 구운 패티가 보관함으로 저절로 미끄러져요: 손이 들지 않음)
    if (st.owned.upgrades.broilerLane) {
      for (const t of BROIL_TYPES) {
        if (!s.pan.some((p) => p.type === t) || this.room(t) <= 0) continue;
        const r = fryCommand(this.state, { type: 'pan.move', patty: t, room: this.room(t) }, now);
        if (!r.ok) continue;
        this.state = r.state;
        for (const o of r.ops) this.op(o);
      }
    }
    for (const t of BROIL_TYPES) if (s.pan.some((p) => p.type === t) && this.room(t) > 0) return this.run({ type: 'pan.move', patty: t, room: this.room(t) });
    // 보드가 '패티 알리기'를 누르면 잠시 동안 모자란 패티부터 굽습니다.
    if (this.urgent('patty') && this.urgentPatty()) return true;
    // ④ 소금
    if (!s.salted && s.bin.length) return this.run({ type: 'salt' });
    // ⑤ 부족한 감자튀김·사이드 담기
    if (this.sendShort()) return true;
    const short = computeShortage(this.openOrders(), st.pass, sharedBags(this.host.state), 'fry');
    // ⑥ 바스켓 채우기·담그기
    for (let i = 0; i < s.baskets.length; i++) {
      const b = s.baskets[i];
      if (b.state !== 'loading') continue;
      if (b.qty < this.want[i] && (s.freezer[b.item!] ?? 0) > 0) return this.run({ type: 'basket.add', basket: i, item: b.item! });
      return this.run({ type: 'basket.drop', basket: i });
    }
    const free = s.baskets.findIndex((b) => b.state === 'empty');
    if (free >= 0) {
      const pick = this.pickFry(short, sideRush);
      if (pick && (s.freezer[pick.item] ?? 0) > 0) {
        this.want[free] = pick.qty;
        // 사람 흉내(밸런스 HUMAN/솔로)는 봉지를 대고 있는 한 동작에 원하는 만큼 부어요.
        if (this.intervalOverride) {
          let ok = false;
          for (let k = 0; k < pick.qty; k++) ok = this.run({ type: 'basket.add', basket: free, item: pick.item }) || ok;
          return ok;
        }
        return this.run({ type: 'basket.add', basket: free, item: pick.item });
      }
    }
    // ⑦ 브로일러
    const need = this.pattyNeed();
    const selling = sellingMenus(st.day, st.owned.menus);
    for (const t of BROIL_TYPES) {
      if (![...selling].some((id) => burgerDef(id)?.recipe.includes(t))) continue;
      // 보관함 칸은 종류끼리 다툽니다. 칸이 있는 종류만 여유 1장을 둡니다.
      const hasSlot = st.phu.some((p) => p.type === t);
      // 보관함 칸이 막혀 다른 종류가 못 들어가면 여유분 없이 주문 몫만 굽습니다(남은 칸에서 상해 버려지는 걸 막음).
      const buffer = this.slotJam(need) ? 0 : Math.max(hasSlot || (need[t] ?? 0) > 0 ? 1 : 0, this.forecast(t));
      const base = (need[t] ?? 0) + buffer;
      const target = Math.min(base, BALANCE.phu.capacity + 2);
      if (this.havePatty(t) < target && (s.freezer[t] ?? 0) > 0 && this.room(t) > 0) {
        for (let lane = 0; lane < s.lanes.length; lane++) if (this.run({ type: 'broiler.load', lane, patty: t })) return true;
      }
    }
    // ⑧ 냉동고 보충
    for (const [k, n] of Object.entries(s.freezer)) if (n <= 3) return this.run({ type: 'restock', bin: k });
    return false;
  }

  /** 주문에 모자란 감자튀김·사이드를 하나 담아 보냄 */
  private sendShort(): boolean {
    const s = this.state;
    const short = computeShortage(this.openOrders(), this.host.state.pass, sharedBags(this.host.state), 'fry');
    for (const o of this.openOrders()) {
      for (const l of o.lines) {
        if (!(short[l.kind] > 0)) continue;
        if (l.kind.startsWith('fries:')) {
          const size = l.kind.slice(6) as Size;
          if (!s.salted && s.bin.length) return this.run({ type: 'salt' });
          if (s.salted && binAmount(s) >= BALANCE.fryer.scoop[size].portion - 1e-9) return this.run({ type: 'scoop', size, fill: 1.1 });
        } else if (l.kind.startsWith('side:')) {
          const side = l.kind.slice(5);
          if (s.tray[side]?.length) return this.run({ type: 'side.send', side });
        }
      }
    }
    return false;
  }

  /** 주문에 모자란 패티 하나를 바로 굽기 시작(브로일러 레인 또는 빈 바스켓) */
  private urgentPatty(): boolean {
    const s = this.state;
    const need = this.pattyNeed();
    for (const [t, n] of Object.entries(need)) {
      if (n <= this.havePatty(t) || (s.freezer[t] ?? 0) <= 0 || this.room(t) <= 0) continue;
      if (BROIL_TYPES.includes(t as never)) {
        for (let lane = 0; lane < s.lanes.length; lane++) if (this.run({ type: 'broiler.load', lane, patty: t })) return true;
      } else {
        const free = s.baskets.findIndex((b) => b.state === 'empty');
        if (free < 0) continue;
        const qty = Math.max(1, Math.min(2, n - this.havePatty(t), this.room(t)));
        this.want[free] = qty;
        return this.run({ type: 'basket.add', basket: free, item: t as FryItem });
      }
    }
    return false;
  }

  private pickFry(short: Record<string, number>, sideFirst = false): { item: FryItem; qty: number } | null {
    const st = this.host.state;
    const need = this.pattyNeed();
    const selling = sellingMenus(st.day, st.owned.menus);
    if (sideFirst) {
      const sf = this.pickSideFries(short);
      if (sf) return sf;
    }
    for (const t of ['patty_chicken', 'patty_shrimp'] as FryItem[]) {
      if (![...selling].some((id) => burgerDef(id)?.recipe.includes(t))) continue;
      const hasSlot = st.phu.some((p) => p.type === t);
      const buffer = this.slotJam(need) ? 0 : Math.max(hasSlot ? 1 : 0, Math.min(2, this.forecast(t)));
      const target = Math.min((need[t] ?? 0) + buffer, BALANCE.phu.capacity);
      const have = this.havePatty(t);
      const qty = Math.min(2, target - have);
      if (qty > 0 && this.room(t) >= qty) return { item: t, qty };
    }
    return this.pickSideFries(short);
  }

  private pickSideFries(short: Record<string, number>): { item: FryItem; qty: number } | null {
    const s = this.state;
    for (const [k, n] of Object.entries(short)) {
      if (!k.startsWith('side:')) continue;
      const side = k.slice(5) as FryItem;
      const have = (s.tray[side]?.length ?? 0) + s.baskets.filter((b) => b.item === side).reduce((a, b) => a + b.qty, 0);
      if (have < n) return { item: side, qty: Math.min(2, n - have) };
    }
    let friesNeed = 0;
    for (const [k, n] of Object.entries(short)) if (k.startsWith('fries:')) friesNeed += BALANCE.fryer.scoop[k.slice(6) as Size].portion * n;
    const friesHave = binAmount(s) + s.baskets.filter((b) => b.item === 'fries').reduce((a, b) => a + b.qty, 0);
    if (friesHave < friesNeed + 1.5 && binAmount(s) + 4 <= BALANCE.fryer.binCapacity) return { item: 'fries', qty: 4 };
    return null;
  }
}

// ---------------------------------------------------------------- 카운터

export class CounterAI extends Worker<CounterState> {
  private frontSince = new Map<number, number>();

  /** 오래 기다린 주문이 사람이 맡은 주방 자리 품목을 기다리면 무전기로 알립니다. */
  private askKitchen(): void {
    const st = this.host.state;
    const old = this.openOrders().find((o) => st.time - o.createdAt > BALANCE.ping.askWait);
    if (!old) return;
    const bags = sharedBags(st);
    const sum = (r: 'board' | 'fry') => Object.values(computeShortage([old], st.pass, bags, r)).reduce((a, b) => a + b, 0);
    if (sum('board') > 0) this.ask('burger', 'board');
    if (sum('fry') > 0) this.ask('side', 'fry');
  }

  protected create(): CounterState {
    const up = this.host.state.owned.upgrades;
    return { ...createCounter(BALANCE, BALANCE.counter.cupSlots + (up.dispenser ? 2 : 0), BALANCE.counter.bags + (up.packStation ?? 0)), ...(up.dispenser ? { autoLid: true } : {}) };
  }

  private run(cmd: CounterCommand): boolean {
    this.mark(cmd.type);
    const r = counterCommand(this.state, cmd, this.host.state.time);
    if (!r.ok) return false;
    this.state = r.state;
    for (const o of r.ops) this.op(o);
    return true;
  }

  /** 용기에 아직 모자란 품목 종류 */
  private missing(orderId: number, items: Item[]): string[] {
    const o = this.host.state.orders[orderId];
    if (!o) return [];
    const have = new Map<string, number>();
    for (const it of items) have.set(it.kind, (have.get(it.kind) ?? 0) + 1);
    const out: string[] = [];
    for (const l of o.lines) {
      const n = l.qty - (have.get(l.kind) ?? 0);
      for (let i = 0; i < n; i++) out.push(l.kind);
      if (n < 0) have.set(l.kind, -n);
      else have.delete(l.kind);
    }
    return out;
  }

  private pos(): boolean {
    const c = this.host.state.line[0];
    if (!c) return false;
    const r = this.op({ type: 'order.submit', customerId: c.id, entries: c.request, channel: c.channel });
    return r.ok;
  }

  protected act(): boolean {
    const st = this.host.state;
    const now = st.time;
    const s = this.state;
    const front = st.line[0];
    if (front && !this.frontSince.has(front.id)) this.frontSince.set(front.id, now);
    this.askKitchen();
    // ① 오래 기다린 손님 먼저
    if (front && now - front.arrivedAt > 25) return this.pos();
    // ② 다 담긴 용기 전달
    for (let i = 0; i < s.packs.length; i++) {
      const p = s.packs[i];
      if (!p) continue;
      if (!st.orders[p.orderId] || st.orders[p.orderId].state !== 'open') {
        for (const it of p.items) if (it.id >= 0) this.op({ type: 'pass.return', item: it });
        this.state.packs[i] = null;
        continue;
      }
      if (this.missing(p.orderId, p.items).length === 0) return this.run({ type: 'pack.close', spot: i });
    }
    // ③ 담을 수 있는 물건 담기
    for (let i = 0; i < s.packs.length; i++) {
      const p = s.packs[i];
      if (!p) continue;
      // 느린 사람 흉내: 패스 쓸어 담기(R64)는 한 번 끌기로 빠진 종류를 모두 담습니다.
      if (this.intervalOverride) {
        let n = 0;
        for (const kind of this.missing(p.orderId, p.items)) {
          const it = this.host.state.pass.filter((x) => x.kind === kind).sort((a, b) => Number(a.defect) - Number(b.defect))[0];
          if (!it) continue;
          const r = this.op({ type: 'pass.take', itemId: it.id });
          if (!r.ok) continue;
          if (n === 0) this.mark('pack.add');
          const c = counterCommand(this.state, { type: 'pack.add', spot: i, item: r.data as Item }, this.host.state.time);
          if (!c.ok) { this.op({ type: 'pass.return', item: r.data as Item }); continue; }
          this.state = c.state;
          for (const o of c.ops) this.op(o);
          n++;
        }
        if (n > 0) return true;
      }
      for (const kind of this.missing(p.orderId, p.items)) {
        const it = st.pass.filter((x) => x.kind === kind).sort((a, b) => Number(a.defect) - Number(b.defect))[0];
        if (it) {
          const r = this.op({ type: 'pass.take', itemId: it.id });
          if (r.ok) return this.run({ type: 'pack.add', spot: i, item: r.data as Item });
        }
        const cup = s.cups.findIndex((c) => c?.lid && cupKind(c) === kind);
        if (cup >= 0) return this.run({ type: 'pack.take.cup', spot: i, slot: cup });
        if (dessertReady(s.cone) && dessertKind(s.cone!) === kind) return this.run({ type: 'pack.take.cone', spot: i });
      }
    }
    // ④ 다 찬 음료 뚜껑, 선데 시럽
    for (let i = 0; i < s.cups.length; i++) if (s.cups[i] && !s.cups[i]!.lid && s.cups[i]!.fill >= 0.8) return this.run({ type: 'cup.lid', slot: i });
    // ⑤ 열린 용기에 필요한 음료·디저트 만들기
    const want: string[] = [];
    for (const p of s.packs) if (p) want.push(...this.missing(p.orderId, p.items).filter((k) => k.startsWith('drink:') || k.startsWith('dessert:')));
    const made = [...s.cups.filter((c) => c?.lid).map((c) => cupKind(c!)), ...(s.cone && dessertReady(s.cone) ? [dessertKind(s.cone)] : [])];
    for (const k of made) {
      const j = want.indexOf(k);
      if (j >= 0) want.splice(j, 1);
    }
    for (const k of want) {
      if (k.startsWith('drink:')) {
        const [, flavor, size] = k.split(':');
        const slot = s.cups.findIndex((c) => c === null);
        if (slot < 0) continue;
        this.run({ type: 'cup.place', size: size as CupSize });
        const t = (size === 'M' ? BALANCE.counter.fillM : BALANCE.counter.fillL) * 0.95;
        this.run({ type: 'cup.pour', slot, flavor, dt: t });
        this.run({ type: 'cup.release', slot });
        this.busyUntil = now + t;
        return true;
      }
      if (k.startsWith('dessert:') && !s.cone) {
        const cup = k.split(':')[1] as 'cone' | 'sundae' | 'shake';
        this.run({ type: 'cone.take', kind: cup });
        this.run({ type: 'cone.pour', dt: BALANCE.counter.coneSeconds * 0.92 });
        this.run({ type: 'cone.release' });
        if (cup !== 'cone') this.run({ type: 'cone.syrup', flavor: k.split(':')[2] });
        // 셰이크는 좌우로 흔드는 시간이 더 듭니다(한 동작으로 봄).
        if (cup === 'shake') this.run({ type: 'cone.shake', amount: 1.1, end: true });
        this.busyUntil = now + BALANCE.counter.coneSeconds + (cup === 'shake' ? BALANCE.counter.shakeSeconds : 0);
        return true;
      }
    }
    // ⑥ 빈 포장 자리에 가장 오래된 주문 열기
    const spot = s.packs.findIndex((p) => p === null);
    if (spot >= 0) {
      const packed = new Set(s.packs.filter(Boolean).map((p) => p!.orderId));
      const o = this.openOrders().find((x) => !packed.has(x.id));
      if (o) return this.run({ type: 'pack.open', spot, orderId: o.id });
    }
    // ⑦ 줄에 손님이 있으면 주문 받기(조금 듣고 입력하는 시간)
    if (front && now - (this.frontSince.get(front.id) ?? now) >= 3) return this.pos();
    // ⑧ 기사에게 봉투
    for (const d of st.drivers) {
      if (now >= d.arrivedAt && st.deliveryShelf.some((b) => b.orderId === d.orderId)) return this.op({ type: 'driver.give', driverId: d.id, orderId: d.orderId }).ok;
    }
    return false;
  }
}

/** 세 포지션 AI. 사람이 맡은 포지션은 꺼 둡니다. */
export class AiTeam {
  enabled: Record<Role, boolean> = { board: false, fry: false, counter: false };
  readonly workers: Record<Role, BoardAI | FryAI | CounterAI>;

  constructor(host: Host, skill: Skill = 'pro') {
    this.workers = { board: new BoardAI(host, 'board', skill), fry: new FryAI(host, 'fry', skill), counter: new CounterAI(host, 'counter', skill) };
    for (const w of Object.values(this.workers)) w.humanAt = (r) => !this.enabled[r];
  }

  setSkill(skill: Skill): void {
    for (const w of Object.values(this.workers)) w.skill = skill;
  }

  tick(dt: number): void {
    for (const r of ['counter', 'fry', 'board'] as Role[]) if (this.enabled[r]) this.workers[r].tick(dt);
  }
}
