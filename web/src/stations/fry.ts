import { BALANCE, type Balance } from '../data';
import type { Op } from '../shared/ops';
import type { StationResult } from './types';

/**
 * 프라이 작업대 규칙(4.2절). (state, command) → state + 공유 요청. DOM 없음.
 * 브로일러 → 출구 팬 → 패티 보관함, 프라이어 바스켓 → 감자튀김 통 / 사이드 받침 / 패티 보관함.
 */

export type FryItem = keyof Balance['fryer']['items'];
export type Size = 'S' | 'M' | 'L';

export interface Basket {
  item: FryItem | null;
  qty: number;
  state: 'empty' | 'loading' | 'cooking';
  start: number;
  doneAt: number;
  shake: 'none' | 'done' | 'missed';
}

export interface FryState {
  freezer: Record<string, number>;
  lockUntil: number;
  lockBin: string | null;
  /** 레인별 벨트 위 패티(완료 시각 순) */
  lanes: { type: string; doneAt: number }[][];
  laneLast: number[];
  pan: { type: string; at: number }[];
  baskets: Basket[];
  /** 감자튀김 통: 부은 시각별 남은 인분 */
  bin: { amount: number; at: number; crisp?: boolean }[];
  salted: boolean;
  /** 사이드 받침: 종류별 들어온 시각 */
  tray: Record<string, number[]>;
  lastUpdate: number;
}

export type FryCommand =
  | { type: 'broiler.load'; lane: number; patty: string }
  | { type: 'pan.move'; patty: string; room: number }
  | { type: 'basket.add'; basket: number; item: FryItem }
  | { type: 'basket.drop'; basket: number }
  | { type: 'basket.shake'; basket: number }
  | { type: 'basket.lift'; basket: number; to: 'bin' | 'tray' | 'phu'; room?: number; /** 통 위에서 탈탈 털어 기름을 뺌(감자튀김이 더 오래 바삭) */ crisp?: boolean }
  | { type: 'salt' }
  | { type: 'scoop'; size: Size; fill: number }
  | { type: 'side.send'; side: string }
  | { type: 'restock'; bin: string };

export const BROIL_TYPES = ['patty_beef', 'patty_big'];

/** 브로일러 굽는 시간 */
export function broilerSeconds(_s: { lanes: unknown[] }, bal: Balance = BALANCE): number {
  return bal.broiler.seconds;
}

export function createFry(bal: Balance = BALANCE, lanes = bal.broiler.lanes, baskets = bal.fryer.baskets): FryState {
  return {
    freezer: { ...bal.freezer.bins },
    lockUntil: 0,
    lockBin: null,
    lanes: Array.from({ length: lanes }, () => []),
    laneLast: Array(lanes).fill(-99),
    pan: [],
    baskets: Array.from({ length: baskets }, () => emptyBasket()),
    bin: [],
    salted: true,
    tray: {},
    lastUpdate: -1,
  };
}

function emptyBasket(): Basket {
  return { item: null, qty: 0, state: 'empty', start: 0, doneAt: 0, shake: 'none' };
}

function clone(s: FryState): FryState {
  return {
    ...s,
    freezer: { ...s.freezer },
    lanes: s.lanes.map((l) => l.map((p) => ({ ...p }))),
    laneLast: [...s.laneLast],
    pan: s.pan.map((p) => ({ ...p })),
    baskets: s.baskets.map((b) => ({ ...b })),
    bin: s.bin.map((b) => ({ ...b })),
    tray: Object.fromEntries(Object.entries(s.tray).map(([k, v]) => [k, [...v]])),
  };
}

export function itemDef(item: string, bal: Balance = BALANCE): { max: number; seconds: number; to: 'bin' | 'tray' | 'phu' } | null {
  const items = bal.fryer.items as unknown as Record<string, { max: number; seconds: number; to: 'bin' | 'tray' | 'phu' }>;
  return items[item] ?? null;
}

export function binAmount(s: FryState): number {
  return s.bin.reduce((a, b) => a + b.amount, 0);
}

/** 흔들기 알림이 떠 있는지 */
export function shakeDue(b: Basket, now: number, bal: Balance = BALANCE): boolean {
  if (b.state !== 'cooking' || b.item !== 'fries' || b.shake !== 'none') return false;
  const t = now - b.start;
  return t >= bal.fryer.shakeAt && t < bal.fryer.shakeAt + bal.fryer.shakeWindow;
}

export function isLocked(s: FryState, now: number): boolean {
  return now < s.lockUntil;
}

export interface FryUpdate { state: FryState; ops: Op[]; burnt: number[] }

