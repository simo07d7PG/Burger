import { BALANCE, INGREDIENTS, KEYMAP, MENU, eventDef } from '../data';
import type { Role, SharedState } from '../shared/types';
import { esc, setHtml } from './dom';
import { gameClock, ROLE_NAME } from './format';

const PHASE_NAME: Record<SharedState['phase'], string> = {
  lobby: '준비', prep: '준비', open: '영업 중', closing: '마감 중', settlement: '정산', shop: '상점', gameover: '게임 오버', clear: '완료',
};

/** 벽에 걸린 칠판: 날짜, 금고, 오늘 번 돈, 별점 */
import { dailyGoal } from '../shared/goals';

/** 별점이 바뀐 순간: 칠판 별 옆에 "+0.05"/"−0.10"이 떠올랐다 사라져요 */
let lastRating: number | null = null;
let rateFx: { d: number; at: number } | null = null;

function rateDelta(s: SharedState): string {
  const now = performance.now();
  if (lastRating !== null && s.phase === 'open') {
    const d = s.rating - lastRating;
    if (Math.abs(d) >= 0.005 && Math.abs(d) < 0.5) rateFx = { d: (rateFx && now - rateFx.at < 1400 ? rateFx.d : 0) + d, at: now };
  }
  lastRating = s.rating;
  if (!rateFx) return '';
  const k = (now - rateFx.at) / 1400;
  if (k >= 1) return '';
  const up = rateFx.d > 0;
  return `<b class="rate-delta ${up ? 'up' : 'down'}" style="translate:0 ${(-14 * k).toFixed(1)}px;opacity:${(1 - k * k).toFixed(2)}">${up ? '+' : '−'}${Math.abs(rateFx.d).toFixed(2)}</b>`;
}

export function renderChalk(root: HTMLElement, s: SharedState): void {
  const st = s.dayStats;
  const net = st.revenue + st.tips + st.freshBonus - st.ingredientCost;
  const stars = Array.from({ length: 5 }, (_, i) => `<span class="star"><i style="width:${Math.max(0, Math.min(1, s.rating - i)) * 100}%"></i></span>`).join('');
  setHtml(
    root,
    `<div class="chalk-day">${s.day}일 차${eventDef(s.event) ? `<span class="chalk-ev">${esc(eventDef(s.event)!.name)}</span>` : ''}${goalBadge(s)}</div>
     <div class="chalk-row"><span>금고</span><b>${Math.round(s.money).toLocaleString('ko-KR')}원</b></div>
     <div class="chalk-row"><span>오늘</span><b class="${net >= 0 ? 'up' : 'down'}">${net >= 0 ? '+' : ''}${Math.round(net).toLocaleString('ko-KR')}</b></div>
     <div class="chalk-stars">${stars}<small>${s.rating.toFixed(2)}</small>${rateDelta(s)}</div>
     ${s.featured ? `<div class="chalk-feat">★ 오늘의 버거 ${esc(MENU.burgers.find((b) => b.id === s.featured)?.name ?? '')}</div>` : ''}`,
  );
}

/** 벽시계: 게임 시각 11:00~21:00 */
/** 라스트 오더: 마감 몇 초(실시간) 전부터 */
export const LAST_CALL_SEC = 45;

export function renderClock(root: HTMLElement, s: SharedState): void {
  const p = BALANCE.phase;
  const hours = p.openHour + Math.min(s.clock, p.openSeconds) / p.gameHourSeconds;
  const h = ((hours % 12) / 12) * 360;
  const m = ((hours % 1) * 360);
  const extra = s.phase === 'prep' ? ` ${Math.ceil(s.prepEndsAt - s.time)}초` : '';
  // 마감 직전(라스트 오더 뒤)엔 시계가 빨갛게 째깍, 마감 뒤엔 회색
  root.classList.toggle('last-call', s.phase === 'open' && s.clock >= p.openSeconds - LAST_CALL_SEC);
  root.classList.toggle('closed', s.phase === 'closing');
  setHtml(
    root,
    `<div class="face">${Array.from({ length: 12 }, (_, i) => `<i class="tick" style="--r:${i * 30}deg"></i>`).join('')}
      <i class="hh" style="--r:${h}deg"></i><i class="mh" style="--r:${m}deg"></i><i class="pin"></i></div>
     <div class="clock-label"><b>${gameClock(s.clock)}</b> ${PHASE_NAME[s.phase]}${extra}</div>`,
  );
}

/** 조리대 옆 무전기: 빠른 요청 보내기·받기, 동료 상태 */
export function renderRadio(root: HTMLElement, s: SharedState, me: string, stubs: Record<Role, boolean>, solo: Record<Role, number> | null = null, view?: Role, labels?: Record<Role, string>, urgent: Record<Role, string | null> | null = null): void {
  const order = ['patty', 'side', 'burger', 'wait'];
  const btns = order.map((kind) => `<button class="rbtn" data-act="ping:${kind}">${KEYMAP.pingLabels[kind]}</button>`).join('');
  const mates = (['board', 'fry', 'counter'] as Role[])
    .map((r) =>
      solo
        ? `<button class="mate tab-pos ${view === r ? 'me' : ''} ${urgent?.[r] && view !== r ? 'urgent' : ''}" data-act="tab:${r}">${ROLE_NAME[r]}${solo[r] ? `<b class="badge">${solo[r]}</b>` : ''}${urgent?.[r] && view !== r ? `<small class="why">${urgent[r]}</small>` : ''}</button>`
        : `<span class="mate ${(labels ? labels[r] === '나' : !stubs[r]) ? 'me' : ''}">${ROLE_NAME[r]}<small>${esc(labels?.[r] ?? (stubs[r] ? '동료' : '나'))}</small></span>`,
    )
    .join('');
  const last = [...s.pings].reverse().find((p) => p.from !== me);
  const sent = [...s.pings].reverse().find((p) => p.from === me);
  setHtml(
    root,
    `<div class="radio-body"><div class="antenna"></div><div class="speaker"></div>
      <div class="lcd${last ? ' incoming' : ''}">${last ? `${last.from.startsWith('ai:') ? `${ROLE_NAME[last.from.slice(3) as Role] ?? ''}: ` : ''}${last.need?.length ? `${esc(last.need.map((n) => INGREDIENTS[n]?.name ?? n).join('·'))} 급해요` : KEYMAP.pingLabels[last.kind]}` : sent ? `보냄: ${KEYMAP.pingLabels[sent.kind]}` : '조용함'}</div>
      <div class="rbtns">${btns}</div></div>
     <div class="mates">${mates}</div>
     <div class="queue">${Array.from({ length: BALANCE.line.max }, (_, i) => `<i class="${i < s.line.length ? 'on' : ''}"></i>`).join('')}<small>줄 ${s.line.length}</small></div>`,
  );
}

/** 칠판 귀퉁이의 오늘의 목표 진행(마우스를 올리면 전체 문구) */
function goalBadge(s: SharedState): string {
  const g = dailyGoal(s.day, s.dayStats, s.mode);
  if (!g) return '';
  const label = g.cap ? (g.lost ? '✗' : `버림 ${g.cur}/${g.need}`) : g.need === 0 ? (g.lost ? '✗' : '○') : g.done ? '✓' : `${g.cur}/${g.need}`;
  return `<span class="chalk-goal ${g.done ? 'done' : g.lost ? 'lost' : ''}" title="오늘의 목표: ${esc(g.text)}">목표 ${label}</span>`;
}
