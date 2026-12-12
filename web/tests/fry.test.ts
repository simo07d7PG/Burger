import { describe, expect, it } from 'vitest';
import { BALANCE } from '../src/data';
import { binAmount, createFry, fryCommand, shakeDue, updateFry, type FryCommand, type FryState } from '../src/stations/fry';

function run(s: FryState, cmd: FryCommand, now: number) {
  const r = fryCommand(s, cmd, now);
  return r;
}

describe('fry station', () => {
  it('broiler: lane gap, cook time, pan, stall when pan full', () => {
    let s = createFry();
    let r = run(s, { type: 'broiler.load', lane: 0, patty: 'patty_beef' }, 0);
    expect(r.ok).toBe(true);
    expect(r.ops[0]).toMatchObject({ type: 'stock.use', ingredientId: 'patty_beef' });
    s = r.state;
    expect(run(s, { type: 'broiler.load', lane: 0, patty: 'patty_beef' }, 2).ok).toBe(false);
    expect(run(s, { type: 'broiler.load', lane: 0, patty: 'patty_chicken' }, 10).ok).toBe(false);
    s = updateFry(s, 39).state;
    expect(s.pan.length).toBe(0);
    s = updateFry(s, 40).state;
    expect(s.pan.map((p) => p.type)).toEqual(['patty_beef']);
    // 팬을 가득 채우면 벨트가 멈춤
    s = { ...s, pan: Array(BALANCE.broiler.exitTray).fill({ type: 'patty_big', at: 0 }) };
    s = run(s, { type: 'broiler.load', lane: 1, patty: 'patty_beef' }, 50).state;
    s = updateFry(s, 90).state;
    s = updateFry(s, 100).state;
    expect(s.lanes[1].length).toBe(1);
    expect(s.lanes[1][0].doneAt).toBeCloseTo(100);
  });

  it('pan.move moves up to room of one type', () => {
    let s = createFry();
    s = { ...s, pan: [{ type: 'patty_beef', at: 0 }, { type: 'patty_big', at: 0 }, { type: 'patty_beef', at: 0 }] };
    const r = run(s, { type: 'pan.move', patty: 'patty_beef', room: 1 }, 1);
    expect(r.ops).toEqual([{ type: 'phu.put', pattyType: 'patty_beef', count: 1 }]);
    expect(r.state.pan.map((p) => p.type)).toEqual(['patty_big', 'patty_beef']);
    expect(run(s, { type: 'pan.move', patty: 'patty_beef', room: 0 }, 1).ok).toBe(false);
  });

  it('fries: load, shake window, miss penalty, burn', () => {
    let s = createFry();
    for (let i = 0; i < 4; i++) s = run(s, { type: 'basket.add', basket: 0, item: 'fries' }, 0).state;
    expect(run(s, { type: 'basket.add', basket: 0, item: 'fries' }, 0).ok).toBe(false);
    expect(run(s, { type: 'basket.add', basket: 0, item: 'nugget' }, 0).ok).toBe(false);
    s = run(s, { type: 'basket.drop', basket: 0 }, 0).state;
    expect(shakeDue(s.baskets[0], 14)).toBe(false);
    expect(shakeDue(s.baskets[0], 16)).toBe(true);
    // 놓치면 5초 늘어남
    s = updateFry(s, 21).state;
    expect(s.baskets[0].shake).toBe('missed');
    expect(s.baskets[0].doneAt).toBe(35);
    expect(run(s, { type: 'basket.lift', basket: 0, to: 'bin' }, 33).ok).toBe(false);
    const burnt = updateFry(s, 46);
    expect(burnt.burnt).toEqual([0]);
    expect(burnt.ops[0]).toMatchObject({ type: 'stat.waste', qty: 4 });
  });

  it('fries: lift to bin, salt, scoop with freshness and overfill', () => {
    let s = createFry();
    for (let i = 0; i < 2; i++) s = run(s, { type: 'basket.add', basket: 1, item: 'fries' }, 0).state;
    s = run(s, { type: 'basket.drop', basket: 1 }, 0).state;
    s = run(s, { type: 'basket.shake', basket: 1 }, 16).state;
    expect(run(s, { type: 'basket.lift', basket: 1, to: 'tray' }, 30).ok).toBe(false);
    s = run(s, { type: 'basket.lift', basket: 1, to: 'bin' }, 30).state;
    expect(binAmount(s)).toBe(2);
    expect(run(s, { type: 'scoop', size: 'M', fill: 1 }, 31).error).toContain('소금');
    s = run(s, { type: 'salt' }, 31).state;
    expect(run(s, { type: 'scoop', size: 'M', fill: 0.5 }, 31).ok).toBe(false);
    const r = run(s, { type: 'scoop', size: 'M', fill: 1.1 }, 40);
    expect(r.ops[0]).toEqual({ type: 'pass.put', kind: 'fries:M', fresh: true, defect: false });
    s = r.state;
    const over = run(s, { type: 'scoop', size: 'S', fill: 2 }, 200);
    expect(over.ops[0]).toMatchObject({ kind: 'fries:S', fresh: false });
    expect(binAmount(over.state)).toBeCloseTo(0);
    expect(run(over.state, { type: 'scoop', size: 'S', fill: 1 }, 200).ok).toBe(false);
  });

  it('fries drained over the bin (crisp) stay fresh longer; skipping it has no penalty', () => {
    const cook = (crisp: boolean) => {
      let s = createFry();
      for (let i = 0; i < 2; i++) s = run(s, { type: 'basket.add', basket: 0, item: 'fries' }, 0).state;
      s = run(s, { type: 'basket.drop', basket: 0 }, 0).state;
      s = run(s, { type: 'basket.shake', basket: 0 }, 16).state;
      s = run(s, { type: 'basket.lift', basket: 0, to: 'bin', ...(crisp ? { crisp } : {}) }, 30).state;
      return run(s, { type: 'salt' }, 30).state;
    };
    const f = BALANCE.fryer.freshSeconds;
    const t = 30 + f + 5; // 보통은 식었지만 털어 낸 감자는 아직 바삭
    expect(run(cook(false), { type: 'scoop', size: 'S', fill: 1 }, t).ops[0]).toMatchObject({ fresh: false });
    expect(run(cook(true), { type: 'scoop', size: 'S', fill: 1 }, t).ops[0]).toMatchObject({ fresh: true });
    expect(run(cook(true), { type: 'scoop', size: 'S', fill: 1 }, 30 + f * BALANCE.fryer.crispMult + 1).ops[0]).toMatchObject({ fresh: false });
    // 털지 않아도 정상 시간 안에는 그대로 신선
    expect(run(cook(false), { type: 'scoop', size: 'S', fill: 1 }, 30 + f - 1).ops[0]).toMatchObject({ fresh: true });
  });

  it('sides go to tray and fried patties need PHU room', () => {
    let s = createFry();
    s = run(s, { type: 'basket.add', basket: 0, item: 'nugget' }, 0).state;
    s = run(s, { type: 'basket.drop', basket: 0 }, 0).state;
    s = run(s, { type: 'basket.lift', basket: 0, to: 'tray' }, 35).state;
    const r = run(s, { type: 'side.send', side: 'nugget' }, 36);
    expect(r.ops[0]).toMatchObject({ type: 'pass.put', kind: 'side:nugget' });
    s = run(s, { type: 'basket.add', basket: 2, item: 'patty_chicken' }, 0).state;
    s = run(s, { type: 'basket.add', basket: 2, item: 'patty_chicken' }, 0).state;
    s = run(s, { type: 'basket.drop', basket: 2 }, 0).state;
    expect(run(s, { type: 'basket.lift', basket: 2, to: 'phu', room: 1 }, 40).ok).toBe(false);
    expect(run(s, { type: 'basket.lift', basket: 2, to: 'phu', room: 4 }, 40).ops[0]).toEqual({ type: 'phu.put', pattyType: 'patty_chicken', count: 2 });
  });

  it('restock locks and refills', () => {
    let s = createFry();
    s = { ...s, freezer: { ...s.freezer, fries: 0 } };
    expect(run(s, { type: 'basket.add', basket: 0, item: 'fries' }, 0).ok).toBe(false);
    s = run(s, { type: 'restock', bin: 'fries' }, 0).state;
    expect(run(s, { type: 'salt' }, 1).error).toContain('채우는');
    s = updateFry(s, 3).state;
    expect(s.freezer.fries).toBe(8);
  });
});