/** 벨트 진행, 흔들기 놓침, 과조리 폐기 */
export function updateFry(s: FryState, now: number, bal: Balance = BALANCE): FryUpdate {
  const next = clone(s);
  const ops: Op[] = [];
  const burnt: number[] = [];
  const dt = s.lastUpdate < 0 ? 0 : Math.max(0, now - s.lastUpdate);
  next.lastUpdate = now;
  if (next.lockBin && now >= next.lockUntil) {
    next.freezer[next.lockBin] = (bal.freezer.bins as Record<string, number>)[next.lockBin];
    next.lockBin = null;
  }
  // 브로일러: 출구 팬이 가득 차면 벨트가 멈춥니다(완료 시각이 뒤로 밀림).
  for (const lane of next.lanes) {
    while (lane.length && now >= lane[0].doneAt && next.pan.length < bal.broiler.exitTray) {
      next.pan.push({ type: lane.shift()!.type, at: now });
    }
    if (lane.length && now >= lane[0].doneAt && next.pan.length >= bal.broiler.exitTray) {
      const shift = Math.min(dt, now - lane[0].doneAt);
      for (const p of lane) p.doneAt += shift;
    }
  }
  next.baskets.forEach((b, i) => {
    if (b.state !== 'cooking') return;
    if (b.item === 'fries' && b.shake === 'none' && now - b.start >= bal.fryer.shakeAt + bal.fryer.shakeWindow) {
      b.shake = 'missed';
      b.doneAt += bal.fryer.shakePenalty;
    }
    if (now > b.doneAt + bal.fryer.grace) {
      ops.push({ type: 'stat.waste', ingredientId: b.item!, qty: b.qty, burnt: true });
      burnt.push(i);
      next.baskets[i] = emptyBasket();
    }
  });
  return { state: next, ops, burnt };
}

function fail(s: FryState, error: string): StationResult<FryState> {
  return { state: s, ok: false, ops: [], error, sfx: 'error' };
}

export function fryCommand(s: FryState, cmd: FryCommand, now: number, bal: Balance = BALANCE): StationResult<FryState> {
  if (cmd.type !== 'restock' && isLocked(s, now)) return fail(s, '냉동고 채우는 중이에요');
  const next = clone(s);
  switch (cmd.type) {
    case 'broiler.load': {
      if (!BROIL_TYPES.includes(cmd.patty)) return fail(s, '브로일러엔 비프·빅 패티만 넣어요');
      if (!next.lanes[cmd.lane]) return fail(s, '없는 레인');
      if ((next.freezer[cmd.patty] ?? 0) <= 0) return fail(s, '냉동고가 비었어요');
      if (now - next.laneLast[cmd.lane] < bal.broiler.laneGap) return fail(s, '앞 패티와 너무 붙었어요');
      next.freezer[cmd.patty]--;
      next.laneLast[cmd.lane] = now;
      next.lanes[cmd.lane].push({ type: cmd.patty, doneAt: now + broilerSeconds(next, bal) });
      return { state: next, ok: true, ops: [{ type: 'stock.use', ingredientId: cmd.patty, qty: 1 }], sfx: 'place' };
    }
    case 'pan.move': {
      const n = Math.min(cmd.room, next.pan.filter((p) => p.type === cmd.patty).length);
      if (n <= 0) return fail(s, cmd.room <= 0 ? '보관함에 자리가 없어요' : '팬에 그 패티가 없어요');
      let left = n;
      next.pan = next.pan.filter((p) => !(p.type === cmd.patty && left-- > 0));
      return { state: next, ok: true, ops: [{ type: 'phu.put', pattyType: cmd.patty, count: n }], sfx: 'place' };
    }
    case 'basket.add': {
      const b = next.baskets[cmd.basket];
      const def = itemDef(cmd.item, bal);
      if (!b || !def) return fail(s, '못 넣어요');
      if (b.state === 'cooking') return fail(s, '이미 튀기는 중이에요');
      if (b.state === 'loading' && b.item !== cmd.item) return fail(s, '한 바스켓엔 한 종류만');
      if (b.qty >= def.max) return fail(s, '바스켓이 가득 찼어요');
      if ((next.freezer[cmd.item] ?? 0) <= 0) return fail(s, '냉동고가 비었어요');
      next.freezer[cmd.item]--;
      b.item = cmd.item;
      b.qty++;
      b.state = 'loading';
      return { state: next, ok: true, ops: [{ type: 'stock.use', ingredientId: cmd.item, qty: 1 }], sfx: 'place' };
    }
    case 'basket.drop': {
      const b = next.baskets[cmd.basket];
      if (!b || b.state !== 'loading') return fail(s, '먼저 바스켓에 재료를 담으세요');
      const def = itemDef(b.item!, bal)!;
      b.state = 'cooking';
      b.start = now;
      b.doneAt = now + def.seconds;
      b.shake = 'none';
      return { state: next, ok: true, ops: [], sfx: 'place' };
    }
    case 'basket.shake': {
      const b = next.baskets[cmd.basket];
      if (!b || !shakeDue(b, now, bal)) return fail(s, '지금은 흔들 때가 아니에요');
      b.shake = 'done';
      return { state: next, ok: true, ops: [], sfx: 'ding' };
    }
    case 'basket.lift': {
      const b = next.baskets[cmd.basket];
      if (!b || b.state !== 'cooking') return fail(s, '튀기는 바스켓이 아니에요');
      if (now < b.doneAt) return fail(s, '아직 덜 익었어요');
      const def = itemDef(b.item!, bal)!;
      if (def.to !== cmd.to) return fail(s, def.to === 'bin' ? '감자튀김 통에 부어요' : def.to === 'tray' ? '받침대에 부어요' : '패티 보관함으로 옮겨요');
      const ops: Op[] = [];
      if (cmd.to === 'bin') {
        if (binAmount(next) + b.qty > bal.fryer.binCapacity + 1e-9) return fail(s, '감자튀김 통이 넘쳐요');
        next.bin.push({ amount: b.qty, at: now, ...(cmd.crisp ? { crisp: true } : {}) });
        next.salted = false;
      } else if (cmd.to === 'tray') {
        (next.tray[b.item!] ??= []).push(...Array(b.qty).fill(now));
      } else {
        if ((cmd.room ?? 0) < b.qty) return fail(s, '보관함에 자리가 없어요');
        ops.push({ type: 'phu.put', pattyType: b.item!, count: b.qty });
      }
      next.baskets[cmd.basket] = emptyBasket();
      return { state: next, ok: true, ops, sfx: 'wrap' };
    }
    case 'salt':
      if (next.salted) return fail(s, '이미 소금을 쳤어요');
      if (next.bin.length === 0) return fail(s, '통이 비었어요');
      next.salted = true;
      return { state: next, ok: true, ops: [], sfx: 'ding' };
    case 'scoop': {
      const sc = bal.fryer.scoop[cmd.size];
      if (!next.salted) return fail(s, '소금부터 쳐 주세요');
      if (cmd.fill < 1) return fail(s, '덜 담겼어요');
      const over = cmd.fill > bal.fryer.overfill;
      const want = sc.portion + (over ? bal.fryer.overfillWaste : 0);
      if (binAmount(next) + 1e-9 < sc.portion) return fail(s, '감자튀김이 모자라요');
      let left = Math.min(want, binAmount(next));
      let fresh = true;
      while (left > 1e-9 && next.bin.length) {
        const head = next.bin[0];
        if (now - head.at > bal.fryer.freshSeconds * (head.crisp ? bal.fryer.crispMult : 1)) fresh = false;
        const take = Math.min(left, head.amount);
        head.amount -= take;
        left -= take;
        if (head.amount <= 1e-9) next.bin.shift();
      }
      return { state: next, ok: true, ops: [{ type: 'pass.put', kind: `fries:${cmd.size}`, fresh, defect: false }], sfx: 'wrap' };
    }
    case 'side.send': {
      const list = next.tray[cmd.side];
      if (!list?.length) return fail(s, '받침대에 없어요');
      list.shift();
      return { state: next, ok: true, ops: [{ type: 'pass.put', kind: `side:${cmd.side}`, fresh: false, defect: false }], sfx: 'wrap' };
    }
    case 'restock': {
      const cap = (bal.freezer.bins as Record<string, number>)[cmd.bin];
      if (cap === undefined) return fail(s, '모르는 칸');
      if (isLocked(s, now)) return fail(s, '이미 채우는 중이에요');
      if (next.freezer[cmd.bin] >= cap) return fail(s, '이미 가득해요');
      next.lockUntil = now + bal.freezer.restockSeconds;
      next.lockBin = cmd.bin;
      return { state: next, ok: true, ops: [], sfx: 'place' };
    }
  }
}

