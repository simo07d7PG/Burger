import { BALANCE, type Balance } from '../data';
import type { Op } from '../shared/ops';
import type { Item, RequestEntry } from '../shared/types';
import type { StationResult } from './types';

/**
 * 카운터 작업대 규칙(4.3절). POS 입력, 음료·소프트콘, 포장 자리. DOM 없음.
 * 전달대에서 꺼내기(pass.take)는 공유물이라 화면에서 먼저 호스트에 요청한 뒤 pack.add로 담습니다.
 */

export type CupSize = 'M' | 'L';

export interface Cup { size: CupSize; flavor: string | null; fill: number; lid: boolean }
export interface Pack { orderId: number; items: Item[] }

/** 디저트 자리에 놓는 용기 */
export type DessertCup = 'cone' | 'sundae' | 'shake';

export interface CounterState {
  pos: RequestEntry[];
  posChannel: 'dine' | 'take';
  /** 결제가 거부되어 빨갛게 표시되는 끝 시각 */
  posErrorUntil: number;
  cups: (Cup | null)[];
  /** 소프트콘 또는 선데(컵). 선데는 다 채운 뒤 시럽을 골라야 완성 */
  /** 디스펜서 확장: 금색 선(PERFECT)에서 멈춘 컵은 뚜껑이 저절로 */
  autoLid?: boolean;
  cone: { kind: DessertCup; fill: number; done: boolean; syrup: string | null; /** 셰이크: 흔든 정도(1 이상이면 완성) */ shake?: number } | null;
  packs: (Pack | null)[];
}

export type CounterCommand =
  | { type: 'pos.add'; entry: RequestEntry }
  | { type: 'pos.remove'; index: number }
  | { type: 'pos.channel'; channel: 'dine' | 'take' }
  | { type: 'pos.clear' }
  | { type: 'pos.reject' }
  | { type: 'cup.place'; size: CupSize }
  | { type: 'cup.pour'; slot: number; flavor: string; dt: number }
  | { type: 'cup.release'; slot: number }
  | { type: 'cup.lid'; slot: number }
  | { type: 'cup.trash'; slot: number }
  | { type: 'cone.take'; kind?: DessertCup }
  | { type: 'cone.shake'; amount: number; end?: boolean }
  | { type: 'cone.syrup'; flavor: string }
  | { type: 'cone.pour'; dt: number }
  | { type: 'cone.release' }
  | { type: 'pack.open'; spot: number; orderId: number }
  | { type: 'pack.add'; spot: number; item: Item }
  | { type: 'pack.take.cup'; spot: number; slot: number }
  | { type: 'pack.take.cone'; spot: number }
  | { type: 'pack.remove'; spot: number; index: number }
  | { type: 'pack.close'; spot: number };

export const GOOD_FILL = 0.8;
/** 이보다 적게 따른 컵은 다른 음료로 바꿔 채울 수 있어요 */
export const SPLASH_FILL = 0.06;
/** 이 이상(넘치기 전)에서 멈추면 PERFECT */
export const PERFECT_FILL = 0.93;

export function createCounter(bal: Balance = BALANCE, cupSlots = bal.counter.cupSlots, bags = bal.counter.bags): CounterState {
  return { pos: [], posChannel: 'dine', posErrorUntil: 0, cups: Array(cupSlots).fill(null), cone: null, packs: Array(bags).fill(null) };
}

function clone(s: CounterState): CounterState {
  return {
    ...s,
    pos: s.pos.map((e) => ({ ...e })),
    cups: s.cups.map((c) => (c ? { ...c } : null)),
    cone: s.cone ? { ...s.cone } : null,
    packs: s.packs.map((p) => (p ? { orderId: p.orderId, items: [...p.items] } : null)),
  };
}

export function cupKind(c: Cup): string {
  return `drink:${c.flavor}:${c.size}`;
}

/** 셰이크 흔들기: 이 범위에서 멈추면 PERFECT, 넘게 흔들어도 완성은 그대로 */
export const SHAKE_PERFECT: [number, number] = [1, 1.25];
export const SHAKE_MAX = 1.6;

export function dessertReady(c: CounterState['cone']): boolean {
  return !!c && c.done && (c.kind === 'cone' || !!c.syrup) && (c.kind !== 'shake' || (c.shake ?? 0) >= 1);
}

export function dessertKind(c: NonNullable<CounterState['cone']>): string {
  return c.kind === 'cone' ? 'dessert:cone' : `dessert:${c.kind}:${c.syrup}`;
}

export function cupReady(c: Cup | null): boolean {
  return !!c && c.lid;
}

function fail(s: CounterState, error: string): StationResult<CounterState> {
  return { state: s, ok: false, ops: [], error, sfx: 'error' };
}

