import type { Op } from '../shared/ops';

/**
 * 온라인 서버가 받은 요청의 모양 검사. 정상 클라이언트는 항상 통과하고,
 * 깨지거나 엉뚱한 값(빈 물건, 엄청난 개수 등)은 방의 공유 상태에 들어가기 전에 막아요.
 * 한 사람이 보낸 쓰레기 값 때문에 같은 방 다른 사람의 화면이 넘어지지 않게 하는 게 목적입니다.
 */
type V = (x: unknown) => boolean;
const num: V = (x) => typeof x === 'number' && Number.isFinite(x);
const int = (lo: number, hi: number): V => (x) => Number.isInteger(x) && (x as number) >= lo && (x as number) <= hi;
// 요청 속 글자는 전부 id(예: burger:classic, burger:classic|-pickle, drink:cola:M, +cheese)라 이 글자들만 써요 → 남의 화면에 HTML이 끼어들 틈이 없어요.
const ID_RE = /^[A-Za-z0-9_:.+|-]+$/;
const str = (max = 64): V => (x) => typeof x === 'string' && x.length > 0 && x.length <= max && ID_RE.test(x);
const bool: V = (x) => typeof x === 'boolean';
const opt = (v: V): V => (x) => x === undefined || v(x);
const arr = (v: V, max = 24): V => (x) => Array.isArray(x) && x.length <= max && x.every(v);
const obj = (shape: Record<string, V>): V => (x) => !!x && typeof x === 'object' && !Array.isArray(x) && Object.entries(shape).every(([k, v]) => v((x as Record<string, unknown>)[k]));
const oneOf = (...xs: string[]): V => (x) => typeof x === 'string' && xs.includes(x);
const id = int(0, 1e9);
// 음료·디저트는 주방 물건이 아니라 id가 −1이에요(counter.ts)
const item = obj({ id: int(-1, 1e9), kind: str(), fresh: bool, defect: bool });
const entry = obj({ menuId: str(), set: oneOf('none', 'set', 'large'), flavor: opt(str()), mod: opt(str()), qty: int(1, 20) });
const etaMap: V = (x) => !!x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length <= 16 && Object.keys(x).every(str()) && Object.values(x).every(num);

const SHAPES: Record<Op['type'], Record<string, V>> = {
  'order.submit': { customerId: id, entries: arr(entry, 16), channel: oneOf('dine', 'take') },
  'pass.take': { itemId: id },
  'pass.return': { item },
  'order.handover': { orderId: id, items: arr(item, 40) },
  'driver.give': { driverId: id, orderId: id },
  'delivery.pause': { on: bool },
  'phu.take': { pattyType: str() },
  'phu.return': { pattyType: str(), enteredAt: num },
  'phu.put': { pattyType: str(), count: int(1, 20) },
  'pass.put': { kind: str(), fresh: bool, defect: bool },
  'bag.set': { orderId: id, kinds: arr(str()) },
  'stock.use': { ingredientId: str(), qty: (x) => num(x) && (x as number) >= 0 && (x as number) <= 100 },
  'stat.waste': { ingredientId: str(), qty: (x) => num(x) && (x as number) >= 0 && (x as number) <= 100, burnt: opt(bool) },
  ping: { kind: str(), need: opt(arr(str())) },
  eta: { eta: etaMap },
  ready: { on: bool },
  endless: {},
  'shop.buy': { id: str() },
  'role.select': { role: oneOf('board', 'fry', 'counter') },
};

export function validOp(op: unknown): op is Op {
  if (!op || typeof op !== 'object' || Array.isArray(op)) return false;
  const shape = SHAPES[(op as { type?: unknown }).type as Op['type']];
  return !!shape && obj(shape)(op);
}
