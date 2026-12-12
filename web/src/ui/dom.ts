type HtmlEl = HTMLElement & { _html?: string };
let tpl: HTMLTemplateElement | null = null;

/**
 * innerHTML을 바뀌었을 때만 갱신합니다. 처음 한 번은 통째로 넣고, 그 뒤로는 같은 자리·같은 태그의 요소를
 * 그대로 두고 속성과 글자만 고칩니다(morph). 매 프레임 바뀌는 화면에서도 요소가 살아 있어서
 * CSS 애니메이션이 처음부터 다시 시작하지 않고(멈춰 보이던 문제), 포커스·누르기도 유지됩니다.
 */
export function setHtml(el: HTMLElement, html: string): void {
  const e = el as HtmlEl;
  if (e._html === html) return;
  const first = e._html === undefined;
  e._html = html;
  if (first || !el.firstChild) { el.innerHTML = html; return; }
  tpl ??= document.createElement('template');
  tpl.innerHTML = html;
  morphChildren(el, tpl.content);
}

function morphChildren(a: Node, b: Node): void {
  let an = a.firstChild;
  let bn = b.firstChild;
  while (bn) {
    const next = bn.nextSibling;
    if (!an) a.appendChild(bn);
    else if (sameNode(an, bn)) { morphNode(an, bn); an = an.nextSibling; }
    else { const r = an.nextSibling; a.replaceChild(bn, an); an = r; }
    bn = next;
  }
  while (an) { const r = an.nextSibling; a.removeChild(an); an = r; }
}

/** 같은 자리·같은 태그라도 항목 키(data-k, data-src, data-act)가 다르면 다른 물건이라 새로 만듭니다(등장 효과 보존). */
const KEYS = ['data-k', 'data-src', 'data-act'];
function sameNode(a: Node, b: Node): boolean {
  if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) return false;
  if (a.nodeType !== 1) return true;
  for (const k of KEYS) if ((a as Element).getAttribute(k) !== (b as Element).getAttribute(k)) return false;
  return true;
}

function morphNode(a: Node, b: Node): void {
  if (a.nodeType !== 1) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
  const ae = a as Element;
  const be = b as Element;
  for (const at of [...ae.attributes]) if (!be.hasAttribute(at.name)) ae.removeAttribute(at.name);
  for (const at of be.attributes) if (ae.getAttribute(at.name) !== at.value) ae.setAttribute(at.name, at.value);
  // 안쪽을 따로 setHtml하는 요소였다면 캐시를 지워 다음 그리기에서 다시 채우게 합니다.
  if ((ae as HtmlEl)._html !== undefined) delete (ae as HtmlEl)._html;
  morphChildren(ae, be);
}

export function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

export function won(n: number): string {
  return `${Math.round(n).toLocaleString('ko-KR')}원`;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, parent?: HTMLElement): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (parent) parent.appendChild(e);
  return e;
}

/** data-act="..." 요소를 누르면 콜백. 매 프레임 다시 그려도 클릭이 사라지지 않도록 pointerdown을 씁니다. */
export function delegate(root: HTMLElement, fn: (act: string, target: HTMLElement) => void): void {
  root.addEventListener('pointerdown', (ev) => {
    const t = (ev.target as HTMLElement).closest<HTMLElement>('[data-act]');
    if (!t || !root.contains(t)) return;
    ev.preventDefault();
    fn(t.dataset.act!, t);
  });
}

/**
 * 매 프레임 다시 그리는 화면에서도 보이는 '통통' 위치(px, 위가 음수).
 * CSS 애니메이션은 innerHTML이 바뀔 때마다 처음부터 다시 시작해 멈춘 것처럼 보이므로 시간으로 직접 계산합니다.
 */
export function hopY(t0: number, dur = 700, amp = 6, hops = 2): number {
  const k = (performance.now() - t0) / dur;
  if (k < 0 || k >= 1) return 0;
  return -amp * Math.abs(Math.sin(k * hops * Math.PI)) * (1 - k * 0.5);
}

/** 위에서 떨어져 들어오는 위치(px): 처음 -from에서 0으로 */
export function dropY(t0: number, dur = 350, from = 26): number {
  const k = (performance.now() - t0) / dur;
  if (k < 0 || k >= 1) return 0;
  return -from * (1 - k) * (1 - k);
}

/** 재료 채우는 중: 상자가 기울며 쏟아지고, 탭에 진행 막대가 차요(시간으로 계산해 매 프레임 다시 그려도 끊기지 않아요). */
export function restockHtml(progress: number): string {
  const p = Math.max(0, Math.min(1, progress));
  return `<i class="restock-box" style="--p:${p.toFixed(3)}"></i><div class="tab on restock-bar" style="--p:${p.toFixed(3)}">채우는 중</div>`;
}

/** 보관 시간이 지난 패티가 트레이에서 미끄러져 떨어지며 사라지는 모습(시간으로 직접 계산). 끝나면 ''. */
export function tossHtml(art: string, t0: number, dur = 1100): string {
  const k = (performance.now() - t0) / dur;
  if (k < 0 || k >= 1) return '';
  const x = 18 * k;
  const y = -6 * Math.sin(Math.min(1, k * 3) * Math.PI) + 40 * k * k;
  return `<i class="toss" style="translate:${x.toFixed(1)}px ${y.toFixed(1)}px;rotate:${(140 * k).toFixed(0)}deg;opacity:${(1 - k * k).toFixed(2)}">${art}<b>폐기</b></i>`;
}

/** 휴지통 속: 오늘 버린 개수만큼 뚜껑이 들리고 쓰레기가 비어져 나와요 (12개면 가득). */
export function trashHtml(wasted: number, cls = '', attrs = ''): string {
  const f = Math.min(1, wasted / 12);
  const bits = Math.min(6, Math.ceil(wasted / 2));
  const heap = Array.from({ length: bits }, (_, k) => `<i style="--k:${k}"></i>`).join('');
  return `<div class="trash ${cls} ${wasted ? 'has-waste' : ''}" style="--tw:${f.toFixed(2)}" ${attrs}><div class="trash-heap">${heap}</div><div class="lid"></div><div class="can">${wasted ? `<span class="trash-tag">버림 ${wasted}</span>` : ''}</div></div>`;
}
