import { MENU, SHOP, dayDef } from '../data';
import type { DayStats, Settlement } from './types';

export function emptyStats(ratingStart: number): DayStats {
  return {
    ordersDone: 0, ordersFailed: 0, customersLeft: 0, sosTotal: 0,
    zones: { green: 0, yellow: 0, red: 0 }, itemErrors: 0, wasted: 0,
    revenue: 0, tips: 0, freshBonus: 0, ingredientCost: 0, ratingStart, lostFailed: 0, lostLeft: 0,
  };
}

export function fixedCost(day: number, solo: boolean, soloMult: number): number {
  return Math.round(dayDef(day).fixedCost * (solo ? soloMult : 1));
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
