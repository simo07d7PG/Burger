import { BALANCE } from '../data';
import { computeShortage, sharedBags } from '../shared/coverage';
import { burgerDef, kindMod, recipeWithMod } from '../shared/orders';
import type { SharedState } from '../shared/types';
import { PATTY_TYPES, type BoardState } from '../stations/board';
import { binAmount, shakeDue, type FryState } from '../stations/fry';
import { cupKind, type CounterState } from '../stations/counter';

/** 첫 플레이 안내: 지금 손댈 물건(선택자)과 한 줄 설명 */
export interface Hint { sel: string; text: string }

const SAUCES = new Set(['ketchup', 'mayo', 'bbq', 'bulgogi']);

function openOrders(s: SharedState) {
  return Object.values(s.orders).filter((o) => o.state === 'open');
}

/** 그 버거를 완성하려면 남은 재료(쌓은 것이 레시피에 없으면 null) */
function restAfter(stack: string[], kind: string): string[] | null {
  const def = burgerDef(kind);
  if (!def) return null;
  const rest = [...recipeWithMod(def.recipe, kindMod(kind))];
  for (const ing of stack) {
    const j = rest.indexOf(ing);
    if (j < 0) return null;
    rest.splice(j, 1);
  }
  return rest;
}

/**
 * 쌓은 재료를 모두 품는, 지금 부족한 주문 버거 중 남은 재료가 가장 적은 것.
 * 없으면 null(주문에 없는 조합).
 */
export function boardTarget(stack: string[], s: SharedState): { kind: string; left: number } | null {
  let best: { kind: string; left: number } | null = null;
  for (const k of Object.keys(computeShortage(openOrders(s), s.pass, sharedBags(s), 'board'))) {
    const rest = restAfter(stack, k);
    if (rest && (!best || rest.length < best.left)) best = { kind: k, left: rest.length };
  }
  return best;
}

/** 보드: 부족한 버거 하나를 골라 다음 재료를 가리킵니다. */
export function boardHint(b: BoardState, s: SharedState, now: number): Hint | null {
  if (b.defect) return null;
  const short = computeShortage(openOrders(s), s.pass, sharedBags(s), 'board');
  const kinds = Object.keys(short);
  const spot = b.spots[b.selected].length ? b.selected : b.spots.findIndex((x) => x.length > 0);
  const i = spot < 0 ? b.selected : spot;
  const stack = b.spots[i].map((l) => l.ing);
  if (stack.at(-1) === 'bun_top') return { sel: '.chute-slide', text: '버거를 슈트로 밀어 보내요' };
  if (!kinds.length) {
    // 주문이 없을 때도 손이 놀지 않게: 번을 두어 개 미리 구워 두면 첫 주문이 빨라요
    const toasting = b.toaster.filter((t) => t !== null).length;
    if (stack.length === 0 && b.rack + toasting < 2) return { sel: '.toaster-body', text: '주문을 기다리는 동안 토스터를 눌러 번을 미리 구워 둬요' };
    return null;
  }
  if (stack.length === 0) {
    if (b.rack > 0) return { sel: '.tray-rack', text: '구운 번을 포장지로 끌어와요' };
    if (b.toaster.some((t) => t !== null)) return { sel: '.toaster-body', text: '번이 구워지는 중… 잠깐만요' };
    return { sel: '.toaster-body', text: '토스터를 눌러 번을 구워요' };
  }
  // 쌓인 재료를 모두 담고 있는 주문 버거 하나를 목표로
  for (const k of kinds) {
    const rest = restAfter(stack, k);
    if (!rest) continue;
    const next = rest.find((r) => PATTY_TYPES.includes(r)) ?? rest.find((r) => r !== 'bun_top' && !SAUCES.has(r)) ?? rest.find((r) => SAUCES.has(r)) ?? 'bun_top';
    if (next === 'bun_top') return { sel: '.crown-side', text: '뚜껑을 눌러 덮어요' };
    if (PATTY_TYPES.includes(next)) return { sel: `[data-src="patty:${next}"]`, text: '보관함의 패티를 버거로 끌어와요' };
    if (SAUCES.has(next)) return { sel: `[data-src="sauce:${next}"]`, text: '소스 병을 잡고 버거 위를 쓱 그어요' };
    if ((b.bins[next] ?? 0) <= 0) return { sel: `[data-act="restock:${next}"]`, text: '재료통을 채워요' };
    return { sel: `[data-src="ing:${next}"]`, text: '재료를 버거 위로 끌어다 놓아요' };
  }
  void now;
  return null;
}

