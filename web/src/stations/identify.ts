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

const PATTIES = new Set(['patty_beef', 'patty_big', 'patty_chicken', 'patty_shrimp']);

function count(list: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const x of list) m.set(x, (m.get(x) ?? 0) + 1);
  return m;
}

/**
 * 버거 판별. 아래 번으로 시작해 위 번으로 끝나야 하고, 그 사이 재료는 순서와 무관하게 개수로 비교합니다.
 * - 레시피와 같으면 그 버거
 * - 패티는 같고 토핑 하나만 빠지거나 더해졌으면 변형 버거('burger:cheese|-pickle', '|+cheese')
 * - 그 밖에는 불량. 가장 비슷한 레시피(차이 최소, 동률이면 메뉴 순서)를 고릅니다.
 */
export function identifyBurger(stack: string[], selling: BurgerDef[]): Identified {
  const bunsOk = stack[0] === 'bun_bottom' && stack[stack.length - 1] === 'bun_top';
  const fill = count(stack.slice(1, -1));
  let best = selling[0];
  let bestD = Infinity;
  let bestMod: string | undefined;
  for (const b of selling) {
    const want = count(b.recipe.slice(1, -1));
    let d = 0;
    let pattyOff = 0;
    const diffs: string[] = [];
    for (const k of new Set([...want.keys(), ...fill.keys()])) {
      const delta = (fill.get(k) ?? 0) - (want.get(k) ?? 0);
      if (delta === 0) continue;
      d += Math.abs(delta);
      if (PATTIES.has(k)) pattyOff += Math.abs(delta);
      else diffs.push(delta > 0 ? `+${k}` : `-${k}`);
    }
    const score = d + pattyOff * 10;
    if (score < bestD) {
      bestD = score;
      best = b;
      bestMod = pattyOff === 0 && d === 1 ? diffs[0] : undefined;
    }
  }
  if (bunsOk && bestD === 0) return { kind: best.id, exact: true };
  if (bunsOk && bestMod) return { kind: `${best.id}|${bestMod}`, exact: true };
  return { kind: best.id, exact: false, distance: bestD + (bunsOk ? 0 : 1) };
}
