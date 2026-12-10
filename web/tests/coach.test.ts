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
    c.packs[0] = null;
    h.state.drivers = h.state.drivers.map((d) => ({ ...d, arrivedAt: h.state.time + 60 }));
    h.state.deliveryShelf.push({ orderId: o.id } as never);
    expect(deliveryHint(c, h.state)?.sel).toBe('.bag-on-shelf');
    h.state.drivers = [{ id: 9, orderId: o.id, arrivedAt: h.state.time }];
    expect(deliveryHint(c, h.state)?.sel).toBe(`[data-src="bag:${o.id}"]`);
  });
});
