import { BALANCE } from '../data';
import { computeCoverage, computeShortage } from '../shared/coverage';
import { sosZone } from '../shared/judge';
import { kindName, kindRole } from '../shared/orders';
import type { Role, SharedState } from '../shared/types';
import { esc, setHtml } from './dom';
import { CHANNEL_NAME } from './format';

export function renderKds(root: HTMLElement, s: SharedState, role: Role, log: string[]): void {
  const orders = Object.values(s.orders)
    .filter((o) => o.state === 'open')
    .sort((a, b) => a.createdAt - b.createdAt);
  const cov = computeCoverage(orders, s.pass, []);
  let short = '';
  if (role !== 'counter') {
    const sh = computeShortage(orders, s.pass, [], role);
    const entries = Object.entries(sh);
    short = `<div class="shortage"><div class="lbl">지금 더 만들 것</div>${
      entries.length === 0 ? '<span class="ok">충분해요</span>' : entries.map(([k, n]) => `<span class="need">${esc(kindName(k))}<b>×${n}</b></span>`).join('')
    }</div>`;
  }
  const limit = BALANCE.sos.limit;
  const tickets = orders
    .map((o) => {
      const el = s.time - o.createdAt;
      const zone = sosZone(el);
      const pct = Math.min(100, (el / limit) * 100);
      const c = cov[o.id] ?? [];
      const lines = o.lines
        .map((l, i) => {
          const mine = kindRole(l.kind) === role;
          const done = c[i] >= l.qty;
          return `<li class="${mine ? 'mine' : ''} ${done ? 'done' : ''}"><span>${esc(kindName(l.kind))} <b class="q">×${l.qty}</b></span><span class="chk">${done ? '✓' : c[i] > 0 ? `${c[i]}/${l.qty}` : ''}</span></li>`;
        })
        .join('');
      return `<div class="ticket z-${zone}"><div class="tk-head"><b>${o.id}</b><span class="ch">${CHANNEL_NAME[o.channel]}</span><span class="sos">${Math.max(0, Math.ceil(limit - el))}</span></div>
        <div class="sosbar"><i style="width:${100 - pct}%"></i></div><ul>${lines}</ul></div>`;
    })
    .join('');
  setHtml(
    root,
    `<div class="screen"><div class="kds-head"><span>KITCHEN</span><b>${orders.length}</b><span class="pass">전달대 ${s.pass.length}</span></div>${short}
     <div class="tickets">${tickets || '<div class="empty">아직 주문이 없어요</div>'}</div>
     <div class="log">${log.slice(-2).map((l) => `<div>${l}</div>`).join('')}</div></div><div class="stand"></div>`,
  );
}
