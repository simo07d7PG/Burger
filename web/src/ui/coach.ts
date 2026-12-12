import { BALANCE } from '../data';
import { computeShortage, sharedBags } from '../shared/coverage';
import { burgerDef, kindMod, recipeWithMod } from '../shared/orders';
import type { SharedState } from '../shared/types';
import { PATTY_TYPES, type BoardState } from '../stations/board';
import { binAmount, itemDef, shakeDue, type FryState } from '../stations/fry';
import { cupKind, dessertKind, dessertReady, GOOD_FILL, SPLASH_FILL, type CounterState } from '../stations/counter';

/** 첫 플레이 안내: 지금 손댈 물건(선택자)과 한 줄 설명 */
export interface Hint { sel: string; text: string; /** 끌어다 놓을 곳(있을 때) */ to?: string; /** 기다리기·미리 하기처럼 급하지 않은 안내(혼자 하기에선 다른 자리 일이 먼저) */ idle?: boolean }

/** 2일 차부터 손을 이만큼(게임 초) 놓고 있으면 안내를 살짝 띄웁니다 */
export const COACH_IDLE_SEC = 10;

/** 2일 차 이후 영업 중, 마지막 손짓(게임 시각 idleLast)에서 COACH_IDLE_SEC가 지났는지 */
export function nudgeDue(s: Pick<SharedState, 'day' | 'phase' | 'time'>, idleLast: number): boolean {
  return s.day > 1 && (s.phase === 'open' || s.phase === 'closing') && idleLast >= 0 && s.time - idleLast >= COACH_IDLE_SEC;
}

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
  if (b.defect) {
    return b.defect.unordered
      ? { sel: '[data-act="defect.trash"]', text: '지금 주문에 없는 버거예요. 버리고 주문표의 버거를 만들어요' }
      : { sel: '[data-act="defect.trash"]', text: '레시피와 달라요. 버리고 다시 만들어요 (그냥 보내면 손님이 불만)' };
  }
  const short = computeShortage(openOrders(s), s.pass, sharedBags(s), 'board');
  const kinds = Object.keys(short);
  const spot = b.spots[b.selected].length ? b.selected : b.spots.findIndex((x) => x.length > 0);
  const i = spot < 0 ? b.selected : spot;
  const stack = b.spots[i].map((l) => l.ing);
  if (stack.at(-1) === 'bun_top') return { sel: `[data-src="burger:${i}"]`, text: '다 만든 버거를 슈트로 끌어 보내요', to: '[data-drop="chute"]' };
  if (!kinds.length) {
    // 주문이 없을 때도 손이 놀지 않게: 번을 두어 개 미리 구워 두면 첫 주문이 빨라요
    const toasting = b.toaster.filter((t) => t !== null).length;
    if (stack.length === 0 && b.rack + toasting < 2 && (b.bins.bun ?? 0) <= 3 && b.lockBin !== 'bun') return { sel: '[data-act="restock:bun"]', text: '번이 얼마 안 남았어요. 한가할 때 채워 둬요', idle: true };
    if (stack.length === 0 && b.rack + toasting < 2) return { sel: '.toaster-body', text: '주문을 기다리는 동안 토스터를 눌러 번을 미리 구워 둬요', idle: true };
    return null;
  }
  if (stack.length === 0) {
    if (b.rack > 0) return { sel: '.tray-rack', text: '구운 번을 포장지로 끌어와요', to: `[data-drop="spot:${b.selected}"]` };
    // 기다리는 동안 빈 토스터 칸이 있고 버거가 더 필요하면 한 번 더 굽기
    const toasting = b.toaster.filter((t) => t !== null).length;
    const want = Object.values(short).reduce((a, n) => a + n, 0);
    if (toasting > 0 && toasting < b.toaster.length && toasting < want && (b.bins.bun ?? 0) > 0) return { sel: '.toaster-body', text: '빈 토스터 칸에 번을 하나 더 넣어요 (주문이 밀려 있어요)' };
    if (toasting > 0) return { sel: '.toaster-body', text: '번이 구워지는 중… 잠깐만요', idle: true };
    if ((b.bins.bun ?? 0) <= 0) return b.lockBin === 'bun' ? { sel: '.bun-cart', text: '번을 채우는 중… 잠깐만요', idle: true } : { sel: '[data-act="restock:bun"]', text: '번이 떨어졌어요! 채우기를 눌러요' };
    return { sel: '.toaster-body', text: '토스터를 눌러 번을 구워요' };
  }
  // 쌓인 재료를 모두 담고 있는 주문 버거 하나를 목표로(패티가 보관함에 있는 버거 우선)
  const inPhu = (t: string) => s.phu.some((x) => x.type === t && x.patties.length > 0);
  const ready = (k: string) => (burgerDef(k) ? recipeWithMod(burgerDef(k)!.recipe, kindMod(k)).every((r) => !PATTY_TYPES.includes(r) || inPhu(r)) : false);
  const ordered = [...kinds].sort((a, c) => Number(ready(c)) - Number(ready(a)));
  const stackHint = (j: number): Hint | 'blocked' | null => {
    const st = b.spots[j].map((l) => l.ing);
    if (st.at(-1) === 'bun_top') return { sel: `[data-src="burger:${j}"]`, text: '다 만든 버거를 슈트로 끌어 보내요', to: '[data-drop="chute"]' };
    for (const k of ordered) {
      const rest = restAfter(st, k);
      if (!rest) continue;
      // 보관함에 없는 패티는 건너뛰고 다른 재료부터(레시피 순서는 상관없어요)
      const patty = rest.find((r) => PATTY_TYPES.includes(r) && inPhu(r));
      const other = rest.find((r) => r !== 'bun_top' && !SAUCES.has(r) && !PATTY_TYPES.includes(r)) ?? rest.find((r) => SAUCES.has(r));
      const waiting = rest.some((r) => PATTY_TYPES.includes(r) && !inPhu(r));
      if (!patty && !other && waiting) return 'blocked';
      const next = patty ?? other ?? 'bun_top';
      if (next === 'bun_top') return { sel: `[data-act="crown:${j}"]`, text: '뚜껑을 눌러 덮어요' };
      if (PATTY_TYPES.includes(next)) return { sel: `[data-src="patty:${next}"]`, text: '보관함의 패티를 버거로 끌어와요', to: `[data-drop="spot:${j}"]` };
      if (SAUCES.has(next)) return { sel: `[data-src="sauce:${next}"]`, text: '소스 병을 잡고 버거 위를 쓱 그어요', to: `[data-drop="spot:${j}"]` };
      if ((b.bins[next] ?? 0) <= 0) return { sel: `[data-act="restock:${next}"]`, text: '재료통을 채워요' };
      return { sel: `[data-src="ing:${next}"]`, text: '재료를 버거 위로 끌어다 놓아요', to: `[data-drop="spot:${j}"]` };
    }
    return null;
  };
  const first = stackHint(i);
  if (first === null && stack.length) {
    // 쌓던 버거가 이제 어느 주문에도 맞지 않으면(그 주문이 끝났거나 재료를 잘못 올림) 다른 버거부터, 없으면 버리고 새로.
    for (let j = 0; j < b.spots.length; j++) {
      if (j === i || !b.spots[j].length) continue;
      const h = stackHint(j);
      if (h && h !== 'blocked') return h;
    }
    return { sel: `[data-src="burger:${i}"]`, text: '이 버거는 지금 주문에 없어요. 휴지통에 버리고 새로 만들어요', to: '[data-drop="trash"]' };
  }
  if (first !== 'blocked') return first;
  // 이 버거가 패티를 기다리면: 다른 쌓던 버거, 아니면 빈 포장지에서 패티가 있는 버거부터
  for (let j = 0; j < b.spots.length; j++) {
    if (j === i || !b.spots[j].length) continue;
    const h = stackHint(j);
    if (h && h !== 'blocked') return h;
  }
  const empty = b.spots.findIndex((x) => x.length === 0);
  // 다른 포장지에서 만들 수 있는 버거가 남았는지(지금 쌓는 버거 몫은 빼고)
  const otherReady = kinds.some((k) => ready(k) && (short[k] ?? 0) > (restAfter(stack, k) ? 1 : 0));
  if (empty >= 0 && otherReady) {
    if (b.rack > 0) return { sel: '.tray-rack', text: '패티를 기다리는 동안 옆 포장지에서 다른 버거부터 만들어요', to: `[data-drop="spot:${empty}"]` };
    if ((b.bins.bun ?? 0) > 0 && b.toaster.some((t) => t === null)) return { sel: '.toaster-body', text: '패티를 기다리는 동안 번을 구워 다른 버거부터 만들어요' };
  }
  // 이미 알렸으면 같은 버튼을 또 누르라고 하지 않고, 패티가 오는 중이라고만 알려요(혼자 하기는 프라이로 가야 해요).
  // 프라이가 이미 굽는 중이면 몇 초 뒤 나오는지 알려 줘요(알리기를 누를 필요 없음).
  const cooking = waitingPatties(s).map((w) => s.eta?.[w.type]).filter((t): t is number => t !== undefined);
  if (cooking.length) {
    // 초는 보관함 위 띠에 보여 주고, 안내 문구는 바뀌지 않게 둬요(말풍선이 매초 흔들리지 않게).
    return { sel: '.wait-patty, .obj-phu', text: '패티가 브로일러에서 익는 중… 남은 초는 보관함 위에', idle: true };
  }
  const asked = s.mode !== 'solo' && s.pings.some((p) => p.kind === 'patty' && now - p.at < BALANCE.ping.urgentSeconds);
  if (asked) return { sel: '.wait-patty, .obj-phu', text: '프라이에 알렸어요. 패티가 오는 중… 잠깐만요', idle: true };
  return { sel: '[data-act^="ping:patty"], [data-act="go:fry"]', text: '패티가 아직 없어요. 눌러서 프라이에 알려요', idle: true };
  return null;
}

