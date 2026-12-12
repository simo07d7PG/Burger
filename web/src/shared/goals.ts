import type { DayStats } from './types';

/** 오늘의 목표(화면 연출만, 돈·평점에는 영향 없음): 날짜마다 하나, 2일 차부터. */
export interface Goal { id: string; text: string; cur: number; need: number; done: boolean; lost: boolean }

const GOALS: { id: string; text: (n: number) => string; need: number; cur: (st: DayStats) => number; zeroWins?: boolean; team?: boolean }[] = [
  { id: 'perfect', text: (n) => `완벽한 쟁반 ${n}개`, need: 3, cur: (st) => st.perfects ?? 0 },
  { id: 'green', text: (n) => `빠른 주문(초록) ${n}건`, need: 15, cur: (st) => st.zones.green },
  { id: 'nofail', text: () => '실패 없이 마감', need: 0, cur: (st) => st.ordersFailed + st.customersLeft, zeroWins: true },
  { id: 'team', text: (n) => `무전 부탁 ${n}번 들어주기`, need: 2, cur: (st) => st.teamwork ?? 0, team: true },
];

export function dailyGoal(day: number, st: DayStats, mode: string): Goal | null {
  if (day < 2) return null;
  const pool = GOALS.filter((g) => !g.team || mode === 'ai');
  const g = pool[(day - 2) % pool.length];
  const cur = g.cur(st);
  if (g.zeroWins) return { id: g.id, text: g.text(0), cur, need: 0, done: false, lost: cur > 0 };
  return { id: g.id, text: g.text(g.need), cur: Math.min(cur, g.need), need: g.need, done: cur >= g.need, lost: false };
}

/** 마감 뒤 판정: '실패 없이'는 끝까지 0이면 달성 */
export function goalFinal(g: Goal): boolean {
  return g.need === 0 ? !g.lost : g.done;
}
