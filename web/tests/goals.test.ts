import { describe, expect, it } from 'vitest';
import { dailyGoal, goalFinal } from '../src/shared/goals';
import { emptyStats } from '../src/shared/economy';

describe('오늘의 목표', () => {
  it('1일 차는 없고, 2일 차부터 날마다 돌아가며 진행·달성을 센다', () => {
    const st = emptyStats(3);
    expect(dailyGoal(1, st, 'ai')).toBeNull();
    const g = dailyGoal(2, st, 'ai')!;
    expect(g.id).toBe('perfect');
    st.perfects = 3;
    expect(goalFinal(dailyGoal(2, st, 'ai')!)).toBe(true);
    const nf = dailyGoal(4, st, 'ai')!;
    expect(nf.id).toBe('nofail');
    expect(goalFinal(nf)).toBe(true);
    st.ordersFailed = 1;
    expect(goalFinal(dailyGoal(4, st, 'ai')!)).toBe(false);
    // 버림 N개 이하: 넘는 순간 실패, 넘지 않고 마감하면 달성
    const w = dailyGoal(5, st, 'ai')!;
    expect(w.id).toBe('waste');
    st.wasted = w.need;
    expect(goalFinal(dailyGoal(5, st, 'ai')!)).toBe(true);
    st.wasted = w.need + 1;
    expect(goalFinal(dailyGoal(5, st, 'ai')!)).toBe(false);
    expect(dailyGoal(6, st, 'ai')!.id).toBe('team');
    // 혼자 하기에는 무전 부탁 목표가 없어요
    for (let d = 2; d < 12; d++) expect(dailyGoal(d, st, 'solo')!.id).not.toBe('team');
    // 혼자 하기는 손님이 적어 수치를 낮춰요
    expect(dailyGoal(3, st, 'solo')!.need).toBeLessThan(dailyGoal(3, st, 'ai')!.need);
  });
});
