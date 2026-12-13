import { BALANCE, DAYS, INGREDIENTS, MENU, dayDef, type Balance, type DayEvent, type Menu } from '../data';
import type { Channel, OrderLine, RequestEntry } from './types';
import type { Rng } from './rng';

/** 그날 판매 중인 메뉴 id (버거·사이드·디저트) */
export function sellingMenus(day: number, ownedMenus: string[], menu: Menu = MENU): Set<string> {
  const unlocked = new Set<string>(ownedMenus);
  for (const d of DAYS) if (d.day <= day) d.autoUnlock.forEach((m) => unlocked.add(m));
  const ok = (unlock: string, id: string) => unlock === 'base' || unlocked.has(id);
  const out = new Set<string>();
  for (const b of menu.burgers) if (ok(b.unlock, b.id)) out.add(b.id);
  for (const s of menu.sides) if (ok(s.unlock, s.id)) out.add(s.id);
  for (const d of menu.desserts) if (ok(d.unlock, d.id)) out.add(d.id);
  return out;
}

export function burgerDef(id: string) {
  const base = id.split('|')[0];
  return MENU.burgers.find((b) => b.id === base);
}

const PATTIES = new Set(['patty_beef', 'patty_big', 'patty_chicken', 'patty_shrimp']);

/** 버거 품목 종류에서 변형 주문 부분('-pickle' 등) */
export function kindMod(kind: string): string | undefined {
  return kind.split('|')[1];
}

export function modName(mod: string): string {
  const ing = (INGREDIENTS as Record<string, { name: string }>)[mod.slice(1)]?.name ?? mod.slice(1);
  return mod[0] === '-' ? `${ing} 빼기` : `${ing} 추가`;
}

/** 변형 주문을 적용한 재료 목록(아래→위). 빼기는 해당 재료 하나를 빼고, 추가는 위 번 바로 아래에 넣습니다. */
export function recipeWithMod(recipe: string[], mod?: string): string[] {
  if (!mod) return recipe;
  const ing = mod.slice(1);
  if (mod[0] === '-') {
    const i = recipe.lastIndexOf(ing);
    return i < 0 ? recipe : [...recipe.slice(0, i), ...recipe.slice(i + 1)];
  }
  return [...recipe.slice(0, -1), ing, recipe[recipe.length - 1]];
}

/** 영업 경과 초에 따른 기본 손님 간격 */
export function baseInterval(clock: number, bal: Balance = BALANCE): number {
  for (const seg of bal.arrival) if (clock < seg.until) return seg.interval;
  return bal.arrival[bal.arrival.length - 1].interval;
}

export interface RateInput { day: number; rating: number; boughtMenus: number; solo: boolean }

export function rateMultiplier(r: RateInput, bal: Balance = BALANCE): number {
  const m = bal.multipliers;
  const dayMult = dayDef(r.day).rateMult;
  const ratingMult = m.ratingBase + m.ratingPer * r.rating;
  const menuMult = 1 + m.menuPer * r.boughtMenus;
  const modeMult = r.solo ? m.modeSolo : 1;
  return dayMult * ratingMult * menuMult * modeMult;
}

export function meanInterval(clock: number, r: RateInput, bal: Balance = BALANCE): number {
  return baseInterval(clock, bal) / rateMultiplier(r, bal);
}

/**
 * 다음 손님까지 걸리는 시간. 덜 들쭉날쭉한 감마(모양 k)로 뽑고 최대 간격으로 자릅니다.
 * 혼자 하기는 soloGapShape/soloGapMax, 팀은 teamGapShape/teamGapMax(256라운드: 긴 공백 134→58초, 3일 차 실패 감소). 1과 없음이면 지수분포 그대로.
 */
export function arrivalGap(rng: Rng, mean: number, solo: boolean, bal: Balance = BALANCE): number {
  const ph = bal.phase as Balance['phase'] & { teamGapShape?: number; teamGapMax?: number };
  const k = Math.max(1, Math.round((solo ? ph.soloGapShape : ph.teamGapShape) ?? 1));
  const max = (solo ? ph.soloGapMax : ph.teamGapMax) ?? Infinity;
  let g = 0;
  for (let i = 0; i < k; i++) g += rng.exp(mean / k);
  return Math.min(g, max);
}

function pickFlavor(rng: Rng): string {
  return rng.weighted(MENU.drinks.flavors.map((f) => [f.id, f.weight] as [string, number]));
}

