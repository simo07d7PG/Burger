import { describe, expect, it } from 'vitest';
import { counterCommand, createCounter, SHAKE_MAX, type CounterCommand, type CounterState } from '../src/stations/counter';

const run = (s: CounterState, cmd: CounterCommand, now = 0) => counterCommand(s, cmd, now);

describe('counter station', () => {
  it('POS merges identical entries and clears', () => {
    let s = createCounter();
    s = run(s, { type: 'pos.add', entry: { menuId: 'burger:cheese', set: 'set', flavor: 'cola', qty: 1 } }).state;
    s = run(s, { type: 'pos.add', entry: { menuId: 'burger:cheese', set: 'set', flavor: 'cola', qty: 1 } }).state;
    s = run(s, { type: 'pos.add', entry: { menuId: 'burger:cheese', set: 'none', mod: '-pickle', qty: 1 } }).state;
    expect(s.pos.map((e) => e.qty)).toEqual([2, 1]);
    s = run(s, { type: 'pos.remove', index: 0 }).state;
    expect(s.pos.length).toBe(1);
    s = run(s, { type: 'pos.reject' }, 10).state;
    expect(s.posErrorUntil).toBe(12);
    expect(run(s, { type: 'pos.clear' }).state.pos).toEqual([]);
  });

  it('drink: 지나가다 몇 방울 묻은 컵은 다른 음료로 채울 수 있어요', () => {
    let s = run(createCounter(), { type: 'cup.place', size: 'M' }).state;
    s = run(s, { type: 'cup.pour', slot: 0, flavor: 'cola', dt: 0.05 }).state;
    const r = run(s, { type: 'cup.pour', slot: 0, flavor: 'cider', dt: 0.5 });
    expect(r.ok).toBe(true);
    expect(r.state.cups[0]?.flavor).toBe('cider');
  });

  it('drink: pour to fill, overflow spills, lid only when full enough', () => {
    let s = createCounter();
    let r = run(s, { type: 'cup.place', size: 'M' });
    expect(r.ops[0]).toMatchObject({ ingredientId: 'cup_M' });
    s = run(r.state, { type: 'cup.place', size: 'L' }).state;
    expect(run(s, { type: 'cup.place', size: 'M' }).ok).toBe(false);
    s = run(s, { type: 'cup.pour', slot: 0, flavor: 'cola', dt: 1.5 }).state;
    expect(run(s, { type: 'cup.pour', slot: 0, flavor: 'cider', dt: 0.1 }).ok).toBe(false);
    expect(run(s, { type: 'cup.lid', slot: 0 }).ok).toBe(false);
    s = run(s, { type: 'cup.pour', slot: 0, flavor: 'cola', dt: 1.4 }).state;
    r = run(s, { type: 'cup.release', slot: 0 });
    expect(r.perfect).toBe(true);
    s = run(r.state, { type: 'cup.lid', slot: 0 }).state;
    expect(s.cups[0]!.lid).toBe(true);
    s = run(s, { type: 'cup.pour', slot: 1, flavor: 'zero', dt: 5 }).state;
    r = run(s, { type: 'cup.release', slot: 1 });
    expect(r.spilled).toBe(true);
    expect(r.state.cups[1]).toBeNull();
    expect(r.ops[0]).toMatchObject({ type: 'stat.waste' });
  });

  it('cone: fill window', () => {
    let s = run(createCounter(), { type: 'cone.take' }).state;
    s = run(s, { type: 'cone.pour', dt: 1 }).state;
    s = run(s, { type: 'cone.release' }).state;
    expect(s.cone!.done).toBe(false);
    s = run(s, { type: 'cone.pour', dt: 1.2 }).state;
    s = run(s, { type: 'cone.release' }).state;
    expect(s.cone!.done).toBe(true);
    let t = run(createCounter(), { type: 'cone.take' }).state;
    t = run(t, { type: 'cone.pour', dt: 3 }).state;
    expect(run(t, { type: 'cone.release' }).state.cone).toBeNull();
  });

  it('sundae needs syrup', () => {
    let s = run(createCounter(), { type: 'cone.take', kind: 'sundae' }).state;
    s = run(s, { type: 'cone.pour', dt: 2.4 }).state;
    s = run(s, { type: 'cone.release' }).state;
    s = run(s, { type: 'pack.open', spot: 0, orderId: 1 }).state;
    expect(run(s, { type: 'pack.take.cone', spot: 0 }).ok).toBe(false);
    s = run(s, { type: 'cone.syrup', flavor: 'choco' }).state;
    s = run(s, { type: 'pack.take.cone', spot: 0 }).state;
    expect(s.packs[0]!.items[0].kind).toBe('dessert:sundae:choco');
  });

  it('dispenser upgrade auto-lids a cup released in the gold band only', () => {
    let s: CounterState = { ...createCounter(), autoLid: true };
    s = run(s, { type: 'cup.place', size: 'M' }).state;
    s = run(s, { type: 'cup.pour', slot: 0, flavor: 'cola', dt: 3 * 0.95 }).state;
    const r = counterCommand(s, { type: 'cup.release', slot: 0 }, 0);
    expect(r.autoLid).toBe(true);
    expect(r.state.cups[0]!.lid).toBe(true);
    let t: CounterState = { ...createCounter(), autoLid: true };
    t = run(t, { type: 'cup.place', size: 'M' }).state;
    t = run(t, { type: 'cup.pour', slot: 0, flavor: 'cola', dt: 3 * 0.85 }).state;
    t = run(t, { type: 'cup.release', slot: 0 }).state;
    expect(t.cups[0]!.lid).toBe(false);
  });

  it('milkshake: pour, flavor, then shake until the meter fills (PERFECT band)', () => {
    let s = run(createCounter(), { type: 'cone.take', kind: 'shake' }).state;
    s = run(s, { type: 'cone.pour', dt: 2.4 }).state;
    s = run(s, { type: 'cone.release' }).state;
    expect(run(s, { type: 'cone.shake', amount: 0.5 }).ok).toBe(false); // 맛 먼저
    s = run(s, { type: 'cone.syrup', flavor: 'straw' }).state;
    s = run(s, { type: 'pack.open', spot: 0, orderId: 1 }).state;
    s = run(s, { type: 'cone.shake', amount: 0.6, end: true }).state;
    expect(run(s, { type: 'pack.take.cone', spot: 0 }).ok).toBe(false); // 덜 흔듦
    const r = counterCommand(s, { type: 'cone.shake', amount: 1.1, end: true }, 0);
    expect(r.ok && r.perfect).toBe(true);
    const over = counterCommand(r.state, { type: 'cone.shake', amount: 9, end: true }, 0);
    expect(over.state.cone!.shake).toBe(SHAKE_MAX);
    expect(over.perfect).toBe(false);
    s = run(over.state, { type: 'pack.take.cone', spot: 0 }).state;
    expect(s.packs[0]!.items[0].kind).toBe('dessert:shake:straw');
  });

  it('packing and handover', () => {
    let s = createCounter();
    expect(run(s, { type: 'pack.add', spot: 0, item: { id: 1, kind: 'burger:classic', fresh: true, defect: false } }).ok).toBe(false);
    s = run(s, { type: 'pack.open', spot: 0, orderId: 7 }).state;
    expect(run(s, { type: 'pack.open', spot: 1, orderId: 7 }).ok).toBe(false);
    s = run(s, { type: 'pack.add', spot: 0, item: { id: 1, kind: 'burger:classic', fresh: true, defect: false } }).state;
    s = run(s, { type: 'cup.place', size: 'M' }).state;
    s = run(s, { type: 'cup.pour', slot: 0, flavor: 'cola', dt: 2.8 }).state;
    expect(run(s, { type: 'pack.take.cup', spot: 0, slot: 0 }).ok).toBe(false);
    s = run(s, { type: 'cup.lid', slot: 0 }).state;
    s = run(s, { type: 'pack.take.cup', spot: 0, slot: 0 }).state;
    const r = run(s, { type: 'pack.close', spot: 0 });
    expect(r.ops[0]).toMatchObject({ type: 'order.handover', orderId: 7 });
    expect((r.ops[0] as { items: { kind: string }[] }).items.map((i) => i.kind)).toEqual(['burger:classic', 'drink:cola:M']);
    expect(r.state.packs[0]).toBeNull();
  });
});

describe('passPlan (전달대 쓸어 담기)', () => {
  it('쓸고 지나간 종류마다 빠진 개수만큼, 전달대에 있는 만큼만 담는다', async () => {
    const { passPlan } = await import('../src/stations/counter');
    const order = { lines: [{ kind: 'burger:cheese', qty: 2 }, { kind: 'fries:M', qty: 1 }, { kind: 'nuggets', qty: 1 }] };
    const pass = [{ kind: 'burger:cheese' }, { kind: 'burger:cheese' }, { kind: 'burger:cheese' }, { kind: 'fries:M' }, { kind: 'burger:big' }];
    expect(passPlan(['burger:cheese', 'fries:M', 'burger:big', 'nuggets'], [], order, pass)).toEqual(['burger:cheese', 'burger:cheese', 'fries:M']);
    expect(passPlan(['burger:cheese', 'fries:M'], [{ kind: 'burger:cheese' }], order, pass)).toEqual(['burger:cheese', 'fries:M']);
    expect(passPlan(['burger:cheese', 'burger:cheese'], [{ kind: 'burger:cheese' }, { kind: 'burger:cheese' }], order, pass)).toEqual([]);
  });
});
