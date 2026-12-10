import { it } from 'vitest';
import { BALANCE } from '../src/data';
import { Host } from '../src/shared/host';
import { AiTeam, type Skill } from '../src/bots/ai';
import type { Role } from '../src/shared/types';

/**
 * 무인 밸런스 실행기(M6): AI 세 명으로 하루를 여러 번 돌려 표로 출력합니다.
 * npm run balance  (환경 변수 RUNS, DAY, SKILL 로 조절)
 */
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const RUNS = Number(env.RUNS ?? 5);
const DAY = Number(env.DAY ?? 1);
const SKILL = (env.SKILL ?? 'pro') as Skill;
/** 산 장비(쉼표 구분, 예: UP=phuSlot,fryerBasket,broilerLane) */
const UP = (env.UP ?? '').split(',').filter(Boolean);

function runDay(seed: number) {
  const h = new Host({ seed, mode: 'ai' });
  h.addPlayer('ai', 'AI', 'board');
  const team = new AiTeam(h, SKILL);
  for (const r of ['board', 'fry', 'counter'] as Role[]) team.enabled[r] = true;
  h.state.money = 1e9;
  for (const u of UP) h.state.owned.upgrades[u] = (h.state.owned.upgrades[u] ?? 0) + 1;
  h.startDay(DAY);
  h.apply('ai', { type: 'ready', on: true });
  const dt = BALANCE.tickMs / 1000;
  let guard = 0;
  while (h.state.phase !== 'settlement' && h.state.phase !== 'gameover' && h.state.phase !== 'clear' && guard++ < 20000) {
    h.update(dt);
    team.tick(dt);
  }
  const r = h.state.lastSettlement!;
  const st = r.stats;
  const n = st.ordersDone || 1;
  return {
    seed,
    done: st.ordersDone,
    failed: st.ordersFailed,
    left: st.customersLeft,
    avgSos: Math.round(st.sosTotal / n),
    green: `${Math.round((st.zones.green / n) * 100)}%`,
    errors: st.itemErrors,
    wasted: st.wasted,
    revenue: r.revenue,
    cost: r.ingredientCost,
    net: r.net,
    actB: team.workers.board.actions,
    actF: team.workers.fry.actions,
    actC: team.workers.counter.actions,
    stallB: JSON.stringify(team.workers.board.stalls),
  };
}

it(`balance: day ${DAY}, ${RUNS} runs, ${SKILL}, up ${UP.join('+') || '-'}`, () => {
  const rows = Array.from({ length: RUNS }, (_, i) => runDay(1000 + i));
  console.table(rows);
  const avg = (k: keyof (typeof rows)[number]) => Math.round(rows.reduce((a, r) => a + (r[k] as number), 0) / rows.length);
  console.log(`평균 — 완료 ${avg('done')}, 실패 ${avg('failed')}, 이탈 ${avg('left')}, SOS ${avg('avgSos')}초, 오류 ${avg('errors')}, 폐기 ${avg('wasted')}, 순이익 ${avg('net')}`);
}, 120000);