/** 프라이: PLAN 6절 우선순위를 사람용으로 */
export function fryHint(f: FryState, s: SharedState, now: number): Hint | null {
  for (let i = 0; i < f.baskets.length; i++) {
    const b = f.baskets[i];
    if (b.state === 'cooking' && now >= b.doneAt) return { sel: `[data-src="basket:${i}"]`, text: '다 익었어요! 바스켓을 들어 통·받침대로 옮겨요', to: `[data-drop="${b.item ? itemDef(b.item)?.to ?? 'tray' : 'tray'}"]` };
    if (shakeDue(b, now)) return { sel: `[data-src="basket:${i}"]`, text: '바스켓을 잡고 좌우로 흔들어요' };
    if (b.state === 'loading') return { sel: `[data-src="basket:${i}"]`, text: '바스켓을 아래로 끌어 기름에 담가요', to: '[data-drop="oil"]' };
  }
  if (f.pan.length) return { sel: `[data-src="pan:${f.pan[0].type}"]`, text: '출구 팬의 패티를 패티 보관함으로 옮겨요', to: '[data-drop="phu"]' };
  if (f.bin.length && !f.salted) return { sel: '[data-src="salt"]', text: '소금통을 통 위에서 위아래로 흔들어요', to: '[data-drop="bin"]' };
  // 보드가 기다리는 패티(레인·팬·보관함에 있는 것을 빼고 모자란 종류)부터: 굽는 데 오래 걸려요
  const lane = f.lanes.findIndex((_, i) => now - f.laneLast[i] >= BALANCE.broiler.laneGap);
  const deficit = pattyDeficit(f, s);
  const emptyBasket = f.baskets.findIndex((b) => b.state === 'empty');
  // 튀김기에서 익히는 패티(치킨 등)는 바스켓으로
  if (deficit && itemDef(deficit) && emptyBasket >= 0) return { sel: `[data-src="frz:${deficit}"]`, text: '보드가 이 패티를 기다려요! 냉동 봉지를 빈 바스켓 위에 대고 있어요', to: `[data-drop="basket:${emptyBasket}"]` };
  if (lane >= 0 && deficit && !itemDef(deficit)) return { sel: `[data-src="frz:${deficit}"]`, text: '보드가 이 패티를 기다려요! 냉동 패티를 집어 브로일러 레인들을 훑어요', to: `[data-drop="lane:${lane}"]` };
  if (deficit && !itemDef(deficit) && lane < 0) return { sel: '[data-src="frz:' + deficit + '"]', text: '브로일러 레인이 비면 바로 이 패티를 넣어요', idle: true };
  const short = computeShortage(openOrders(s), s.pass, sharedBags(s), 'fry');
  const fries = Object.keys(short).find((k) => k.startsWith('fries:'));
  if (fries) {
    const size = fries.slice(6) as 'S' | 'M' | 'L';
    if (binAmount(f) >= BALANCE.fryer.scoop[size].portion) return { sel: `[data-src="carton:${size}"]`, text: `${size} 상자를 통에 대어 채우고 슈트로 보내요`, to: '[data-drop="chute"]' };
  }
  const side = Object.keys(short).find((k) => k.startsWith('side:'));
  if (side && f.tray[side.slice(5)]?.length) return { sel: `[data-src="side:${side.slice(5)}"]`, text: '받침대의 사이드를 슈트로 끌어요', to: '[data-drop="chute"]' };
  const empty = f.baskets.findIndex((b) => b.state === 'empty');
  if (empty >= 0 && (fries || side)) {
    const item = fries ? 'fries' : side!.slice(5);
    return { sel: `[data-src="frz:${item}"]`, text: '냉동 봉지를 빈 바스켓 위에 대고 있으면 부어져요', to: `[data-drop="basket:${empty}"]` };
  }
  const beefLow = s.phu.filter((p) => p.type === 'patty_beef').reduce((n, p) => n + p.patties.length, 0) + f.lanes.flat().length + f.pan.length < 3;
  if (lane >= 0 && beefLow) return { sel: '[data-src="frz:patty_beef"]', text: '한가할 때 소고기 패티를 조금만 미리 구워 둬요 (3장이면 충분). 레인들을 훑어요', to: `[data-drop="lane:${lane}"]` };
  return null;
}

