import { BALANCE, type Balance, type BurgerDef } from '../data';
import type { Op } from '../shared/ops';
import { identifyBurger } from './identify';
import type { StationResult } from './types';

export interface Layer { ing: string; enteredAt?: number }

export interface BoardState {
  /** 토스터 구멍별 완료 시각(null = 빈 구멍) */
  toaster: (number | null)[];
  /** 받침에 대기 중인 구운 번 */
  rack: number;
  spots: Layer[][];
  selected: number;
  bins: Record<string, number>;
  /** 보충 중 조작 잠김 종료 시각 */
  lockUntil: number;
  lockBin: string | null;
  /** 불량 판정 대기 */
  defect: { spot: number; kind: string } | null;
}

export type BoardCommand =
  | { type: 'toaster.load' }
  | { type: 'spot.select'; spot: number }
  | { type: 'bun.place' }
  | { type: 'add'; ingredient: string }
  | { type: 'patty.add'; pattyType: string; enteredAt: number }
  | { type: 'undo' }
  | { type: 'crown' }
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
}

export const PATTY_TYPES = ['patty_beef', 'patty_big', 'patty_chicken', 'patty_shrimp'];

export function createBoard(bal: Balance = BALANCE, toasterSlots = bal.board.toasterSlots): BoardState {
  return {
    toaster: Array(toasterSlots).fill(null),
    rack: 0,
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
    case 'spot.select': {
      if (cmd.spot < 0 || cmd.spot >= s.spots.length) return fail('작업대 없음');
      s.selected = cmd.spot;
      return { state: s, ok: true, ops };
    }
    case 'bun.place': {
      if (spot.length > 0) return fail('작업대가 비어 있지 않음');
      if (s.rack <= 0) return fail('구운 번이 없음');
      s.rack--;
      spot.push({ ing: 'bun_bottom' });
      return { state: s, ok: true, ops, sfx: 'place' };
    }
    case 'add': {
      if (!canAddLayer(s0, now)) return fail(spot.length === 0 ? '번을 먼저 놓으세요' : '이미 덮었음');
      const bin = cmd.ingredient;
      if (!(bin in s.bins)) return fail('모르는 재료');
      if (s.bins[bin] <= 0) return fail('재료통이 비었음 — 보충하세요');
      s.bins[bin]--;
      spot.push({ ing: bin });
      ops.push({ type: 'stock.use', ingredientId: bin, qty: 1 });
      return { state: s, ok: true, ops, sfx: 'place' };
    }
    case 'patty.add': {
      if (!canAddLayer(s0, now)) return fail('패티를 올릴 수 없음');
      spot.push({ ing: cmd.pattyType, enteredAt: cmd.enteredAt });
      return { state: s, ok: true, ops, sfx: 'place' };
    }
    case 'undo': {
      if (!top) return fail('되돌릴 것이 없음');
      if (top.ing === 'bun_bottom') {
        if (s.rack >= bal.board.rackMax) return fail('받침이 가득 참');
        s.rack++;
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
      spot.push({ ing: 'bun_top' });
      return { state: s, ok: true, ops, sfx: 'place' };
    }
    case 'wrap': {
      if (!top || top.ing !== 'bun_top') return fail('위 번을 먼저 덮으세요');
      const id = identifyBurger(spot.map((l) => l.ing), ctx.selling);
      if (!id.exact) {
        s.defect = { spot: s.selected, kind: id.kind };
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
      ops.push({ type: 'pass.put', kind: s.defect.kind, fresh: isFreshBurger(sp, now, bal), defect: true });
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
