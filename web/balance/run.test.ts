import { it } from 'vitest';
import { BALANCE, MENU, eventDef } from '../src/data';
import { sellingMenus } from '../src/shared/orders';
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
/** 산 메뉴(쉼표 구분, 예: MENUS=burger:bulgogi) */
const MENUS = (env.MENUS ?? '').split(',').filter(Boolean);
/** 느린 사람 흉내: HUMAN=board|fry|counter 자리만 HUMAN_SEC 간격(기본 2초). PLAY=solo면 세 자리를 한 사람이 번갈아(간격×3) */
const HUMAN = env.HUMAN as Role | undefined;
const HUMAN_SEC = Number(env.HUMAN_SEC ?? 2);
const MODE = (env.PLAY ?? 'ai') as 'ai' | 'solo';
/** 이벤트 고정: EVENT=tasting 등, EVENT=none이면 이벤트 없음 */
const EVENT = env.EVENT;

function runDay(seed: number) {
  const h = new Host({ seed, mode: MODE });
  h.addPlayer('ai', 'AI', 'board');
  const team = new AiTeam(h, SKILL);
  for (const r of ['board', 'fry', 'counter'] as Role[]) team.enabled[r] = true;
  if (HUMAN) team.workers[HUMAN].intervalOverride = HUMAN_SEC;
  // 솔로: 한 사람이 HUMAN_SEC마다 한 동작. 할 일이 있는 자리를 돌아가며 찾습니다.
  const ROLES = ['counter', 'board', 'fry'] as Role[];
  if (MODE === 'solo') for (const r of ROLES) team.workers[r].intervalOverride = 0.001;
  if (MODE === 'solo') {
    // 솔로 화면이 자동으로 해 주는 일(fryView·boardView의 solo 처리)은 손이 들지 않습니다.
    team.workers.board.soloFree = new Set(['toaster.load', 'toaster.fill']);
    team.workers.fry.soloFree = new Set(['basket.shake', 'pan.move', 'salt', 'basket.add']) // 붓기는 누른 채 한 번(드롭이 손 한 번);
  }
  let hand = 0;
  let turn = 0;
  h.state.money = 1e9;
  h.state.owned.menus.push(...MENUS);
  for (const u of UP) h.state.owned.upgrades[u] = (h.state.owned.upgrades[u] ?? 0) + 1;
  h.startDay(DAY);
  if (EVENT) {
    h.state.event = EVENT === 'none' ? null : EVENT;
    const sell = MENU.burgers.filter((b) => sellingMenus(DAY, h.state.owned.menus).has(b.id));
    h.state.featured = eventDef(h.state.event)?.featuredWeight ? sell[seed % sell.length].id : null;
  }
  const exp: Record<string, number> = {};
  h.on((e) => {
    if (e.type === 'phu.expired') exp[e.pattyType] = (exp[e.pattyType] ?? 0) + e.n;
  });
  h.apply('ai', { type: 'ready', on: true });
  const dt = BALANCE.tickMs / 1000;
  let guard = 0;
  // M7 기준 "할 일 없음이 연속 20초를 넘지 않음": 영업 중 자리별로 동작 사이 간격을 잽니다.
  const IDLE_SEC = 20;
  const idle: Record<Role, { last: number; acts: number; over: number; max: number; flagged: boolean }> = {
    board: { last: 0, acts: 0, over: 0, max: 0, flagged: false },
    fry: { last: 0, acts: 0, over: 0, max: 0, flagged: false },
    counter: { last: 0, acts: 0, over: 0, max: 0, flagged: false },
  };
  let wasOpen = false;
  while (h.state.phase !== 'settlement' && h.state.phase !== 'gameover' && h.state.phase !== 'clear' && guard++ < 20000) {
    h.update(dt);
    if (MODE !== 'solo') team.tick(dt);
    else if ((hand += dt) >= HUMAN_SEC) {
      hand = 0;
      for (let k = 0; k < 3; k++) {
        const w = team.workers[ROLES[(turn + k) % 3]];
        let before = w.actions;
        w.tick(HUMAN_SEC);
        for (let g = 0; g < 6 && w.actions > before && w.lastFree; g++) {
          before = w.actions;
          w.tick(HUMAN_SEC);
        }
        if (w.actions > before && !w.lastFree) {
          turn = (turn + k + 1) % 3;
          break;
        }
      }
    }
    const open = h.state.phase === 'open';
    for (const r of ['board', 'fry', 'counter'] as Role[]) {
      const d = idle[r];
      const a = team.workers[r].actions;
      if (open && !wasOpen) d.last = h.state.time;
      if (a !== d.acts) {
        d.acts = a;
        d.last = h.state.time;
        d.flagged = false;
      } else if (open) {
        const gap = h.state.time - d.last;
        d.max = Math.max(d.max, gap);
        if (gap > IDLE_SEC && !d.flagged) {
          d.over++;
          d.flagged = true;
        }
      }
    }
    wasOpen = open;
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
    burnt: st.burnt ?? 0,
    revenue: r.revenue,
    cost: r.ingredientCost,
    net: r.net,
    actB: team.workers.board.actions,
    actF: team.workers.fry.actions,
    actC: team.workers.counter.actions,
    idleB: idle.board.over,
    idleF: idle.fry.over,
    idleC: idle.counter.over,
    idleMax: Math.round(Math.max(idle.board.max, idle.fry.max, idle.counter.max)),
    stallB: JSON.stringify(team.workers.board.stalls),
    hands: MODE === 'solo' || process.env.HANDS ? (['board', 'fry', 'counter'] as Role[]).map((r) => `${r[0]}:` + Object.entries(team.workers[r].handCounts).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k}${v}`).join(',')).join(' ') : '',
    expired: Object.entries(exp).map(([k, v]) => `${k.replace('patty_', '')}:${v}`).join(' '),
  };
}

it(`balance: day ${DAY}, ${RUNS} runs, ${SKILL}, ${MODE}, human ${HUMAN ?? '-'}@${HUMAN_SEC}s, up ${UP.join('+') || '-'}`, () => {
  const rows = Array.from({ length: RUNS }, (_, i) => runDay(1000 + i));
  console.table(rows);
  const avg = (k: keyof (typeof rows)[number]) => Math.round(rows.reduce((a, r) => a + (r[k] as number), 0) / rows.length);
  console.log(`평균 — 완료 ${avg('done')}, 실패 ${avg('failed')}, 이탈 ${avg('left')}, SOS ${avg('avgSos')}초, 오류 ${avg('errors')}, 폐기 ${avg('wasted')}, 순이익 ${avg('net')}, 20초+ 쉼 보드/프라이/카운터 ${avg('idleB')}/${avg('idleF')}/${avg('idleC')}번 (최장 ${avg('idleMax')}초)`);
}, 120000);