export function pickChannel(day: number, rng: Rng, ev?: DayEvent): Channel {
  const c = dayDef(day).channels;
  const deliv = c.deliv * (ev?.delivMult ?? 1);
  return rng.weighted<Channel>([['dine', c.dine * (ev?.dineMult ?? 1)], ['take', c.take], ['deliv', deliv]]);
}

/** 3.2절 순서대로 주문 내용(손님 요청 단위)을 만듭니다. */
export function generateRequest(channel: Channel, selling: Set<string>, rng: Rng, bal: Balance = BALANCE, modChance = 0, solo = false, featured?: { id: string; mult: number }): RequestEntry[] {
  const g = bal.orderGen;
  const deliv = channel === 'deliv';
  // 솔로는 혼자 세 자리를 오가므로 버거 수가 적은 분포를 씁니다.
  const dist = solo ? g.burgerCount.solo : deliv ? g.burgerCount.deliv : g.burgerCount.walk;
  const count = rng.weighted(dist as [number, number][]);
  const burgers = MENU.burgers.filter((b) => selling.has(b.id));
  const raw: RequestEntry[] = [];
  for (let i = 0; i < count; i++) {
    const b = rng.weighted(burgers.map((x) => [x, x.weight * (featured?.id === x.id ? featured.mult : 1)] as [typeof x, number]));
    let mod: string | undefined;
    if (modChance > 0 && rng.chance(modChance)) {
      const toppings = [...new Set(b.recipe.slice(1, -1).filter((r) => !PATTIES.has(r)))];
      if (toppings.length && rng.chance(g.modRemoveShare)) mod = `-${rng.pick(toppings)}`;
      else mod = `+${rng.pick(g.modAdd)}`;
      // 변형 결과가 다른 메뉴와 똑같아지면(치즈버거에서 치즈 빼기 = 클래식) 변형하지 않습니다.
      const key = (r: string[]) => [...r].sort().join(',');
      const k = key(recipeWithMod(b.recipe, mod));
      if (MENU.burgers.some((x) => key(x.recipe) === k)) mod = undefined;
    }
    const isSet = rng.chance(deliv ? g.setChanceDeliv : g.setChance);
    if (isSet) {
      const large = rng.chance(g.largeShare);
      raw.push({ menuId: b.id, set: large ? 'large' : 'set', flavor: pickFlavor(rng), mod, qty: 1 });
    } else {
      raw.push({ menuId: b.id, set: 'none', mod, qty: 1 });
      if (rng.chance(g.loneDrinkChance)) raw.push({ menuId: 'drink:M', set: 'none', flavor: pickFlavor(rng), qty: 1 });
    }
  }
  if (rng.chance(g.sideChance)) {
    const sides = MENU.sides.filter((s) => selling.has(s.id));
    const s = rng.pick(sides);
    if (s.sizes) raw.push({ menuId: `fries:${rng.pick(Object.keys(s.sizes))}`, set: 'none', qty: 1 });
    else raw.push({ menuId: s.id, set: 'none', qty: 1 });
  }
  // 선데가 있으면 디저트를 곁들이는 손님이 늘어요(손님 수는 그대로, 객단가↑).
  if (!deliv && rng.chance(dessertChance(selling, g))) {
    const ds = MENU.desserts.filter((d) => selling.has(d.id));
    const d = rng.pick(ds);
    raw.push({ menuId: d.id, set: 'none', flavor: d.flavors ? rng.pick(d.flavors).id : undefined, qty: 1 });
  }
  return mergeEntries(raw);
}

/** 디저트를 곁들일 확률: 선데·셰이크 중 하나면 ↑, 둘 다면 더 ↑ */
function dessertChance(selling: Set<string>, g: { dessertChance: number; dessertChanceSundae?: number; dessertChanceBoth?: number }): number {
  const n = Number(selling.has('dessert:sundae')) + Number(selling.has('dessert:shake'));
  if (n >= 2) return g.dessertChanceBoth ?? g.dessertChanceSundae ?? g.dessertChance;
  return n === 1 ? g.dessertChanceSundae ?? g.dessertChance : g.dessertChance;
}

export function entryKey(e: RequestEntry): string {
  return `${e.menuId}|${e.set}|${e.flavor ?? ''}|${e.mod ?? ''}`;
}

/** 같은 항목을 묶어 수량으로 합칩니다(처음 나온 순서 유지). */
export function mergeEntries(entries: RequestEntry[]): RequestEntry[] {
  const out: RequestEntry[] = [];
  const idx = new Map<string, number>();
  for (const e of entries) {
    const k = entryKey(e);
    const at = idx.get(k);
    if (at === undefined) {
      idx.set(k, out.length);
      out.push({ ...e });
    } else out[at].qty += e.qty;
  }
  return out;
}

