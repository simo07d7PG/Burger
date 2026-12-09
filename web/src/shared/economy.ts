import { dayDef } from '../data';
import type { DayStats, Settlement } from './types';

export function emptyStats(ratingStart: number): DayStats {
  return {
    ordersDone: 0, ordersFailed: 0, customersLeft: 0, sosTotal: 0,
    zones: { green: 0, yellow: 0, red: 0 }, itemErrors: 0, wasted: 0,
    revenue: 0, tips: 0, freshBonus: 0, ingredientCost: 0, ratingStart,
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