/** 프라이: PLAN 6절 우선순위를 사람용으로 */
export function fryHint(f: FryState, s: SharedState, now: number): Hint | null {
  for (let i = 0; i < f.baskets.length; i++) {
    const b = f.baskets[i];
    if (b.state === 'cooking' && now >= b.doneAt) return { sel: `[data-src="basket:${i}"]`, text: '다 익었어요! 바스켓을 들어 통·받침대로 옮겨요' };
    if (shakeDue(b, now)) return { sel: `[data-src="basket:${i}"]`, text: '바스켓을 잡고 좌우로 흔들어요' };
    if (b.state === 'loading') return { sel: `[data-src="basket:${i}"]`, text: '바스켓을 아래로 끌어 기름에 담가요' };
  }
  if (f.pan.length) return { sel: `[data-src="pan:${f.pan[0].type}"]`, text: '출구 팬의 패티를 패티 보관함으로 옮겨요' };
  if (f.bin.length && !f.salted) return { sel: '[data-src="salt"]', text: '소금통을 통 위에서 위아래로 흔들어요' };
  const short = computeShortage(openOrders(s), s.pass, sharedBags(s), 'fry');
  const fries = Object.keys(short).find((k) => k.startsWith('fries:'));
  if (fries) {
    const size = fries.slice(6) as 'S' | 'M' | 'L';
    if (binAmount(f) >= BALANCE.fryer.scoop[size].portion) return { sel: `[data-src="carton:${size}"]`, text: `${size} 상자를 통에 대어 채우고 슈트로 보내요` };
  }
  const side = Object.keys(short).find((k) => k.startsWith('side:'));
  if (side && f.tray[side.slice(5)]?.length) return { sel: `[data-src="side:${side.slice(5)}"]`, text: '받침대의 사이드를 슈트로 끌어요' };
  const empty = f.baskets.findIndex((b) => b.state === 'empty');
  if (empty >= 0 && (fries || side)) {
    const item = fries ? 'fries' : side!.slice(5);
    return { sel: `[data-src="frz:${item}"]`, text: '냉동 봉지를 빈 바스켓 위에 대고 있으면 부어져요' };
  }
  const lane = f.lanes.findIndex((_, i) => now - f.laneLast[i] >= BALANCE.broiler.laneGap);
  const beefLow = s.phu.filter((p) => p.type === 'patty_beef').reduce((n, p) => n + p.patties.length, 0) + f.lanes.flat().length + f.pan.length < 3;
  if (lane >= 0 && beefLow) return { sel: '[data-src="frz:patty_beef"]', text: '냉동 패티를 집어 브로일러 레인들을 훑어요' };
  return null;
}

/** 카운터: 주문 받기 → 결제 → 담기 → 건네기 */
/** 주문에서 아직 용기에 안 담긴 품목 종류(수량만큼 반복) */
export function packMissing(items: { kind: string }[], o: { lines: { kind: string; qty: number }[] }): string[] {
  const have = items.map((x) => x.kind);
  const missing: string[] = [];
  for (const l of o.lines) for (let k = 0; k < l.qty; k++) {
    const j = have.indexOf(l.kind);
    if (j >= 0) have.splice(j, 1);
    else missing.push(l.kind);
  }
  return missing;
}

/** 이 주문의 기사님이 이미 도착해 기다리는 중 */
export function driverHere(s: SharedState, orderId: number): boolean {
  return s.drivers.some((d) => d.orderId === orderId && s.time >= d.arrivedAt);
}

