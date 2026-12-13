import { BALANCE } from '../data';
import { computeCoverage, computeShortage, type Bag } from '../shared/coverage';
import { sosZone } from '../shared/judge';
import { baseInterval, kindMod, kindName, kindRole, modName } from '../shared/orders';
import type { Role, SharedState } from '../shared/types';
import { esc, setHtml } from './dom';
import { CHANNEL_NAME } from './format';

/** 부족 칩 최대 개수(두 줄 안쪽) */
const SHORT_MAX = 5;

const RUSH = Math.min(...BALANCE.arrival.map((a) => a.interval));


/** 특별 손님 표시 */
const KIND_TAG: Record<string, string> = { rush: '급함', critic: '평론가', group: '단체', kid: '어린이', regular: '단골', influencer: '인플루언서' };

export function renderKds(root: HTMLElement, s: SharedState, role: Role, log: string[], bags: Bag[] = []): void {
  const orders = Object.values(s.orders)
    .filter((o) => o.state === 'open')
    .sort((a, b) => a.createdAt - b.createdAt);
  const cov = computeCoverage(orders, s.pass, bags);
  let short = '';
  if (role !== 'counter') {
    const sh = computeShortage(orders, s.pass, bags, role);
    // 바쁜 날엔 칩이 화면을 덮지 않게 많은 것부터 몇 개만 보여 줍니다.
    const entries = Object.entries(sh).sort((a, b) => b[1] - a[1]);
    const more = entries.length - SHORT_MAX;
    short = `<div class="shortage"><div class="lbl">지금 더 만들 것</div>${
      entries.length === 0 ? '<span class="ok">충분해요</span>' : entries.slice(0, SHORT_MAX).map(([k, n]) => `<span class="need">${esc(kindName(k))}<b>×${n}</b></span>`).join('') + (more > 0 ? `<span class="more">외 ${more}가지</span>` : '')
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
      // 새 주문표: 위에서 미끄러져 들어오며 잠깐 밝게(게임 시각 0.5초)
      const fresh = el < 0.5 ? ` style="translate:0 ${(-18 * (1 - el / 0.5) ** 2).toFixed(1)}px; filter:brightness(${(1 + 0.6 * (1 - el / 0.5)).toFixed(2)})"` : '';
      return `<div class="ticket z-${zone}" data-k="${o.id}"${fresh}><div class="tk-head"><b>${o.id}</b><span class="ch">${CHANNEL_NAME[o.channel]}</span>${o.kind ? `<span class="kind k-${o.kind}">${KIND_TAG[o.kind]}</span>` : ''}<span class="sos">${Math.max(0, Math.ceil(limit - el))}</span></div>
        <div class="sosbar"><i style="width:${100 - pct}%"></i></div><ul>${lines}</ul></div>`;
    })
    .join('');
  setHtml(
    root,
    `<div class="screen"><div class="kds-head"><span>KITCHEN</span><b>${visible.length}</b>${s.phase === 'open' && baseInterval(s.clock) <= RUSH ? '<span class="rush">러시!</span>' : ''}<span class="pass">전달대 ${s.pass.length}</span></div>${short}
     <div class="tickets">${tickets || '<div class="empty">아직 주문이 없어요</div>'}</div>
     <div class="log">${log.slice(-2).map((l) => `<div>${l}</div>`).join('')}</div></div><div class="stand"></div>`,
  );
  markHidden(root);
}

/** 화면 아래로 잘린 티켓 수를 아래쪽 띠에 표시합니다(바쁜 주말에 티켓이 넘칠 때). */
function markHidden(root: HTMLElement): void {
  const box = root.querySelector<HTMLElement>('.tickets');
  if (!box) return;
  let tag = root.querySelector<HTMLElement>('.tk-more');
  const all = box.querySelectorAll<HTMLElement>('.ticket');
  let n = 0;
  if (all.length > 6) {
    const bottom = box.getBoundingClientRect().bottom;
    all.forEach((t) => {
      if (t.getBoundingClientRect().top + 24 > bottom) n++;
    });
  }
  if (n === 0) {
    tag?.remove();
    return;
  }
  if (!tag) {
    tag = document.createElement('div');
    tag.className = 'tk-more';
    box.after(tag);
  }
  const txt = `▼ 아래 주문 ${n}장 더`;
  if (tag.textContent !== txt) tag.textContent = txt;
}