/** 보드 주문에 필요한 패티 중 보관함·레인·출구 팬을 다 합쳐도 모자란 종류(가장 많이 모자란 것). 보관함 자리가 없으면 제외. */
export function pattyDeficit(f: FryState, s: SharedState): string | null {
  const need: Record<string, number> = {};
  for (const [k, n] of Object.entries(computeShortage(openOrders(s), s.pass, sharedBags(s), 'board'))) {
    const def = burgerDef(k);
    if (!def) continue;
    for (const r of recipeWithMod(def.recipe, kindMod(k))) if (PATTY_TYPES.includes(r)) need[r] = (need[r] ?? 0) + n;
  }
  let best: string | null = null;
  let gap = 0;
  for (const [t, n] of Object.entries(need)) {
    const have = s.phu.filter((x) => x.type === t).reduce((a, x) => a + x.patties.length, 0) + f.lanes.flat().filter((p) => p.type === t).length + f.pan.filter((p) => p.type === t).length + f.baskets.filter((b) => b.item === t).reduce((a, b) => a + b.qty, 0);
    const room = s.phu.some((x) => x.type === t || (x.type === null && x.patties.length === 0));
    if (room && n - have > gap) {
      gap = n - have;
      best = t;
    }
  }
  return best;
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

/** 이 주문 기사님의 놓을 곳 */
function driverDrop(s: SharedState, orderId: number): string {
  const d = s.drivers.find((x) => x.orderId === orderId);
  return d ? `[data-drop="driver:${d.id}"]` : '[data-drop="driverzone"]';
}

/** 2일 차부터 처음 만나는 배달: 첫 배달을 마칠 때까지 배달 흐름만 짚어 줍니다. */
export function deliveryHint(c: CounterState, s: SharedState): Hint | null {
  const d = s.drivers.find((x) => s.time >= x.arrivedAt && s.deliveryShelf.some((b) => b.orderId === x.orderId));
  if (d) return { sel: `[data-src="bag:${d.orderId}"]`, text: '기사님이 왔어요! 봉투를 기사님께 끌어 건네요', to: `[data-drop="driver:${d.id}"]` };
  for (let i = 0; i < c.packs.length; i++) {
    const p = c.packs[i];
    const o = p && s.orders[p.orderId];
    if (!p || !o || o.channel !== 'deliv') continue;
    if (!packMissing(p.items, o).length) {
      if (driverHere(s, o.id)) return { sel: `[data-src="pack:${i}"]`, text: '기사님이 와 계세요! 봉투를 기사님께 바로 끌어요', to: driverDrop(s, o.id) };
      return { sel: `[data-src="pack:${i}"]`, text: '배달 봉투 완성! 아래 배달 선반으로 끌어요', to: '[data-drop="driverzone"]' };
    }
    return null;
  }
  if (s.deliveryShelf.length) return { sel: '.bag-on-shelf', text: '선반에서 기사님을 기다려요. 오시면 봉투를 건네요', idle: true };
  const o = Object.values(s.orders).find((x) => x.state === 'open' && x.channel === 'deliv');
  if (o && c.packs.some((p) => !p)) return { sel: `[data-act="open:${o.id}"]`, text: '배달 주문이에요! 주문표를 눌러 봉투를 놓아요' };
  return null;
}

/** 줄 맨 앞 손님 주문 받기 → 결제 */
function lineHint(c: CounterState, s: SharedState): Hint | null {
  const cust = s.line[0];
  if (!cust) return null;
  const same = (x: CounterState['pos'][number], e: (typeof cust.request)[number]) => x.menuId === e.menuId && x.set === e.set && x.flavor === e.flavor && x.mod === e.mod;
  if (c.pos.some((x) => !cust.request.some((e) => same(x, e) && x.qty <= e.qty))) return { sel: '[data-act="posclear"]', text: 'POS에 이 손님 주문이 아닌 줄이 있어요. 지우기를 눌러요' };
  const allIn = cust.request.every((e) => c.pos.some((x) => x.menuId === e.menuId && x.set === e.set && x.flavor === e.flavor && x.mod === e.mod && x.qty >= e.qty));
  if (!allIn) return { sel: '.bubble .req:not(.in)', text: '말풍선을 누른 채 주문 줄들을 훑어 POS로 가져가요', to: '[data-drop="pos"]' };
  if (c.posChannel !== cust.channel) return { sel: '[data-src="req:ch"]', text: '"여기서 먹을게요/포장"도 POS로 끌어요', to: '[data-drop="pos"]' };
  return { sel: '[data-act="pay"]', text: '결제를 눌러요' };
}

/** 줄이 길거나 맨 앞 손님이 오래 기다렸으면 담기보다 주문 받기가 먼저(떠나면 매출이 통째로 사라져요) */
export function lineUrgent(s: SharedState): boolean {
  const cust = s.line[0];
  return !!cust && (s.line.length >= 3 || s.time - cust.arrivedAt > BALANCE.line.patience * 0.4);
}

export function counterHint(c: CounterState, s: SharedState): Hint | null {
  if (lineUrgent(s)) {
    const h = lineHint(c, s);
    if (h) return { ...h, text: `손님이 기다려요! ${h.text}` };
  }
  // 선반의 봉투를 기다리는 기사님이 와 계시면 먼저 건네기(첫 배달을 배운 뒤에도)
  const d = s.drivers.find((x) => s.time >= x.arrivedAt && s.deliveryShelf.some((b) => b.orderId === x.orderId));
  if (d) return { sel: `[data-src="bag:${d.orderId}"]`, text: '기사님이 왔어요! 봉투를 기사님께 끌어 건네요', to: `[data-drop="driver:${d.id}"]` };
  // 완성된 용기부터 건네기
  for (let i = 0; i < c.packs.length; i++) {
    const p = c.packs[i];
    if (!p) continue;
    const o = s.orders[p.orderId];
    if (!o) continue;
    const missing = packMissing(p.items, o);
    if (!missing.length) return { sel: `[data-src="pack:${i}"]`, text: o.channel === 'deliv' ? (driverHere(s, o.id) ? '기사님께 봉투를 바로 끌어 건네요' : '봉투를 배달 선반으로 끌어요') : '다 담았어요! 손님 창으로 끌어 건네요', to: o.channel === 'deliv' ? (driverHere(s, o.id) ? driverDrop(s, o.id) : '[data-drop="driverzone"]') : '[data-drop="handoff"]' };
    const inPass = missing.find((k) => s.pass.some((x) => x.kind === k));
    if (inPass) return { sel: `[data-src="pass:${inPass}"]`, text: '전달대의 물건을 쟁반·봉투로 끌어 담아요', to: `[data-drop="pack:${i}"]` };
    const drink = missing.find((k) => k.startsWith('drink:'));
    if (drink) {
      const ready = c.cups.findIndex((x) => x && x.lid && cupKind(x) === drink);
      if (ready >= 0) return { sel: `[data-src="cup:${ready}"]`, text: '뚜껑 덮은 음료를 쟁반·봉투로 끌어요', to: `[data-drop="pack:${i}"]` };
      const full = c.cups.findIndex((x) => x && !x.lid && x.fill >= GOOD_FILL);
      if (full >= 0) return { sel: `[data-act="lid:${full}"]`, text: '뚜껑을 눌러 덮어요' };
      const [, flavor, size] = drink.split(':');
      // 덜 찬 컵이 이미 있으면 그 컵부터 마저 채웁니다(컵 자리가 막혀 새 컵을 못 놓는 일 방지).
      const half = c.cups.findIndex((x) => x && !x.lid && x.size === size && (x.flavor === null || x.flavor === flavor || x.fill < SPLASH_FILL));
      if (half >= 0) return { sel: `[data-src="cup:${half}"]`, text: c.cups[half]!.fill > 0 ? '컵을 다시 노즐 아래 대고 선까지 마저 채워요' : '컵을 노즐 아래 대고 선까지 채워요', to: `[data-drop="nozzle:${flavor}"]` };
      if (c.cups.every((x) => x)) {
        // 자리가 꽉 찼는데 쓸 컵이 없으면 주문에 없는 컵을 버려요
        const junk = c.cups.findIndex((x) => x && !x.lid);
        if (junk >= 0) return { sel: `[data-src="cup:${junk}"]`, text: '주문에 없는 컵이에요. 휴지통에 버려 자리를 비워요', to: '[data-drop="trash"]' };
      }
      return { sel: `[data-src="cupstack:${size}"]`, text: `${size} 컵을 집어 노즐 아래 대고 선까지 채워요`, to: `[data-drop="nozzle:${flavor}"]` };
    }
    const dessert = missing.find((k) => k.startsWith('dessert:'));
    if (dessert) {
      const cone = c.cone;
      const kind = dessert.split(':')[1] as 'cone' | 'sundae' | 'shake';
      if (cone && dessertReady(cone) && dessertKind(cone) === dessert) return { sel: '[data-src="cone"]', text: '완성한 디저트를 쟁반·봉투로 끌어요', to: `[data-drop="pack:${i}"]` };
      if (cone && cone.kind !== 'cone' && cone.done && !cone.syrup && kind === cone.kind) return { sel: `[data-act="syrup:${dessert.split(':')[2]}"]`, text: kind === 'shake' ? '맛 병을 눌러 넣어요' : '시럽 병을 눌러 뿌려요' };
      if (cone && cone.kind === 'shake' && kind === 'shake' && cone.done && cone.syrup && (cone.shake ?? 0) < 1) return { sel: '[data-src="cone"]', text: '셰이크를 누른 채 좌우로 흔들어 섞어요' };
      if (cone && !cone.done && cone.kind === kind) return { sel: '[data-src="cone"]', text: '아이스크림 기계 아래 대고 꾹 눌러 채워요', to: '[data-drop="softserve"]' };
      if (!cone) return { sel: `[data-src="conestack:${kind}"]`, text: `${kind === 'cone' ? '콘' : kind === 'sundae' ? '선데 컵' : '셰이크 컵'}을 집어 아이스크림 기계 아래 대고 채워요`, to: '[data-drop="softserve"]' };
    }
  }
  const line = lineHint(c, s);
  if (line) return line;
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

/**
 * 혼자 하기: 지금 자리에 급한 일이 없으면, 가서 바로 할 일이 있는 다른 자리 탭을 짚어요
 * (급한 자리 → 할 일이 많은 자리). 가 봐도 기다리기만 할 자리로는 보내지 않아요(헛걸음 방지).
 */
export function soloTabHint(view: string, hints: Record<string, Hint | null>, urgent: Record<string, string | null>, badges: Record<string, number>, names: Record<string, string>): Hint | null {
  const here = hints[view];
  if (here && !here.idle) return null;
  const doable = Object.keys(hints).filter((r) => r !== view && hints[r] && !hints[r]!.idle);
  const u = doable.find((r) => urgent[r]);
  if (u) return { sel: `[data-act="tab:${u}"]`, text: `${names[u]}: ${urgent[u]}! 무전기의 ${names[u]} 탭을 눌러 가요` };
  const busy = doable.sort((a, b) => (badges[b] ?? 0) - (badges[a] ?? 0))[0];
  return busy ? { sel: `[data-act="tab:${busy}"]`, text: `${names[busy]}에 할 일이 있어요. 무전기 탭을 눌러 가요` } : null;
}
