import { BALANCE } from '../data';
import { entryName } from '../shared/orders';
import type { Role, SharedState } from '../shared/types';
import { esc, setHtml } from './dom';
import { CHANNEL_NAME, ROLE_NAME, ingName } from './format';
import { kindName } from '../shared/orders';

/** 아직 만들지 않은 포지션(M2 프라이, M3 카운터)의 임시 화면: 공유 상태만 보여 줍니다. */
export function renderOther(root: HTMLElement, s: SharedState, role: Role, stubOn: boolean): void {
  const phu = s.phu.map((p) => `<li>${p.type ? `${ingName(p.type)} × ${p.patties.length}` : '빈 칸'}</li>`).join('');
  const pass: Record<string, number> = {};
  for (const it of s.pass) pass[it.kind] = (pass[it.kind] ?? 0) + 1;
  const passHtml = Object.entries(pass).map(([k, n]) => `<li>${esc(kindName(k))} × ${n}</li>`).join('') || '<li>비어 있음</li>';
  const line = s.line
    .map((c) => `<li>[${CHANNEL_NAME[c.channel]}] ${esc(c.request.map(entryName).join(', '))} <span class="small">(${Math.floor(BALANCE.line.patience - (s.time - c.arrivedAt))}초)</span></li>`)
    .join('') || '<li>없음</li>';
  const shelf = s.deliveryShelf.map((b) => `#${b.orderId}`).join(', ') || '없음';
  const drivers = s.drivers.filter((d) => s.time >= d.arrivedAt).map((d) => `#${d.orderId}`).join(', ') || '없음';
  setHtml(
    root,
    `<div class="other">
      <h2>${ROLE_NAME[role]} 작업대 — ${role === 'fry' ? 'M2' : 'M3'}에서 구현 예정</h2>
      <p>${stubOn ? '지금은 자동 처리 스텁이 이 포지션을 맡고 있습니다.' : '⚠ 스텁이 꺼져 있어 이 포지션의 일이 진행되지 않습니다. 디버그 창(`)에서 켜세요.'}</p>
      <div class="cols">
        <div><h3>PHU</h3><ul>${phu}</ul></div>
        <div><h3>전달대</h3><ul>${passHtml}</ul></div>
        <div><h3>손님 줄</h3><ul>${line}</ul></div>
        <div><h3>배달</h3><p>선반: ${shelf}<br>기사: ${drivers}</p></div>
      </div>
    </div>`,
  );
}
