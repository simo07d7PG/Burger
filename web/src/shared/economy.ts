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

/**
 * 상점 품목이 하루 순이익을 얼마나 늘리는지(원). 신입 AI 3명, 3일 차, 600회 평균(92~94라운드 측정, README 표).
 * 상점 '추천'이 본전 뽑는 날짜를 계산할 때 씁니다. 여러 단계 장비는 단계마다 값을 둡니다.
 */
export const SHOP_GAIN: Record<string, number | number[]> = {
  // 2단계는 3일 차 +0.3만, 5일 차 +0.4만(98라운드 600회): 캠페인 안에서는 본전을 못 뽑아요.
  phuSlot: [72000, 3500],
  'burger:bulgogi': 41000,
  'burger:bacondeluxe': 32000,
  fryerBasket: 19000, // 117라운드 600회: AI 2·3일 차 +1.6만·+2.2만, 사람 프라이(2초) +1.2만·+1.7만
  'burger:ice': 22000,
  'burger:haejang': 22000,
  packStation: 13000, // 117라운드: AI +1.3만, 사람 카운터 +1.2만·+1.5만
  dispenser: 11000,
  toaster4: 9000,
  'side:onionring': 9000,
  'burger:doublecheese': 9000,
  'side:cheesestick': 6000,
  'dessert:sundae': 5000,
  'dessert:shake': 5000,
  kiosk: 4000,
  broilerLane: 0,
};

export interface ShopRec { id: string; days: number }

/**
 * 상점 추천 하나: 지금 살 수 있고 아직 없는 품목 중 가장 빨리 본전을 뽑는 것.
 * 캠페인 남은 날 안에 본전을 못 뽑으면 추천하지 않습니다(무한 영업은 제한 없음).
 */
/**
 * 혼자 하기(2초에 한 번 손 쓰는 사람, 118라운드 600회, 2·3일 차) 하루 수익 효과.
 * 혼자 하기는 토스터 자동 넣기·패티 자동 옮기기가 원래 있고 손이 하나라 바스켓·포장 자리를 늘려도 ≈0이에요.
 */
export const SHOP_GAIN_SOLO: Record<string, number | number[]> = {
  phuSlot: [12500, 0],
  'burger:bulgogi': 9300,
  'burger:bacondeluxe': 6600,
  dispenser: 5000,
  'burger:ice': 3900,
  'burger:haejang': 3800,
  broilerLane: 1500,
  'side:onionring': 500,
};

/**
 * 내 자리를 2초에 한 번 손 쓰는 사람이 맡을 때(나머지는 AI) 하루 수익 효과(121라운드 600회, 3일 차, 보관함 확장 기준).
 * 손이 느린 자리를 덜어 주는 장비와 객단가 높은 메뉴가 AI 팀 평균보다 훨씬 커요. 없는 품목은 SHOP_GAIN을 씁니다.
 */
export const SHOP_GAIN_SEAT: Record<'board' | 'fry' | 'counter', Record<string, number>> = {
  board: { toaster4: 22900, 'burger:bulgogi': 26400, 'burger:bacondeluxe': 16300, 'burger:ice': 12600, fryerBasket: 10200, packStation: 7800, dispenser: 3800, kiosk: 3900, broilerLane: 1200, 'side:onionring': 3400 },
  fry: { fryerBasket: 16700, packStation: 14300, dispenser: 9000, toaster4: 5600, kiosk: 3200, 'burger:bulgogi': 30600, 'burger:bacondeluxe': 22700, 'burger:ice': 16400 },
  counter: { fryerBasket: 21000, dispenser: 16900, packStation: 14500, toaster4: 11700, kiosk: 4000, 'burger:bulgogi': 40100, 'burger:bacondeluxe': 29700, 'burger:ice': 19800 },
};

/** 이 화면(혼자 하기 / 내 자리)에 맞는 하루 수익 효과 표 */
export function shopGains(solo: boolean, seat: 'board' | 'fry' | 'counter'): Record<string, number | number[]> {
  return solo ? SHOP_GAIN_SOLO : { ...SHOP_GAIN, ...SHOP_GAIN_SEAT[seat] };
}

export function recommendShop(
  s: { money: number; day: number; endless?: boolean; owned: { menus: string[]; upgrades: Record<string, number> } },
  campaignDays: number,
  items: ShopItem[] = shopItems(),
  gains: Record<string, number | number[]> = SHOP_GAIN,
): ShopRec | null {
  const left = s.endless ? Infinity : campaignDays - s.day;
  let best: ShopRec | null = null;
  for (const it of items) {
    const lvl = it.kind === 'menu' ? (s.owned.menus.includes(it.id) ? 1 : 0) : (s.owned.upgrades[it.id] ?? 0);
    if (lvl >= it.max) continue;
    const g = gains[it.id] ?? 0;
    const gain = Array.isArray(g) ? (g[lvl] ?? 0) : lvl === 0 ? g : 0;
    if (gain <= 0 || it.price > s.money) continue;
    const days = it.price / gain;
    if (days > left) continue;
    if (!best || days < best.days) best = { id: it.id, days };
  }
  return best;
}