/**
 * 사이드 받침을 쓸어 슈트로 보낼 때 실제로 보낼 목록. 쓸고 지나간 종류마다
 * 지금 부족한 개수만큼(최소 1개, 받침에 있는 만큼만) 보냅니다.
 */
export function sideSendPlan(swept: string[], tray: Record<string, unknown[]>, short: Record<string, number>): string[] {
  const out: string[] = [];
  for (const k of new Set(swept)) {
    const have = tray[k]?.length ?? 0;
    const n = Math.min(have, Math.max(1, short[`side:${k}`] ?? 0));
    for (let i = 0; i < n; i++) out.push(k);
  }
  return out;
}

/** 굽는 중인 패티가 다 익는 가장 이른 시각(종류별). 출구 팬·통에 이미 나온 것은 빼요. */
export function cookEta(f: FryState): Record<string, number> {
  const eta: Record<string, number> = {};
  const add = (t: string, at: number) => {
    if (!t.startsWith('patty_')) return;
    if (eta[t] === undefined || at < eta[t]) eta[t] = at;
  };
  for (const lane of f.lanes) for (const p of lane) add(p.type, p.doneAt);
  for (const b of f.baskets) if (b.item && b.state === 'cooking') add(b.item, b.doneAt);
  return eta;
}

/** 두 eta가 같은지(초 단위 반올림) */
export function sameEta(a: Record<string, number> | undefined, b: Record<string, number>): boolean {
  const ka = Object.keys(a ?? {});
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => b[k] !== undefined && Math.round(a![k]) === Math.round(b[k]));
}