/** 단일 메뉴 id의 품목 종류와 단가 */
export function unitOf(menuId: string, flavor?: string, mod?: string): { kind: string; price: number } {
  const b = burgerDef(menuId);
  if (b) return { kind: mod ? `${b.id}|${mod}` : b.id, price: b.price };
  if (menuId.startsWith('fries:')) {
    const size = menuId.slice(6);
    const fries = MENU.sides.find((s) => s.sizes)!;
    return { kind: menuId, price: fries.sizes![size] };
  }
  if (menuId.startsWith('drink:')) {
    const size = menuId.slice(6);
    return { kind: `drink:${flavor ?? 'cola'}:${size}`, price: MENU.drinks.sizes[size] };
  }
  const side = MENU.sides.find((s) => s.id === menuId);
  if (side) return { kind: side.id, price: side.price! };
  const d = MENU.desserts.find((x) => x.id === menuId);
  if (d) return { kind: d.flavors ? `${d.id}:${flavor ?? d.flavors[0].id}` : d.id, price: d.price };
  throw new Error(`모르는 메뉴 ${menuId}`);
}

/** 세트를 낱개 품목으로 풀어 주문 줄로 만듭니다. */
export function expandEntries(entries: RequestEntry[], featured?: { id: string; bonus: number }): { lines: OrderLine[]; price: number } {
  const lines: OrderLine[] = [];
  const add = (kind: string, qty: number, unitPrice: number) => {
    const found = lines.find((l) => l.kind === kind && l.unitPrice === unitPrice);
    if (found) found.qty += qty;
    else lines.push({ kind, qty, unitPrice });
  };
  for (const e of entries) {
    const u = unitOf(e.menuId, e.flavor, e.mod);
    add(u.kind, e.qty, u.price + (featured && featured.id === e.menuId ? featured.bonus : 0));
    if (e.set !== 'none') {
      const s = MENU.sets[e.set];
      add(`fries:${s.fries}`, e.qty, s.friesPrice);
      add(`drink:${e.flavor ?? 'cola'}:${s.drink}`, e.qty, s.drinkPrice);
    }
  }
  const price = lines.reduce((sum, l) => sum + l.qty * l.unitPrice, 0);
  return { lines, price };
}

export function sameRequest(a: RequestEntry[], b: RequestEntry[]): boolean {
  const ma = mergeEntries(a);
  const mb = mergeEntries(b);
  if (ma.length !== mb.length) return false;
  const map = new Map(ma.map((e) => [entryKey(e), e.qty]));
  return mb.every((e) => map.get(entryKey(e)) === e.qty);
}

// ---------- 표시용 이름 ----------

const FLAVOR_NAME: Record<string, string> = Object.fromEntries([
  ...MENU.drinks.flavors.map((f) => [f.id, f.name]),
  ...MENU.desserts.flatMap((d) => d.flavors ?? []).map((f) => [f.id, f.name]),
]);

export function kindName(kind: string): string {
  const b = burgerDef(kind);
  if (b) {
    const mod = kindMod(kind);
    return mod ? `${b.name} (${modName(mod)})` : b.name;
  }
  const parts = kind.split(':');
  if (parts[0] === 'fries') return `감자튀김 ${parts[1]}`;
  if (parts[0] === 'drink') return `${FLAVOR_NAME[parts[1]] ?? parts[1]} ${parts[2]}`;
  if (parts[0] === 'side') return MENU.sides.find((s) => s.id === kind)?.name ?? kind;
  if (parts[0] === 'dessert') {
    const d = MENU.desserts.find((x) => x.id === `dessert:${parts[1]}`);
    return d ? (parts[2] ? `${d.name}(${FLAVOR_NAME[parts[2]]})` : d.name) : kind;
  }
  return kind;
}

export function entryName(e: RequestEntry): string {
  let base: string;
  if (e.menuId.startsWith('drink:')) base = `${FLAVOR_NAME[e.flavor ?? 'cola']} ${e.menuId.slice(6)}`;
  else base = kindName(unitOf(e.menuId, e.flavor, e.mod).kind);
  if (e.set !== 'none') base += ` ${MENU.sets[e.set].name}(${FLAVOR_NAME[e.flavor ?? 'cola']})`;
  return `${base} ${e.qty}`;
}

/** 품목이 어느 포지션 담당인지 */
export function kindRole(kind: string): 'board' | 'fry' | 'counter' {
  if (kind.startsWith('burger:')) return 'board';
  if (kind.startsWith('fries:') || kind.startsWith('side:')) return 'fry';
  return 'counter';
}
