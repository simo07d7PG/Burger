import { BALANCE, INGREDIENTS } from '../data';
import type { Host } from '../shared/host';
import type { Op } from '../shared/ops';
import type { Item, Order, Role } from '../shared/types';
import { computeShortage, sharedBags } from '../shared/coverage';
import { burgerDef, kindRole, sellingMenus } from '../shared/orders';
import { PATTY_TYPES } from '../stations/board';

/**
 * 자동 처리 스텁(M0). 포지션별로 켜면 그 포지션의 결과물이 일정 시간 뒤 자동으로 생깁니다.
 * 규칙 기반 AI(M6)가 들어오면 대체됩니다.
 */
export class StubBots {
  enabled: Record<Role, boolean> = { board: false, fry: false, counter: false };
  private timers = { patty: 0, side: 0, burger: 0 };
  private front: { id: number; since: number } | null = null;
  private readyOrders = new Map<number, number>();
  private s = BALANCE.stub;

  constructor(private host: Host) {}

  private op(role: Role, op: Op) {
    return this.host.apply(`stub:${role}`, op);
  }

  private openOrders(): Order[] {
    return Object.values(this.host.state.orders)
      .filter((o) => o.state === 'open')
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  tick(dt: number): void {
    const phase = this.host.state.phase;
    if (phase !== 'open' && phase !== 'closing') return;
    if (this.enabled.fry) this.fry(dt);
    if (this.enabled.board) this.board(dt);
    if (this.enabled.counter) this.counter();
  }

  // ---------- 프라이 ----------
  private fry(dt: number): void {
    const st = this.host.state;
    this.timers.patty += dt;
    this.timers.side += dt;
    if (this.timers.patty >= this.s.fryPattyEvery) {
      this.timers.patty = 0;
      // 판매 중인 버거에 쓰는 패티 종류별로, 부족 버거가 필요로 하는 수 + 여유분보다 적으면 1장 투입
      const selling = sellingMenus(st.day, st.owned.menus);
      const shortage = computeShortage(this.openOrders(), st.pass, sharedBags(this.host.state), 'board');
      const need: Record<string, number> = {};
      for (const id of selling) {
        const b = burgerDef(id);
        if (!b) continue;
        for (const ing of b.recipe) if (PATTY_TYPES.includes(ing)) need[ing] = need[ing] ?? 0;
      }
      for (const [kind, n] of Object.entries(shortage)) {
        const b = burgerDef(kind);
        if (b) for (const ing of b.recipe) if (PATTY_TYPES.includes(ing)) need[ing] = (need[ing] ?? 0) + n;
      }
      let best: string | null = null;
      let bestGap = 0;
      for (const [type, n] of Object.entries(need)) {
        const have = st.phu.filter((p) => p.type === type).reduce((s, p) => s + p.patties.length, 0);
        const gap = n + (n > 0 ? 0 : this.s.fryPattyTarget) - have;
        if (gap > bestGap) {
          bestGap = gap;
          best = type;
        }
      }
      if (best && this.op('fry', { type: 'phu.put', pattyType: best, count: 1 }).ok) {
        this.op('fry', { type: 'stock.use', ingredientId: best, qty: 1 });
      }
    }
    if (this.timers.side >= this.s.frySideEvery) {
      this.timers.side = 0;
      const shortage = computeShortage(this.openOrders(), st.pass, sharedBags(this.host.state), 'fry');
      const kind = this.oldestNeeded(shortage);
      if (kind) {
        this.op('fry', { type: 'pass.put', kind, fresh: true, defect: false });
        const ing = kind.startsWith('fries:') ? 'fries' : kind.slice(5);
        if (INGREDIENTS[ing]) this.op('fry', { type: 'stock.use', ingredientId: ing, qty: 1 });
      }
    }
  }

  /** 부족한 종류 중 가장 오래된 주문에 들어 있는 것 */
  private oldestNeeded(shortage: Record<string, number>): string | null {
    for (const o of this.openOrders()) for (const l of o.lines) if (shortage[l.kind]) return l.kind;
    return null;
  }

  // ---------- 보드 ----------
  private board(dt: number): void {
    const st = this.host.state;
    this.timers.burger += dt;
    if (this.timers.burger < this.s.boardBurgerEvery) return;
    const shortage = computeShortage(this.openOrders(), st.pass, sharedBags(this.host.state), 'board');
    const kind = this.oldestNeeded(shortage);
    if (!kind) return;
    const b = burgerDef(kind)!;
    const patties = b.recipe.filter((r) => PATTY_TYPES.includes(r));
    const available = (type: string) => st.phu.filter((p) => p.type === type).reduce((s, p) => s + p.patties.length, 0);
    if (patties.some((p) => available(p) < patties.filter((x) => x === p).length)) return;
    this.timers.burger = 0;
    let fresh = true;
    for (const p of patties) {
      const r = this.op('board', { type: 'phu.take', pattyType: p });
      if (st.time - (r.data as number) > BALANCE.phu.freshSeconds) fresh = false;
    }
    for (const ing of b.recipe) if (!PATTY_TYPES.includes(ing) && INGREDIENTS[ing].cost > 0) this.op('board', { type: 'stock.use', ingredientId: ing, qty: 1 });
    this.op('board', { type: 'stock.use', ingredientId: 'bun', qty: 1 });
    this.op('board', { type: 'stock.use', ingredientId: 'wrap', qty: 1 });
    this.op('board', { type: 'pass.put', kind, fresh, defect: false });
  }

  // ---------- 카운터 ----------
  private counter(): void {
    const st = this.host.state;
    // 접수
    const c = st.line[0];
    if (c) {
      if (!this.front || this.front.id !== c.id) this.front = { id: c.id, since: st.time };
      if (st.time - this.front.since >= this.s.counterSubmitDelay) {
        this.op('counter', { type: 'order.submit', customerId: c.id, entries: c.request, channel: c.channel });
        this.front = null;
      }
    }
    // 전달: 주방 품목이 전달대에 다 있으면 잠시 뒤 포장·전달 (음료·디저트는 스텁이 즉시 만든 것으로 침)
    for (const o of this.openOrders()) {
      const kitchen = o.lines.filter((l) => kindRole(l.kind) !== 'counter');
      const pool = [...st.pass];
      const picked: Item[] = [];
      let complete = true;
      for (const l of kitchen) {
        for (let i = 0; i < l.qty; i++) {
          const idx = pool.findIndex((p) => p.kind === l.kind);
          if (idx < 0) {
            complete = false;
            break;
          }
          picked.push(pool.splice(idx, 1)[0]);
        }
        if (!complete) break;
      }
      if (!complete) {
        this.readyOrders.delete(o.id);
        continue;
      }
      const since = this.readyOrders.get(o.id) ?? st.time;
      this.readyOrders.set(o.id, since);
      if (st.time - since < this.s.counterHandoverDelay) continue;
      for (const it of picked) this.op('counter', { type: 'pass.take', itemId: it.id });
      const items: Item[] = [...picked];
      for (const l of o.lines) {
        if (kindRole(l.kind) !== 'counter') continue;
        for (let i = 0; i < l.qty; i++) {
          items.push({ id: -1, kind: l.kind, fresh: false, defect: false });
          const ing = l.kind.startsWith('drink:') ? `cup_${l.kind.split(':')[2]}` : l.kind.split(':')[1];
          if (INGREDIENTS[ing]) this.op('counter', { type: 'stock.use', ingredientId: ing, qty: 1 });
        }
      }
      this.op('counter', { type: 'order.handover', orderId: o.id, items });
      this.readyOrders.delete(o.id);
      break; // 한 틱에 한 건
    }
    // 기사
    for (const d of st.drivers) {
      if (st.time - d.arrivedAt >= this.s.counterDriverDelay && st.deliveryShelf.some((b) => b.orderId === d.orderId)) {
        this.op('counter', { type: 'driver.give', driverId: d.id, orderId: d.orderId });
        break;
      }
    }
  }
}
