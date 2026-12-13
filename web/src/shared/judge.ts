import { BALANCE, type Balance } from '../data';
import type { Item, Order, OrderResult, SosZone } from './types';

export function sosZone(elapsed: number, bal: Balance = BALANCE): SosZone {
  if (elapsed < bal.sos.green) return 'green';
  if (elapsed < bal.sos.yellow) return 'yellow';
  if (elapsed <= bal.sos.limit) return 'red';
  return 'over';
}

/**
 * 3.3절 판정. 용기 내용물(items)과 주문 내용을 비교합니다.
 * 주문의 품목 하나하나에 대해 같은 종류의 정상 품목이 있으면 정확, 없거나 불량이면 오류(환불).
 */
export function judgeOrder(order: Order, items: Item[], now: number, bal: Balance = BALANCE): OrderResult {
  const elapsed = now - order.createdAt;
  const zone = sosZone(elapsed, bal);
  const pool = items.map((it) => ({ ...it, used: false }));
  let revenue = 0;
  let refund = 0;
  let freshBonus = 0;
  const errors: string[] = [];
  let allFresh = true;
  for (const line of order.lines) {
    for (let i = 0; i < line.qty; i++) {
      // 정상 품목을 먼저 찾고, 없으면 같은 종류의 불량 품목을 소모
      let hit = pool.find((p) => !p.used && p.kind === line.kind && !p.defect);
      if (!hit) {
        const bad = pool.find((p) => !p.used && p.kind === line.kind);
        if (bad) bad.used = true;
      }
      if (hit) {
        hit.used = true;
        revenue += line.unitPrice;
        if ((line.kind.startsWith('burger:') || line.kind.startsWith('fries:')) && !hit.fresh) allFresh = false;
        if (hit.fresh) {
          if (line.kind.startsWith('burger:')) freshBonus += bal.economy.freshBurger;
          else if (line.kind.startsWith('fries:')) freshBonus += bal.economy.freshFries;
        }
      } else {
        refund += line.unitPrice;
        errors.push(line.kind);
      }
    }
  }
  const r = bal.rating;
  let ratingDelta = Math.max(r.itemErrorCap, r.itemError * errors.length);
  let tip = 0;
  if (zone === 'green') {
    tip = Math.round(order.price * bal.economy.tipRate);
    ratingDelta += r.green;
  } else if (zone === 'yellow') ratingDelta += r.yellow;
  // 완벽한 쟁반: 작은 보너스(주문가의 perfectRate, 최대 perfectCap)를 팁에 더합니다.
  const perfect = zone === 'green' && errors.length === 0 && allFresh;
  if (perfect) tip += Math.min(bal.economy.perfectCap, Math.round(order.price * bal.economy.perfectRate));
  return { revenue, refund, tip, freshBonus, ratingDelta, errors, zone, perfect };
}

export function clampRating(v: number, bal: Balance = BALANCE): number {
  return Math.min(bal.rating.max, Math.max(bal.rating.min, v));
}
