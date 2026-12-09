import { BALANCE, INGREDIENTS } from '../data';
import type { Channel } from '../shared/types';

export const CHANNEL_ICON: Record<Channel, string> = { dine: '🍽️', take: '🛍️', deliv: '🛵' };
export const CHANNEL_NAME: Record<Channel, string> = { dine: '매장', take: '포장', deliv: '배달' };
export const ROLE_NAME = { board: '보드', fry: '프라이', counter: '카운터' } as const;

export function gameClock(clock: number): string {
  const p = BALANCE.phase;
  const minutes = Math.floor((Math.min(clock, p.openSeconds) / p.gameHourSeconds) * 60);
  const h = p.openHour + Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function ingName(id: string): string {
  return INGREDIENTS[id]?.name ?? id;
}
export function ingEmoji(id: string): string {
  return INGREDIENTS[id]?.emoji ?? '';
}
