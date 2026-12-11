/** innerHTML을 바뀌었을 때만 교체합니다(애니메이션·포커스 보존). */
export function setHtml(el: HTMLElement, html: string): void {
  if ((el as HTMLElement & { _html?: string })._html === html) return;
  (el as HTMLElement & { _html?: string })._html = html;
  el.innerHTML = html;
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
