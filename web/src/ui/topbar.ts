import { BALANCE } from '../data';
import type { Role, SharedState } from '../shared/types';
import { setHtml } from './dom';
import { gameClock, ROLE_NAME } from './format';

const PHASE_NAME: Record<SharedState['phase'], string> = {
  lobby: '로비', prep: '오픈 준비', open: '영업 중', closing: '마감 중', settlement: '정산', shop: '상점', gameover: '게임 오버', clear: '캠페인 완료',
};

export function renderTopbar(root: HTMLElement, s: SharedState, view: Role, stubs: Record<Role, boolean>): void {
  const st = s.dayStats;
  const net = st.revenue + st.tips + st.freshBonus - st.ingredientCost;
  const extra = s.phase === 'prep' ? ` ${Math.ceil(s.prepEndsAt - s.time)}초` : '';
  const roles = (['board', 'fry', 'counter'] as Role[])
    .map((r) => {
      const who = stubs[r] ? '스텁' : '나';
      return `<span class="mate ${r === view ? 'cur' : ''} ${stubs[r] ? 'bot' : 'me'}"><b>${ROLE_NAME[r]}</b><small>${who === '나' ? 'YOU' : '자동'}</small></span>`;
    })
    .join('');
  const p = BALANCE.phase;
  const dayFrac = Math.min(1, s.clock / p.openSeconds);
  const stars = Array.from({ length: 5 }, (_, i) => {
    const f = Math.max(0, Math.min(1, s.rating - i));
    return `<span class="star"><i style="width:${f * 100}%"></i></span>`;
  }).join('');
  const queue = Array.from({ length: BALANCE.line.max }, (_, i) => `<span class="guest ${i < s.line.length ? 'on' : ''}"></span>`).join('');
  setHtml(
    root,
    `<div class="hud-day"><span>DAY</span><b>${s.day}</b></div>
     <div class="hud-clock"><div class="dial" style="--a:${dayFrac * 360}deg"></div><div><b>${gameClock(s.clock)}</b><small>${PHASE_NAME[s.phase]}${extra}</small></div></div>
     <div class="hud-coin"><span class="coin">₩</span><div><b>${Math.round(s.money).toLocaleString('ko-KR')}</b><small class="${net >= 0 ? 'up' : 'down'}">오늘 ${net >= 0 ? '+' : ''}${Math.round(net).toLocaleString('ko-KR')}</small></div></div>
     <div class="hud-rating"><div class="stars">${stars}</div><small>${s.rating.toFixed(2)}</small></div>
     <div class="hud-queue"><div class="guests">${queue}</div><small>줄 ${s.line.length}/${BALANCE.line.max}</small></div>
     <div class="mates">${roles}</div>`,
  );
}
