import type { BurgerDef } from '../data';

export function editDistance(a: string[], b: string[]): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}

export type Identified = { kind: string; exact: true } | { kind: string; exact: false; distance: number };

/**
 * 쌓은 순서가 판매 중인 레시피와 정확히 같으면 그 버거. 아니면 불량이며,
 * 편집 거리가 가장 작은 레시피(동률이면 메뉴 순서)를 고릅니다.
 */
export function identifyBurger(stack: string[], selling: BurgerDef[]): Identified {
  for (const b of selling) {
    if (b.recipe.length === stack.length && b.recipe.every((r, i) => r === stack[i])) return { kind: b.id, exact: true };
  }
  let best = selling[0];
  let bestD = Infinity;
  for (const b of selling) {
    const d = editDistance(stack, b.recipe);
    if (d < bestD) {
      bestD = d;
      best = b;
    }
  }
  return { kind: best.id, exact: false, distance: bestD };
}
