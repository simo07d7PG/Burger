import type { Item, ItemKind, Order, SharedState } from './types';
import { kindRole } from './orders';

export interface Bag { orderId: number; items: Item[] }

/** 주문 id → 줄별 채워진 수량 */
export type Coverage = Record<number, number[]>;

/**
 * KDS 충족 표시. 주문을 오래된 순으로 돌면서 그 주문의 용기에 담긴 것 → 전달대 재고 순으로 가상 배정합니다.
 */
export function computeCoverage(orders: Order[], pass: Item[], bags: Bag[]): Coverage {
  const passLeft = new Map<ItemKind, number>();
  for (const it of pass) passLeft.set(it.kind, (passLeft.get(it.kind) ?? 0) + 1);
  const sorted = orders.filter((o) => o.state === 'open').sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
  const out: Coverage = {};
  for (const o of sorted) {
    const bagLeft = new Map<ItemKind, number>();
    for (const b of bags) if (b.orderId === o.id) for (const it of b.items) bagLeft.set(it.kind, (bagLeft.get(it.kind) ?? 0) + 1);
    out[o.id] = o.lines.map((l) => {
      let got = 0;
      const fromBag = Math.min(l.qty, bagLeft.get(l.kind) ?? 0);
      got += fromBag;
      bagLeft.set(l.kind, (bagLeft.get(l.kind) ?? 0) - fromBag);
      const fromPass = Math.min(l.qty - got, passLeft.get(l.kind) ?? 0);
      got += fromPass;
      passLeft.set(l.kind, (passLeft.get(l.kind) ?? 0) - fromPass);
      return got;
    });
  }
  return out;
}

/** 종류별 부족 수량 = 진행 중 주문의 필요량 − 담긴 것 − 전달대 재고 (지정 포지션 품목만) */
export function computeShortage(orders: Order[], pass: Item[], bags: Bag[], role?: 'board' | 'fry' | 'counter'): Record<ItemKind, number> {
  const need: Record<ItemKind, number> = {};
  for (const o of orders) {
    if (o.state !== 'open') continue;
    for (const l of o.lines) {
      if (role && kindRole(l.kind) !== role) continue;
      need[l.kind] = (need[l.kind] ?? 0) + l.qty;
    }
  }
  const openIds = new Set(orders.filter((o) => o.state === 'open').map((o) => o.id));
  for (const b of bags) if (openIds.has(b.orderId)) for (const it of b.items) if (it.kind in need) need[it.kind]--;
  for (const it of pass) if (it.kind in need) need[it.kind]--;
  const out: Record<ItemKind, number> = {};
  for (const [k, v] of Object.entries(need)) if (v > 0) out[k] = v;
  return out;
}

/** 공유 상태의 카운터 용기(담긴 품목 종류) */
export function sharedBags(s: Pick<SharedState, 'bags'>): Bag[] {
  return Object.entries(s.bags ?? {}).map(([id, kinds]) => ({ orderId: Number(id), items: kinds.map((kind) => ({ id: -1, kind, fresh: false, defect: false })) }));
}
