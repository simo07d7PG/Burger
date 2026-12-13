import { BALANCE, type Balance, type BurgerDef } from '../data';
import type { Op } from '../shared/ops';
import { identifyBurger } from './identify';
import type { StationResult } from './types';

/** dx: 도마 가운데에서 벗어난 거리(px). 놓는 위치가 아래층과 많이 어긋나면 떨어집니다. */
export interface Layer { ing: string; enteredAt?: number; dx?: number }

export interface BoardState {
  /** 토스터 구멍별 완료 시각(null = 빈 구멍) */
  toaster: (number | null)[];
  /** 받침에 대기 중인 구운 번 */
  rack: number;
  /** 받침에 올라온 시각(토스트 타이밍 판정용) */
  rackAt: number[];
  spots: Layer[][];
  selected: number;
  bins: Record<string, number>;
  /** 보충 중 조작 잠김 종료 시각 */
  lockUntil: number;
  lockBin: string | null;
  /** 불량 판정 대기 */
  /** unordered: 레시피는 맞지만 지금 아무 주문에도 없는 버거(예: 실수로 양파가 더 들어감) */
  defect: { spot: number; kind: string; unordered?: boolean } | null;
}

export type BoardCommand =
  | { type: 'toaster.load' }
  /** 레버를 끝까지 내리면 빈 칸을 한 번에 채웁니다(번이 있는 만큼) */
  | { type: 'toaster.fill' }
  | { type: 'spot.select'; spot: number }
  | { type: 'bun.place' }
  | { type: 'add'; ingredient: string; dx?: number }
  | { type: 'patty.add'; pattyType: string; enteredAt: number; dx?: number }
  | { type: 'undo' }
  | { type: 'crown'; dx?: number }
  | { type: 'wrap' }
  | { type: 'defect.send' }
  | { type: 'defect.trash' }
  | { type: 'spot.trash' }
  | { type: 'restock'; bin: string };

export interface BoardCtx {
  now: number;
  selling: BurgerDef[];
  bal?: Balance;
  toasterSlots?: number;
  /** 사람 화면 전용: 지금 보드가 더 만들어야 하는 버거 종류. 주어지면 주문에 없는 버거를 내기 전에 묻습니다. */
  needed?: Set<string>;
}

export const PATTY_TYPES = ['patty_beef', 'patty_big', 'patty_chicken', 'patty_shrimp'];

export function createBoard(bal: Balance = BALANCE, toasterSlots = bal.board.toasterSlots): BoardState {
  return {
    toaster: Array(toasterSlots).fill(null),
    rack: 0,
    rackAt: [],
    spots: Array.from({ length: bal.board.spots }, () => []),
    selected: 0,
    bins: { ...bal.board.bins },
    lockUntil: 0,
    lockBin: null,
    defect: null,
  };
}

function clone(s: BoardState): BoardState {
  return {
    ...s,
    toaster: [...s.toaster],
    rackAt: [...s.rackAt],
    spots: s.spots.map((sp) => sp.map((l) => ({ ...l }))),
    bins: { ...s.bins },
    defect: s.defect ? { ...s.defect } : null,
  };
}

/** 토스터 완료 → 받침 이동, 보충 잠금 해제 */
export function updateBoard(s: BoardState, now: number, bal: Balance = BALANCE): BoardState {
  let changed = false;
  const next = clone(s);
  for (let i = 0; i < next.toaster.length; i++) {
    const t = next.toaster[i];
    if (t !== null && now >= t && next.rack < bal.board.rackMax) {
      next.toaster[i] = null;
      next.rack++;
      next.rackAt.push(Math.max(t, now - 0.1));
      changed = true;
    }
  }
  if (next.lockBin && now >= next.lockUntil) {
    next.lockBin = null;
    changed = true;
  }
  return changed ? next : s;
}

export function isLocked(s: BoardState, now: number): boolean {
  return now < s.lockUntil;
}

/** 지금 고른 작업대에 재료를 올릴 수 있는지(패티를 PHU에서 꺼내기 전에 확인) */
export function canAddLayer(s: BoardState, now: number): boolean {
  const sp = s.spots[s.selected];
  return !isLocked(s, now) && !s.defect && sp.length > 0 && sp[sp.length - 1].ing !== 'bun_top';
}

