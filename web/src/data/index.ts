import ingredientsRaw from './ingredients.json';
import menuRaw from './menu.json';
import balanceRaw from './balance.json';
import daysRaw from './days.json';
import shopRaw from './shop.json';
import keymapRaw from './keymap.json';
import eventsRaw from './events.json';

export interface Ingredient { name: string; cost: number; emoji: string }
export interface BurgerDef { id: string; name: string; price: number; weight: number; unlock: string; shopPrice?: number; recipe: string[]; /** 이색 메뉴(세계 특이 버거 조사에서 가져옴, 지우기 쉽게 표시) */ special?: boolean }
export interface SideDef { id: string; name: string; price?: number; sizes?: Record<string, number>; unlock: string; shopPrice?: number }
export interface DessertDef { id: string; name: string; price: number; unlock: string; shopPrice?: number; flavors?: { id: string; name: string }[] }
export interface SetDef { name: string; fries: string; drink: string; friesPrice: number; drinkPrice: number }
export interface Menu {
  burgers: BurgerDef[];
  sides: SideDef[];
  drinks: { flavors: { id: string; name: string; weight: number }[]; sizes: Record<string, number> };
  desserts: DessertDef[];
  sets: { set: SetDef; large: SetDef };
}
export interface DayDef {
  day: number; rateMult: number; fixedCost: number;
  channels: { dine: number; take: number; deliv: number };
  autoUnlock: string[]; packingAssist: boolean;
  /** 버거 하나가 변형 주문(빼기·추가)이 될 확률 */
  modChance: number;
  /** 그날 안내 문구 */
  title?: string;
  /** 단체 손님 배율(무한 영업 주말 특수) */
  groupMult?: number;
}
export type Balance = typeof balanceRaw;

function fail(msg: string): never {
  throw new Error(`[data] ${msg}`);
}
function num(v: unknown, where: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`${where}: 숫자가 아님`);
  return v;
}

/** 읽을 때 형식 검사. 틀리면 바로 예외를 던져 화면에 띄웁니다. */
export function validate(ing: Record<string, Ingredient>, menu: Menu, days: DayDef[]): void {
  for (const [id, i] of Object.entries(ing)) {
    num(i.cost, `ingredients.${id}.cost`);
    if (!i.name) fail(`ingredients.${id}.name 없음`);
  }
  const ids = new Set<string>();
  for (const b of menu.burgers) {
    if (ids.has(b.id)) fail(`menu: 중복 id ${b.id}`);
    ids.add(b.id);
    num(b.price, `${b.id}.price`);
    num(b.weight, `${b.id}.weight`);
    if (b.recipe[0] !== 'bun_bottom' || b.recipe[b.recipe.length - 1] !== 'bun_top') fail(`${b.id}: 레시피는 아래 번으로 시작해 위 번으로 끝나야 함`);
    for (const r of b.recipe) if (!ing[r]) fail(`${b.id}: 모르는 재료 ${r}`);
  }
  if (days.length === 0) fail('days.json 비어 있음');
  days.forEach((d, i) => {
    if (d.day !== i + 1) fail(`days[${i}].day 순서가 틀림`);
    const sum = d.channels.dine + d.channels.take + d.channels.deliv;
    if (Math.abs(sum - 1) > 1e-6) fail(`days[${i}].channels 합이 1이 아님`);
  });
}

export const INGREDIENTS = ingredientsRaw as Record<string, Ingredient>;
export const MENU = menuRaw as Menu;
export const BALANCE: Balance = balanceRaw;
export const DAYS = daysRaw as DayDef[];
export const SHOP = shopRaw;

/** 특별 손님과 하루 이벤트(2회차 추가) */
export interface DayEvent { id: string; name: string; desc: string; weight: number; rateMult: number; delivMult: number; dineMult: number; costMult: number; tipMult: number; criticMult?: number; /** 신메뉴 시식: 오늘의 버거가 뽑힐 가중치 배수와 하나당 추가 금액 */ featuredWeight?: number; featuredBonus?: number }
export const EVENTS = eventsRaw as {
  customers: { rush: { name: string; patienceMult: number; tipMult: number }; critic: { name: string; ratingGood: number; ratingBad: number }; group: { name: string; extraRequests: number; tipMult: number }; kid: { name: string; patienceMult: number; tipMult: number }; regular: { name: string; patienceMult: number; tipMult: number }; influencer: { name: string; friends: number; tipMult: number } };
  mixByDay: { rush: number; critic: number; group: number; kid?: number; regular?: number; influencer?: number }[];
  events: DayEvent[];
};
export function eventDef(id: string | null | undefined): DayEvent | undefined {
  return id ? EVENTS.events.find((e) => e.id === id) : undefined;
}
export const KEYMAP = keymapRaw as {
  board: Record<string, string>;
  ping: Record<string, string>;
  pingLabels: Record<string, string>;
};

validate(INGREDIENTS, MENU, DAYS);

/** 무한 영업(캠페인 이후): 마지막 날을 바탕으로 하루마다 손님 +5%, 고정비(임대료) +8% */
export const ENDLESS_RATE_STEP = 0.05;
export function dayDef(day: number): DayDef {
  const last = DAYS[DAYS.length - 1];
  if (day <= DAYS.length) return DAYS[Math.max(1, day) - 1];
  const extra = day - DAYS.length;
  const base = { ...last, day, rateMult: +(last.rateMult * (1 + ENDLESS_RATE_STEP * extra)).toFixed(3), fixedCost: Math.round(last.fixedCost * (1 + 0.08 * extra)) };
  const head = `무한 영업 ${extra}일째 · 손님 +${Math.round(ENDLESS_RATE_STEP * extra * 100)}%`;
  // 3일마다 주말 특수: 4일 차(주말)처럼 배달이 늘고 단체 손님이 1.25배(1.5배는 11일 차가 이웃 날보다 7만 원쯤 나빠서 낮춤)
  if (extra % 3 === 0) {
    const weekend = DAYS.find((d) => d.day === 4) ?? last;
    return { ...base, channels: weekend.channels, groupMult: 1.25, title: `${head} · 주말 특수(배달·단체↑)` };
  }
  return { ...base, title: head };
}
