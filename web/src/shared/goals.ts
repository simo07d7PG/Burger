import type { DayStats } from './types';

/** 오늘의 목표(화면 연출만, 돈·평점에는 영향 없음): 날짜마다 하나, 2일 차부터. */
export interface Goal { id: string; text: string; cur: number; need: number; done: boolean; lost: boolean; cap?: boolean }

/** need: 팀(AI·온라인) 기준, solo: 혼자 하기 기준(손님이 절반쯤이라 낮춰요: 2초 사람 3일 차 평균 완료 16건, 초록 약 70%) */
const GOALS: { id: string; text: (n: number) => string; need: number; solo?: number; cur: (st: DayStats) => number; zeroWins?: boolean; cap?: boolean; team?: boolean }[] = [
  { id: 'perfect', text: (n) => `완벽한 쟁반 ${n}개`, need: 3, solo: 2, cur: (st) => st.perfects ?? 0 },
  { id: 'green', text: (n) => `빠른 주문(초록) ${n}건`, need: 15, solo: 9, cur: (st) => st.zones.green },
  { id: 'nofail', text: () => '실패 없이 마감', need: 0, cur: (st) => st.ordersFailed + st.customersLeft, zeroWins: true },
  // 버린 음식(휴지통 쪽지 "버림 N")이 need개 이하면 달성. 시뮬 하루 폐기 중앙값: AI 팀 13, 혼자(2초 사람) 17 → 넉넉히 신경 쓰면 되는 선
  { id: 'waste', text: (n) => `버림 ${n}개 이하로 마감`, need: 12, solo: 15, cur: (st) => st.wasted, cap: true },
  { id: 'team', text: (n) => `무전 부탁 ${n}번 들어주기`, need: 2, cur: (st) => st.teamwork ?? 0, team: true },
];

export function dailyGoal(day: number, st: DayStats, mode: string): Goal | null {
  if (day < 2) return null;
  const pool = GOALS.filter((g) => !g.team || mode === 'ai');
  const g = pool[(day - 2) % pool.length];
  const cur = g.cur(st);
  if (g.zeroWins) return { id: g.id, text: g.text(0), cur, need: 0, done: false, lost: cur > 0 };
  const need = mode === 'solo' ? (g.solo ?? g.need) : g.need;
  if (g.cap) return { id: g.id, text: g.text(need), cur, need, done: false, lost: cur > need, cap: true };
  return { id: g.id, text: g.text(need), cur: Math.min(cur, need), need, done: cur >= need, lost: false };
}

/** 마감 뒤 판정: '실패 없이'·'버림 N개 이하'는 끝까지 넘지 않으면 달성 */
export function goalFinal(g: Goal): boolean {
  return g.need === 0 || g.cap ? !g.lost : g.done;
}
