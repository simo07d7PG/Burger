import { KEYMAP } from '../data';
import type { SharedState } from '../shared/types';
import { setHtml } from './dom';

export function renderPingbar(root: HTMLElement, s: SharedState, me: string): void {
  const btns = Object.entries(KEYMAP.ping)
    .sort(([a], [b]) => ((Number(a) || 10) - (Number(b) || 10)))
    .map(([key, kind]) => `<button class="radio" data-act="ping:${kind}"><kbd>${key}</kbd>${KEYMAP.pingLabels[kind]}</button>`)
    .join('');
  const recv = s.pings
    .map((p) => `<span class="ping ${p.from === me ? 'sent' : 'recv'}">${p.from === me ? '보냄 ·' : ''} ${KEYMAP.pingLabels[p.kind] ?? p.kind}</span>`)
    .join('');
  setHtml(root, `<div class="ping-btns">${btns}</div><div class="ping-recv">${recv}</div><div class="hint"><kbd>\`</kbd> 디버그</div>`);
}
