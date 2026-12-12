/** 재료와 버거 그림. 이모지 대신 CSS로 그린 스프라이트를 씁니다(styles/art.css). */

/** 버거에 쌓인 한 층 */
export function layer(ing: string, extra = '', dx = 0): string {
  const style = dx ? ` style="--dx:${dx}px"` : '';
  return `<div class="ly ly-${ing} ${extra}"${style}><i></i></div>`;
}

/** 둥근 재료 아이콘 */
export function chip(ing: string, size: 's' | 'm' | 'l' = 'm'): string {
  return `<span class="chip chip-${size} c-${ing}"><i></i></span>`;
}

/** 버거 전체(아래→위 순서의 재료 목록) */
export function burger(recipe: string[], cls = ''): string {
  return `<div class="burger-art ${cls}">${recipe.map((r) => layer(r)).join('')}</div>`;
}
