import { describe, expect, it } from 'vitest';
import { Host } from '../src/shared/host';
import { createCounter } from '../src/stations/counter';
import { deliveryHint, packMissing } from '../src/ui/coach';

function openHost(): Host {
  const h = new Host({ seed: 3 });
  h.addPlayer('p1', '나', 'counter');
  h.startDay(2);
  h.apply('p1', { type: 'ready', on: true });
  return h;
}

describe('배달 첫 안내', () => {
  it('주문표 → 완성 봉투 → 선반 → 기사님 순서로 짚어 줘요', () => {
    const h = openHost();
    const c = createCounter();
    expect(deliveryHint(c, h.state)).toBeNull();
    h.spawnArrival('deliv');
    const o = Object.values(h.state.orders).find((x) => x.channel === 'deliv')!;
    expect(deliveryHint(c, h.state)?.sel).toBe(`[data-act="open:${o.id}"]`);
    c.packs[0] = { orderId: o.id, items: [] };
    expect(deliveryHint(c, h.state)).toBeNull();
    c.packs[0].items = o.lines.flatMap((l) => Array.from({ length: l.qty }, () => ({ id: -1, kind: l.kind, fresh: false, defect: false })));
    expect(packMissing(c.packs[0].items, o)).toEqual([]);
    expect(deliveryHint(c, h.state)?.sel).toBe('[data-src="pack:0"]');
    const saved = h.state.drivers;
    h.state.drivers = [{ id: 7, orderId: o.id, arrivedAt: h.state.time }];
    expect(deliveryHint(c, h.state)?.text).toContain('기사님께 바로');
    h.state.drivers = saved;
    c.packs[0] = null;
    h.state.drivers = h.state.drivers.map((d) => ({ ...d, arrivedAt: h.state.time + 60 }));
    h.state.deliveryShelf.push({ orderId: o.id } as never);
    expect(deliveryHint(c, h.state)?.sel).toBe('.bag-on-shelf');
    h.state.drivers = [{ id: 9, orderId: o.id, arrivedAt: h.state.time }];
    expect(deliveryHint(c, h.state)?.sel).toBe(`[data-src="bag:${o.id}"]`);
  });
});

describe('waitingPatties (보드: 기다리는 패티)', () => {
  it('부족한 버거에 필요한데 보관함에 없는 패티만, 많이 필요한 순으로', async () => {
    const { waitingPatties } = await import('../src/ui/coach');
    const h = new Host({ seed: 3, mode: 'ai' });
    const s = h.state;
    s.orders = {
      1: { id: 1, state: 'open', channel: 'dine', lines: [{ kind: 'burger:classic', qty: 2 }, { kind: 'burger:chicken', qty: 1 }] } as never,
    };
    s.pass = [];
    s.bags = {};
    s.phu = [{ type: 'patty_chicken', patties: [{ enteredAt: 0 }] }, { type: null, patties: [] }];
    expect(waitingPatties(s)).toEqual([{ type: 'patty_beef', need: 2 }]);
    s.phu[1] = { type: 'patty_beef', patties: [{ enteredAt: 0 }] };
    expect(waitingPatties(s)).toEqual([]);
  });
});

describe('보드 코치: 주문이 없을 때', () => {
  it('번이 두 개 미만이면 미리 굽자고 하고, 충분하면 조용하다', async () => {
    const { boardHint } = await import('../src/ui/coach');
    const { createBoard } = await import('../src/stations/board');
    const h = new Host({ seed: 3, mode: 'ai' });
    h.addPlayer('p', '나', 'board');
    h.startDay(1);
    h.state.orders = {};
    const b = createBoard();
    b.rack = 0;
    expect(boardHint(b, h.state, h.state.time)?.sel).toBe('.toaster-body');
    b.rack = 2;
    expect(boardHint(b, h.state, h.state.time)).toBeNull();
  });
});
