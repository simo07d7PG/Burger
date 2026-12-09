import { BALANCE } from '../data';
import type { Role, SharedState } from '../shared/types';
import { setHtml, won } from './dom';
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
      return `<span class="mate ${r === view ? 'cur' : ''} ${stubs[r] ? 'bot' : 'me'}">${ROLE_NAME[r]}·${who}</span>`;
    })
    .join('');
  setHtml(
    root,
    `<span class="day">${s.day}일 차</span>
     <span class="clock">🕐 ${gameClock(s.clock)}</span>
     <span class="phase">${PHASE_NAME[s.phase]}${extra}</span>
     <span>💰 ${won(s.money)}</span>
     <span title="매출+팁+보너스−재료비">오늘 ${net >= 0 ? '+' : ''}${won(net)}</span>
     <span>⭐ ${s.rating.toFixed(2)}</span>
     <span>🧍 줄 ${s.line.length}/${BALANCE.line.max}</span>
     <span class="mates">${roles}</span>`,
  );
}