describe('sideSendPlan (사이드 받침 쓸어 보내기)', () => {
  it('쓸고 지나간 종류마다 부족한 만큼, 최소 1개, 받침에 있는 만큼만 보낸다', async () => {
    const { sideSendPlan } = await import('../src/stations/fry');
    const tray = { nugget: [1, 2, 3], onionring: [1], cheesestick: [] };
    expect(sideSendPlan(['nugget', 'onionring', 'cheesestick'], tray, { 'side:nugget': 2, 'side:onionring': 3 })).toEqual(['nugget', 'nugget', 'onionring']);
    expect(sideSendPlan(['nugget', 'nugget'], tray, {})).toEqual(['nugget']);
    expect(sideSendPlan(['nugget'], tray, { 'side:nugget': 9 })).toEqual(['nugget', 'nugget', 'nugget']);
  });
});

describe('출구 팬 쓸어 옮기기(81라운드)', () => {
  it('훑은 종류마다 pan.move를 이어 하면 자리가 있는 만큼 모두 보관함으로', () => {
    let s = createFry();
    s.pan = [{ type: 'patty_beef', at: 0 }, { type: 'patty_beef', at: 0 }, { type: 'patty_big', at: 0 }];
    const ops: unknown[] = [];
    for (const t of ['patty_beef', 'patty_big']) {
      const r = fryCommand(s, { type: 'pan.move', patty: t, room: 3 }, 0);
      expect(r.ok).toBe(true);
      ops.push(...r.ops);
      s = r.state;
    }
    expect(s.pan).toEqual([]);
    expect(ops).toEqual([{ type: 'phu.put', pattyType: 'patty_beef', count: 2 }, { type: 'phu.put', pattyType: 'patty_big', count: 1 }]);
  });
});

describe('굽는 중 패티 도착 시각', async () => {
  const { cookEta, sameEta, createFry, fryCommand } = await import('../src/stations/fry');
  it('레인·바스켓에서 가장 이른 완성 시각을 종류별로', () => {
    let f = createFry();
    f = fryCommand(f, { type: 'broiler.load', lane: 0, patty: 'patty_beef' }, 0).state;
    const eta = cookEta(f);
    expect(eta.patty_beef).toBeGreaterThan(0);
    expect(Object.keys(eta)).toEqual(['patty_beef']);
    expect(sameEta(eta, { ...eta })).toBe(true);
    expect(sameEta({}, eta)).toBe(false);
  });
});