/** 아래층과 어긋난 거리가 한도를 넘으면 떨어집니다. */
export function isSpill(stack: Layer[], dx: number, bal: Balance = BALANCE): boolean {
  const below = stack[stack.length - 1];
  return Math.abs(dx - (below?.dx ?? 0)) > bal.board.spillOffset;
}

/** 모든 층이 바로 아래층과 거의 어긋나지 않았는지 */
export function isPerfect(stack: Layer[], bal: Balance = BALANCE): boolean {
  return stack.every((l, i) => i === 0 || Math.abs((l.dx ?? 0) - (stack[i - 1].dx ?? 0)) <= bal.board.perfectOffset);
}

export function isFreshBurger(stack: Layer[], now: number, bal: Balance = BALANCE): boolean {
  const patties = stack.filter((l) => PATTY_TYPES.includes(l.ing));
  return patties.length > 0 && patties.every((p) => p.enteredAt !== undefined && now - p.enteredAt <= bal.phu.freshSeconds);
}

export function boardCommand(s0: BoardState, cmd: BoardCommand, ctx: BoardCtx): StationResult<BoardState> {
  const bal = ctx.bal ?? BALANCE;
  const now = ctx.now;
  const fail = (error: string): StationResult<BoardState> => ({ state: s0, ok: false, ops: [], error, sfx: 'error' });

  if (isLocked(s0, now)) return fail('보충 중');
  if (s0.defect && cmd.type !== 'defect.send' && cmd.type !== 'defect.trash') return fail('불량 버거를 먼저 처리하세요');

  const s = clone(s0);
  const ops: Op[] = [];
  const spot = s.spots[s.selected];
  const top = spot[spot.length - 1];

  switch (cmd.type) {
    case 'toaster.load': {
      const free = s.toaster.findIndex((t) => t === null);
      if (free < 0) return fail('토스터가 가득 참');
      if (s.bins.bun <= 0) return fail('번이 없음');
      s.bins.bun--;
      s.toaster[free] = now + bal.board.toastSeconds;
      ops.push({ type: 'stock.use', ingredientId: 'bun', qty: 1 });
      return { state: s, ok: true, ops, sfx: 'place' };
    }
    case 'toaster.fill': {
      const free = s.toaster.filter((t) => t === null).length;
      if (free === 0) return fail('토스터가 가득 참');
      const n = Math.min(free, s.bins.bun);
      if (n <= 0) return fail('번이 없음');
      for (let k = 0; k < n; k++) s.toaster[s.toaster.findIndex((t) => t === null)] = now + bal.board.toastSeconds;
      s.bins.bun -= n;
      ops.push({ type: 'stock.use', ingredientId: 'bun', qty: n });
      return { state: s, ok: true, ops, sfx: 'place' };
    }
    case 'spot.select': {
      if (cmd.spot < 0 || cmd.spot >= s.spots.length) return fail('작업대 없음');
      s.selected = cmd.spot;
      return { state: s, ok: true, ops };
    }
    case 'bun.place': {
      if (spot.length > 0) return fail('작업대가 비어 있지 않음');
      if (s.rack <= 0) return fail('구운 번이 없음');
      s.rack--;
      s.rackAt.shift();
      spot.push({ ing: 'bun_bottom' });
      return { state: s, ok: true, ops, sfx: 'place' };
    }
    case 'add': {
      if (!canAddLayer(s0, now)) return fail(spot.length === 0 ? '번을 먼저 놓으세요' : '이미 덮었음');
      const bin = cmd.ingredient;
      if (!(bin in s.bins)) return fail('모르는 재료');
      if (s.bins[bin] <= 0) return fail('재료통이 비었음 — 보충하세요');
      s.bins[bin]--;
      ops.push({ type: 'stock.use', ingredientId: bin, qty: 1 });
      const dx = cmd.dx ?? 0;
      if (isSpill(spot, dx, bal)) {
        ops.push({ type: 'stat.waste', ingredientId: bin, qty: 1 });
        return { state: s, ok: true, ops, sfx: 'trash', spilled: true };
      }
      spot.push({ ing: bin, dx });
      return { state: s, ok: true, ops, sfx: 'place' };
    }
    case 'patty.add': {
      if (!canAddLayer(s0, now)) return fail('패티를 올릴 수 없음');
      const dx = cmd.dx ?? 0;
      if (isSpill(spot, dx, bal)) {
        ops.push({ type: 'stat.waste', ingredientId: cmd.pattyType, qty: 1 });
        return { state: s, ok: true, ops, sfx: 'trash', spilled: true };
      }
      spot.push({ ing: cmd.pattyType, enteredAt: cmd.enteredAt, dx });
      return { state: s, ok: true, ops, sfx: 'place' };
    }
    case 'undo': {
      if (!top) return fail('되돌릴 것이 없음');
      if (top.ing === 'bun_bottom') {
        if (s.rack >= bal.board.rackMax) return fail('받침이 가득 참');
        s.rack++;
        s.rackAt.unshift(now);
      } else if (PATTY_TYPES.includes(top.ing)) {
        ops.push({ type: 'phu.return', pattyType: top.ing, enteredAt: top.enteredAt ?? now });
      } else if (top.ing !== 'bun_top') {
        s.bins[top.ing]++;
        ops.push({ type: 'stock.use', ingredientId: top.ing, qty: -1 });
      }
      spot.pop();
      return { state: s, ok: true, ops, sfx: 'place' };
    }
    case 'crown': {
      if (!top) return fail('번을 먼저 놓으세요');
      if (top.ing === 'bun_top') return fail('이미 덮었음');
      const dx = cmd.dx ?? 0;
      if (isSpill(spot, dx, bal)) return { state: s0, ok: false, ops: [], error: '뚜껑이 미끄러졌어요', sfx: 'error', spilled: true };
      spot.push({ ing: 'bun_top', dx });
      return { state: s, ok: true, ops, sfx: 'wrap', perfect: isPerfect(spot, bal) };
    }
    case 'wrap': {
      if (!top || top.ing !== 'bun_top') return fail('위 번을 먼저 덮으세요');
      const id = identifyBurger(spot.map((l) => l.ing), ctx.selling);
      if (!id.exact) {
        s.defect = { spot: s.selected, kind: id.kind };
        return { state: s, ok: true, ops, sfx: 'error' };
      }
      if (ctx.needed && !ctx.needed.has(id.kind) && ctx.needed.size > 0) {
        s.defect = { spot: s.selected, kind: id.kind, unordered: true };
        return { state: s, ok: true, ops, sfx: 'error' };
      }
      ops.push({ type: 'stock.use', ingredientId: 'wrap', qty: 1 });
      ops.push({ type: 'pass.put', kind: id.kind, fresh: isFreshBurger(spot, now, bal), defect: false });
      s.spots[s.selected] = [];
      return { state: s, ok: true, ops, sfx: 'wrap' };
    }
    case 'defect.send': {
      if (!s.defect) return fail('불량 없음');
      const sp = s.spots[s.defect.spot];
      ops.push({ type: 'stock.use', ingredientId: 'wrap', qty: 1 });
      ops.push({ type: 'pass.put', kind: s.defect.kind, fresh: isFreshBurger(sp, now, bal), defect: !s.defect.unordered });
      s.spots[s.defect.spot] = [];
      s.defect = null;
      return { state: s, ok: true, ops, sfx: 'wrap' };
    }
    case 'defect.trash': {
      if (!s.defect) return fail('불량 없음');
      ops.push({ type: 'stat.waste', ingredientId: 'burger', qty: 1 });
      s.spots[s.defect.spot] = [];
      s.defect = null;
      return { state: s, ok: true, ops, sfx: 'trash' };
    }
    case 'spot.trash': {
      if (spot.length === 0) return fail('비어 있음');
      ops.push({ type: 'stat.waste', ingredientId: 'burger', qty: 1 });
      s.spots[s.selected] = [];
      return { state: s, ok: true, ops, sfx: 'trash' };
    }
    case 'restock': {
      const cap = (bal.board.bins as Record<string, number>)[cmd.bin];
      if (cap === undefined) return fail('모르는 재료통');
      if (s.bins[cmd.bin] >= cap) return fail('이미 가득 참');
      s.bins[cmd.bin] = cap;
      s.lockUntil = now + bal.board.restockSeconds;
      s.lockBin = cmd.bin;
      return { state: s, ok: true, ops, sfx: 'ding' };
    }
  }
}