/** 2일 차부터 처음 만나는 배달: 첫 배달을 마칠 때까지 배달 흐름만 짚어 줍니다. */
export function deliveryHint(c: CounterState, s: SharedState): Hint | null {
  const d = s.drivers.find((x) => s.time >= x.arrivedAt && s.deliveryShelf.some((b) => b.orderId === x.orderId));
  if (d) return { sel: `[data-src="bag:${d.orderId}"]`, text: '기사님이 왔어요! 봉투를 기사님께 끌어 건네요' };
  for (let i = 0; i < c.packs.length; i++) {
    const p = c.packs[i];
    const o = p && s.orders[p.orderId];
    if (!p || !o || o.channel !== 'deliv') continue;
    if (!packMissing(p.items, o).length) {
      if (driverHere(s, o.id)) return { sel: `[data-src="pack:${i}"]`, text: '기사님이 와 계세요! 봉투를 기사님께 바로 끌어요' };
      return { sel: `[data-src="pack:${i}"]`, text: '배달 봉투 완성! 아래 배달 선반으로 끌어요' };
    }
    return null;
  }
  if (s.deliveryShelf.length) return { sel: '.bag-on-shelf', text: '선반에서 기사님을 기다려요. 오시면 봉투를 건네요' };
  const o = Object.values(s.orders).find((x) => x.state === 'open' && x.channel === 'deliv');
  if (o && c.packs.some((p) => !p)) return { sel: `[data-act="open:${o.id}"]`, text: '배달 주문이에요! 주문표를 눌러 봉투를 놓아요' };
  return null;
}

export function counterHint(c: CounterState, s: SharedState): Hint | null {
  // 완성된 용기부터 건네기
  for (let i = 0; i < c.packs.length; i++) {
    const p = c.packs[i];
    if (!p) continue;
    const o = s.orders[p.orderId];
    if (!o) continue;
    const missing = packMissing(p.items, o);
    if (!missing.length) return { sel: `[data-src="pack:${i}"]`, text: o.channel === 'deliv' ? (driverHere(s, o.id) ? '기사님께 봉투를 바로 끌어 건네요' : '봉투를 배달 선반으로 끌어요') : '다 담았어요! 손님 창으로 끌어 건네요' };
    const inPass = missing.find((k) => s.pass.some((x) => x.kind === k));
    if (inPass) return { sel: `[data-src="pass:${inPass}"]`, text: '전달대의 물건을 쟁반·봉투로 끌어 담아요' };
    const drink = missing.find((k) => k.startsWith('drink:'));
    if (drink) {
      const ready = c.cups.findIndex((x) => x && x.lid && cupKind(x) === drink);
      if (ready >= 0) return { sel: `[data-src="cup:${ready}"]`, text: '뚜껑 덮은 음료를 쟁반·봉투로 끌어요' };
      const full = c.cups.findIndex((x) => x && !x.lid && x.fill >= 0.8);
      if (full >= 0) return { sel: `[data-act="lid:${full}"]`, text: '뚜껑을 눌러 덮어요' };
      const size = drink.split(':')[2];
      return { sel: `[data-src="cupstack:${size}"]`, text: `${size} 컵을 집어 노즐 아래 대고 선까지 채워요` };
    }
  }
  const cust = s.line[0];
  if (cust) {
    const allIn = cust.request.every((e) => c.pos.some((x) => x.menuId === e.menuId && x.set === e.set && x.flavor === e.flavor && x.mod === e.mod && x.qty >= e.qty));
    if (!allIn) return { sel: '.bubble .req:not(.in)', text: '말풍선을 누른 채 주문 줄들을 훑어 POS로 가져가요' };
    if (c.posChannel !== cust.channel) return { sel: '[data-src="req:ch"]', text: '"여기서 먹을게요/포장"도 POS로 끌어요' };
    return { sel: '[data-act="pay"]', text: '결제를 눌러요' };
  }
  const waiting = Object.values(s.orders).find((o) => o.state === 'open' && !c.packs.some((p) => p?.orderId === o.id));
  if (waiting && c.packs.some((p) => !p)) return { sel: `[data-act="open:${waiting.id}"]`, text: '주문표를 눌러 쟁반·봉투를 놓아요' };
  return null;
}

/** 보드: 지금 만들 버거에 필요한데 보관함에 하나도 없는 패티 종류(많이 필요한 순). */
export function waitingPatties(s: SharedState): { type: string; need: number }[] {
  const need: Record<string, number> = {};
  for (const [k, n] of Object.entries(computeShortage(openOrders(s), s.pass, sharedBags(s), 'board'))) {
    const def = burgerDef(k);
    if (!def) continue;
    for (const r of recipeWithMod(def.recipe, kindMod(k))) if (PATTY_TYPES.includes(r)) need[r] = (need[r] ?? 0) + n;
  }
  const have = new Set(s.phu.filter((x) => x.type && x.patties.length > 0).map((x) => x.type!));
  return Object.entries(need)
    .filter(([t]) => !have.has(t))
    .map(([type, n]) => ({ type, need: n }))
    .sort((a, b) => b.need - a.need);
}
