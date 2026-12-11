import { MENU, SHOP, dayDef } from '../data';
import type { DayStats, Settlement } from './types';

export function emptyStats(ratingStart: number): DayStats {
  return {
    ordersDone: 0, ordersFailed: 0, customersLeft: 0, sosTotal: 0,
    zones: { green: 0, yellow: 0, red: 0 }, itemErrors: 0, wasted: 0,
    revenue: 0, tips: 0, freshBonus: 0, ingredientCost: 0, ratingStart, lostFailed: 0, lostLeft: 0, perfects: 0, teamwork: 0,
  };
}

/**
 * 하루 고정비. 혼자는 ×soloMult, 그리고 날마다 오르는 폭도 ×soloGrowth만 반영합니다
 * (혼자 처리할 수 있는 주문 수는 날이 지나도 거의 그대로라서).
 */
export function fixedCost(day: number, solo: boolean, soloMult: number, soloGrowth = 1): number {
  const f = dayDef(day).fixedCost;
  if (!solo) return f;
  const base = dayDef(1).fixedCost;
  return Math.round((base + (f - base) * soloGrowth) * soloMult);
}

/** 7.1절: 순이익 = 매출 + 팁 + 신선 보너스 − 재료비 − 고정비 */
export function settle(day: number, money: number, rating: number, stats: DayStats, fixed: number): Settlement {
  const net = stats.revenue + stats.tips + stats.freshBonus - stats.ingredientCost - fixed;
  return {
    day,
    revenue: stats.revenue,
    tips: stats.tips,
    freshBonus: stats.freshBonus,
    ingredientCost: stats.ingredientCost,
    fixedCost: fixed,
    net,
    moneyBefore: money,
    moneyAfter: money + net,
    ratingBefore: stats.ratingStart,
    ratingAfter: rating,
    stats,
  };
}

export interface ShopItem { id: string; kind: 'upgrade' | 'menu'; name: string; price: number; max: number }

/** 7.3절 상점: 장비 7종 + "상점" 메뉴 */
export function shopItems(): ShopItem[] {
  const ups: ShopItem[] = SHOP.upgrades.map((u) => ({ id: u.id, kind: 'upgrade', name: u.name, price: u.price, max: u.max }));
  const menus: ShopItem[] = [...MENU.burgers, ...MENU.sides, ...MENU.desserts]
    .filter((m) => m.unlock === 'shop' && m.shopPrice)
    .map((m) => ({ id: m.id, kind: 'menu', name: m.name, price: m.shopPrice!, max: 1 }));
  return [...ups, ...menus];
}

export function shopItem(id: string): ShopItem | undefined {
  return shopItems().find((x) => x.id === id);
}
