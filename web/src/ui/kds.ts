import { BALANCE } from '../data';
import { computeCoverage, computeShortage, type Bag } from '../shared/coverage';
import { sosZone } from '../shared/judge';
import { baseInterval, kindMod, kindName, kindRole, modName } from '../shared/orders';
import type { Role, SharedState } from '../shared/types';
import { esc, setHtml } from './dom';
import { CHANNEL_NAME } from './format';

const RUSH = Math.min(...BALANCE.arrival.map((a) => a.interval));


/** 특별 손님 표시 */
const KIND_TAG: Record<string, string> = { rush: '급함', critic: '평론가', group: '단체', kid: '어린이' };

export function renderKds(root: HTMLElement, s: SharedState, role: Role, log: string[], bags: Bag[] = []): void {
  const orders = Object.values(s.orders)
    .filter((o) => o.state === 'open')
    .sort((a, b) => a.createdAt - b.createdAt);
  const cov = computeCoverage(orders, s.pass, bags);
  let short = '';
  if (role !== 'counter') {
    const sh = computeShortage(orders, s.pass, bags, role);
    const entries = Object.entries(sh);
    short = `<div class="shortage"><div class="lbl">지금 더 만들 것</div>${
      entries.length === 0 ? '<span class="ok">충분해요</span>' : entries.map(([k, n]) => `<span class="need">${esc(kindName(k))}<b>×${n}</b></span>`).join('')
    }</div>`;
  }
  const limit = BALANCE.sos.limit;
  // 카운터만 주문 전체를 보고, 보드·프라이는 자기 포지션이 만들 품목만 봅니다.
  const showAll = role === 'counter';
  const visible = showAll ? orders : orders.filter((o) => o.lines.some((l) => kindRole(l.kind) === role));
  const tickets = visible
    .map((o) => {
      const el = s.time - o.createdAt;
      const zone = sosZone(el);
      const pct = Math.min(100, (el / limit) * 100);
      const c = cov[o.id] ?? [];
      const lines = o.lines
        .map((l, i) => {
          if (!showAll && kindRole(l.kind) !== role) return '';
          const mine = kindRole(l.kind) === role;
          const done = c[i] >= l.qty;
          const mod = kindMod(l.kind);
          const nm = mod ? kindName(l.kind.split('|')[0]) : kindName(l.kind);
          return `<li class="${mine ? 'mine' : ''} ${done ? 'done' : ''}"><span>${esc(nm)} <b class="q">×${l.qty}</b>${mod ? `<em class="mod ${mod[0] === '-' ? 'minus' : 'plus'}">${esc(modName(mod))}</em>` : ''}</span><span class="chk">${done ? '✓' : c[i] > 0 ? `${c[i]}/${l.qty}` : ''}</span></li>`;
        })
        .join('');
      return `<div class="ticket z-${zone}"><div class="tk-head"><b>${o.id}</b><span class="ch">${CHANNEL_NAME[o.channel]}</span>${o.kind ? `<span class="kind k-${o.kind}">${KIND_TAG[o.kind]}</span>` : ''}<span class="sos">${Math.max(0, Math.ceil(limit - el))}</span></div>
        <div class="sosbar"><i style="width:${100 - pct}%"></i></div><ul>${lines}</ul></div>`;
    })
    .join('');
  setHtml(
    root,
    `<div class="screen"><div class="kds-head"><span>KITCHEN</span><b>${visible.length}</b>${s.phase === 'open' && baseInterval(s.clock) <= RUSH ? '<span class="rush">러시!</span>' : ''}<span class="pass">전달대 ${s.pass.length}</span></div>${short}
     <div class="tickets">${tickets || '<div class="empty">아직 주문이 없어요</div>'}</div>
     <div class="log">${log.slice(-2).map((l) => `<div>${l}</div>`).join('')}</div></div><div class="stand"></div>`,
  );
}
