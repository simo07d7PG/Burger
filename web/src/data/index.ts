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
export type CustKind = 'normal' | 'rush' | 'critic' | 'group';
export interface DayEvent { id: string; name: string; desc: string; weight: number; rateMult: number; delivMult: number; dineMult: number; costMult: number; tipMult: number; criticMult?: number }
export const EVENTS = eventsRaw as {
  customers: { rush: { name: string; patienceMult: number; tipMult: number }; critic: { name: string; ratingGood: number; ratingBad: number }; group: { name: string; extraRequests: number; tipMult: number } };
  mixByDay: { rush: number; critic: number; group: number }[];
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

export function dayDef(day: number): DayDef {
  return DAYS[Math.min(day, DAYS.length) - 1];
}
