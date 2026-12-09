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