export interface CounterResult extends StationResult<CounterState> {
  /** 넘쳐서 버렸음 */
  spilled?: boolean;
  /** 꽉 맞게 채웠음 */
  perfect?: boolean;
  /** 디스펜서가 뚜껑을 덮어 줌 */
  autoLid?: boolean;
}

export function counterCommand(s: CounterState, cmd: CounterCommand, now: number, bal: Balance = BALANCE): CounterResult {
  const r = counterCommandInner(s, cmd, now, bal);
  // 용기 내용이 바뀌면 주방이 볼 수 있게 공유 상태에 알립니다.
  if (r.ok && cmd.type.startsWith('pack.') && cmd.type !== 'pack.close' && 'spot' in cmd) {
    const p = r.state.packs[cmd.spot];
    if (p) r.ops.push({ type: 'bag.set', orderId: p.orderId, kinds: p.items.map((i) => i.kind) });
  }
  return r;
}

function counterCommandInner(s: CounterState, cmd: CounterCommand, now: number, bal: Balance): CounterResult {
  const next = clone(s);
  const ok = (ops: Op[] = [], extra: Partial<CounterResult> = {}): CounterResult => ({ state: next, ok: true, ops, sfx: 'place', ...extra });
  switch (cmd.type) {
    case 'pos.add': {
      const same = next.pos.find((e) => e.menuId === cmd.entry.menuId && e.set === cmd.entry.set && e.flavor === cmd.entry.flavor && e.mod === cmd.entry.mod);
      if (same) same.qty += cmd.entry.qty;
      else next.pos.push({ ...cmd.entry });
      return ok();
    }
    case 'pos.remove':
      if (!next.pos[cmd.index]) return fail(s, '없는 줄');
      next.pos.splice(cmd.index, 1);
      return ok();
    case 'pos.channel':
      next.posChannel = cmd.channel;
      return ok();
    case 'pos.clear':
      next.pos = [];
      next.posChannel = 'dine';
      return ok([], { sfx: 'ding' });
    case 'pos.reject':
      next.posErrorUntil = now + bal.counter.posErrorSeconds;
      return { state: next, ok: true, ops: [], sfx: 'error' };
    case 'cup.place': {
      const i = next.cups.findIndex((c) => c === null);
      if (i < 0) return fail(s, '컵 자리가 없어요');
      next.cups[i] = { size: cmd.size, flavor: null, fill: 0, lid: false };
      return ok([{ type: 'stock.use', ingredientId: `cup_${cmd.size}`, qty: 1 }]);
    }
    case 'cup.pour': {
      const c = next.cups[cmd.slot];
      if (!c) return fail(s, '컵을 먼저 놓으세요');
      if (c.lid) return fail(s, '이미 뚜껑을 덮었어요');
      // 몇 방울(SPLASH_FILL 미만)은 맛이 정해지지 않은 것으로 봐요
      if (c.flavor && c.flavor !== cmd.flavor && c.fill >= SPLASH_FILL) return fail(s, '다른 음료가 섞여요');
      c.flavor = cmd.flavor;
      c.fill += cmd.dt / (c.size === 'M' ? bal.counter.fillM : bal.counter.fillL);
      return ok([], { sfx: undefined });
    }
    case 'cup.release': {
      const c = next.cups[cmd.slot];
      if (!c) return fail(s, '컵이 없어요');
      if (c.fill > 1) {
        next.cups[cmd.slot] = null;
        return ok([{ type: 'stat.waste', ingredientId: `cup_${c.size}`, qty: 1 }], { spilled: true, sfx: 'trash' });
      }
      const perfect = c.fill >= PERFECT_FILL;
      if (perfect && next.autoLid) {
        c.lid = true;
        return ok([], { perfect, autoLid: true, sfx: 'ding' });
      }
      return ok([], { perfect, sfx: undefined });
    }
    case 'cup.lid': {
      const c = next.cups[cmd.slot];
      if (!c || !c.flavor) return fail(s, '음료를 먼저 채우세요');
      if (c.lid) return fail(s, '이미 덮었어요');
      if (c.fill < GOOD_FILL) return fail(s, '덜 찼어요');
      c.lid = true;
      return ok([], { sfx: 'ding' });
    }
    case 'cup.trash': {
      const c = next.cups[cmd.slot];
      if (!c) return fail(s, '컵이 없어요');
      next.cups[cmd.slot] = null;
      return ok([{ type: 'stat.waste', ingredientId: `cup_${c.size}`, qty: 1 }], { sfx: 'trash' });
    }
    case 'cone.take': {
      if (next.cone) return fail(s, '디저트 자리가 차 있어요');
      const kind = cmd.kind ?? 'cone';
      next.cone = { kind, fill: 0, done: false, syrup: null };
      return ok([{ type: 'stock.use', ingredientId: kind, qty: 1 }]);
    }
    case 'cone.syrup':
      if (!next.cone || next.cone.kind === 'cone' || !next.cone.done) return fail(s, '컵을 먼저 채우세요');
      if (next.cone.syrup) return fail(s, '이미 시럽을 뿌렸어요');
      next.cone.syrup = cmd.flavor;
      return ok([], { sfx: 'ding' });
    case 'cone.shake': {
      const c = next.cone;
      if (!c || c.kind !== 'shake' || !c.done || !c.syrup) return fail(s, '셰이크 컵을 채우고 맛을 고른 뒤 흔들어요');
      const before = c.shake ?? 0;
      c.shake = Math.min(SHAKE_MAX, Math.max(before, cmd.amount));
      if (!cmd.end) return ok([], { sfx: undefined });
      const [lo, hi] = SHAKE_PERFECT;
      return ok([], { perfect: c.shake >= lo && c.shake <= hi, sfx: c.shake >= 1 ? 'ding' : undefined });
    }
    case 'cone.pour':
      if (!next.cone || next.cone.done) return fail(s, '콘을 먼저 드세요');
      next.cone.fill += cmd.dt / bal.counter.coneSeconds;
      return ok([], { sfx: undefined });
    case 'cone.release': {
      const c = next.cone;
      if (!c || c.done) return fail(s, '콘이 없어요');
      if (c.fill > 1) {
        next.cone = null;
        return ok([{ type: 'stat.waste', ingredientId: c.kind, qty: 1 }], { spilled: true, sfx: 'trash' });
      }
      if (c.fill >= bal.counter.coneMin) {
        c.done = true;
        return ok([], { perfect: c.fill >= 0.93, sfx: 'ding' });
      }
      return ok([], { sfx: undefined });
    }
    case 'pack.open': {
      if (next.packs.some((p) => p?.orderId === cmd.orderId)) return fail(s, '이미 열린 주문이에요');
      if (next.packs[cmd.spot]) return fail(s, '포장 자리가 차 있어요');
      next.packs[cmd.spot] = { orderId: cmd.orderId, items: [] };
      return ok();
    }
    case 'pack.add': {
      const p = next.packs[cmd.spot];
      if (!p) return fail(s, '먼저 주문표를 눌러 용기를 놓으세요');
      p.items.push(cmd.item);
      return ok();
    }
    case 'pack.take.cup': {
      const p = next.packs[cmd.spot];
      const c = next.cups[cmd.slot];
      if (!p) return fail(s, '먼저 주문표를 눌러 용기를 놓으세요');
      if (!cupReady(c)) return fail(s, '뚜껑을 덮은 음료만 담아요');
      p.items.push({ id: -1, kind: cupKind(c!), fresh: false, defect: false });
      next.cups[cmd.slot] = null;
      return ok();
    }
    case 'pack.take.cone': {
      const p = next.packs[cmd.spot];
      if (!p) return fail(s, '먼저 주문표를 눌러 용기를 놓으세요');
      if (!dessertReady(next.cone)) return fail(s, next.cone && next.cone.kind !== 'cone' && next.cone.done ? (next.cone.syrup ? '좌우로 흔들어 섞어요' : '맛을 골라 주세요') : '디저트가 아직이에요');
      p.items.push({ id: -1, kind: dessertKind(next.cone!), fresh: false, defect: false });
      next.cone = null;
      return ok();
    }
    case 'pack.remove': {
      const p = next.packs[cmd.spot];
      if (!p || !p.items[cmd.index]) return fail(s, '없어요');
      p.items.splice(cmd.index, 1);
      return ok();
    }
    case 'pack.close': {
      const p = next.packs[cmd.spot];
      if (!p) return fail(s, '용기가 없어요');
      if (p.items.length === 0) return fail(s, '비어 있어요');
      next.packs[cmd.spot] = null;
      return ok([{ type: 'order.handover', orderId: p.orderId, items: p.items }], { sfx: 'wrap' });
    }
  }
}

/**
 * 전달대를 쓸어 담을 때 실제로 집을 품목 목록. 쓸고 지나간 종류마다
 * 이 용기의 주문에 아직 빠진 개수만큼(전달대에 있는 만큼만) 담습니다.
 */
export function passPlan(
  swept: string[],
  packed: { kind: string }[],
  order: { lines: { kind: string; qty: number }[] },
  pass: { kind: string }[],
): string[] {
  const need = new Map<string, number>();
  for (const l of order.lines) need.set(l.kind, (need.get(l.kind) ?? 0) + l.qty);
  for (const it of packed) if (need.has(it.kind)) need.set(it.kind, need.get(it.kind)! - 1);
  const out: string[] = [];
  for (const k of new Set(swept)) {
    const n = Math.min(need.get(k) ?? 0, pass.filter((p) => p.kind === k).length);
    for (let i = 0; i < n; i++) out.push(k);
  }
  return out;
}
