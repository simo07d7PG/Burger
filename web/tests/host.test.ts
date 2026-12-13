import { recommendShop } from '../src/shared/economy';
import { describe, expect, it } from 'vitest';
import { BALANCE, EVENTS } from '../src/data';
import { Host } from '../src/shared/host';
import { StubBots } from '../src/bots/stub';
import { settle, emptyStats } from '../src/shared/economy';

function openHost(seed = 1): Host {
  const h = new Host({ seed });
  h.addPlayer('p1', '나', 'board');
  h.startDay(1);
  h.apply('p1', { type: 'ready', on: true });
  expect(h.state.phase).toBe('open');
  return h;
}
const run = (h: Host, seconds: number, extra?: (dt: number) => void) => {
  for (let i = 0; i < seconds * 10; i++) {
    h.update(0.1);
    extra?.(0.1);
  }
};

describe('호스트', () => {
  it('오픈 준비 30초 뒤 영업 시작', () => {
    const h = new Host();
    h.addPlayer('p1', '나', 'board');
    h.startDay(1);
    run(h, BALANCE.phase.prepSeconds - 1);
    expect(h.state.phase).toBe('prep');
    run(h, 1.5);
    expect(h.state.phase).toBe('open');
  });

  it('손님이 오고, 75초 안에 결제 안 되면 떠나며 평점 −0.03', () => {
    const h = openHost();
    h.spawnArrival('dine');
    expect(h.state.line.length).toBe(1);
    const before = h.state.rating;
    run(h, BALANCE.line.patience + 0.5);
    expect(h.state.dayStats.customersLeft).toBeGreaterThanOrEqual(1);
    expect(h.state.dayStats.lostLeft).toBeGreaterThan(0);
    expect(h.state.rating).toBeLessThan(before);
  });

  it('POS 입력이 맞으면 주문 생성, 틀리면 거절', () => {
    const h = openHost();
    h.spawnArrival('take');
    const c = h.state.line[0];
    expect(h.apply('p1', { type: 'order.submit', customerId: c.id, entries: [], channel: 'take' }).ok).toBe(false);
    const r = h.apply('p1', { type: 'order.submit', customerId: c.id, entries: c.request, channel: 'take' });
    expect(r.ok).toBe(true);
    expect(r.data).toBe(101);
    expect(h.state.orders[101].state).toBe('open');
  });

  it('SOS 150초 초과 시 실패, 평점 −0.10', () => {
    const h = openHost();
    h.spawnArrival('dine');
    const c = h.state.line[0];
    h.apply('p1', { type: 'order.submit', customerId: c.id, entries: c.request, channel: 'dine' });
    const before = h.state.rating;
    run(h, BALANCE.sos.limit + 0.5);
    expect(h.state.orders[101].state).toBe('failed');
    expect(h.state.dayStats.ordersFailed).toBe(1);
    expect(h.state.dayStats.lostFailed).toBe(h.state.orders[101].price);
    expect(h.state.rating).toBeLessThanOrEqual(before - 0.1 + 1e-9);
  });

  it('PHU: 칸 배정, 여러 칸, 오래된 것부터 꺼내기', () => {
    const h = openHost();
    expect(h.apply('fry', { type: 'phu.put', pattyType: 'patty_beef', count: 5 }).data).toBe(5);
    expect(h.state.phu[0]).toMatchObject({ type: 'patty_beef' });
    expect(h.state.phu[0].patties.length).toBe(4);
    expect(h.state.phu[1].patties.length).toBe(1);
    run(h, 10);
    h.apply('fry', { type: 'phu.put', pattyType: 'patty_big', count: 4 });
    while (h.state.phu.some((p) => p.type === null)) h.apply('fry', { type: 'phu.put', pattyType: 'patty_shrimp', count: 4 });
    // 칸이 다 차면 더 못 넣음
    expect(h.apply('fry', { type: 'phu.put', pattyType: 'patty_chicken', count: 1 }).ok).toBe(false);
    const first = h.apply('p1', { type: 'phu.take', pattyType: 'patty_beef' });
    expect(first.data).toBeCloseTo(0, 0);
    // 빈 칸은 풀림
    for (let i = 0; i < 4; i++) h.apply('p1', { type: 'phu.take', pattyType: 'patty_beef' });
    expect(h.state.phu.filter((p) => p.type === null).length).toBe(2);
    expect(h.apply('p1', { type: 'phu.take', pattyType: 'patty_beef' }).ok).toBe(false);
  });

  it('스텁 세 개로 하루가 끝까지 돌아 정산에 도달', () => {
    const h = openHost(99);
    const stubs = new StubBots(h);
    stubs.enabled = { board: true, fry: true, counter: true };
    run(h, BALANCE.phase.openSeconds + 300, (dt) => stubs.tick(dt));
    expect(['settlement', 'gameover']).toContain(h.state.phase);
    const st = h.state.lastSettlement!;
    expect(st.stats.ordersDone).toBeGreaterThan(10);
    expect(st.stats.ordersFailed).toBe(0);
    expect(st.net).toBe(st.revenue + st.tips + st.freshBonus - st.ingredientCost - st.fixedCost);
  });
});

describe('정산', () => {
  it('7.1절 식과 게임 오버', () => {
    const stats = { ...emptyStats(3), revenue: 300000, tips: 10000, freshBonus: 5000, ingredientCost: 90000 };
    const r = settle(1, 100000, 3.1, stats, 230000);
    expect(r.net).toBe(-5000);
    expect(r.moneyAfter).toBe(95000);
    const bad = settle(2, 10000, 3, { ...stats, revenue: 100000 }, 300000);
    expect(bad.moneyAfter).toBeLessThan(0);
  });
  it('자금이 0 미만이면 게임 오버 단계', () => {
    const h = openHost();
    h.state.money = -1_000_000;
    h.state.clock = BALANCE.phase.openSeconds;
    run(h, 0.2);
    expect(h.state.phase).toBe('gameover');
  });
});

describe('패티 보관 시간', () => {
  it('보관 시간을 넘긴 패티는 폐기', () => {
    const h = openHost();
    h.apply('fry', { type: 'phu.put', pattyType: 'patty_beef', count: 2 });
    run(h, BALANCE.phu.holdSeconds + 0.5);
    expect(h.state.phu.every((p) => p.patties.length === 0 && p.type === null)).toBe(true);
    expect(h.state.dayStats.wasted).toBeGreaterThanOrEqual(2);
  });

  it('상점: 정산 중에만, 자금 안에서, 최대 수량까지', () => {
    const h = openHost();
    expect(h.apply('p1', { type: 'shop.buy', id: 'kiosk' }).ok).toBe(false);
    h.state.phase = 'settlement';
    h.state.money = 100000;
    expect(h.apply('p1', { type: 'shop.buy', id: 'kiosk' }).ok).toBe(true);
    expect(h.state.money).toBe(40000);
    expect(h.apply('p1', { type: 'shop.buy', id: 'kiosk' }).error).toBe('owned');
    expect(h.apply('p1', { type: 'shop.buy', id: 'broilerLane' }).error).toBe('money');
    expect(h.apply('p1', { type: 'shop.buy', id: 'side:onionring' }).ok).toBe(true);
    expect(h.state.owned.menus).toContain('side:onionring');
    h.state.money = 200000;
    expect(h.apply('p1', { type: 'shop.buy', id: 'phuSlot' }).ok).toBe(true);
    expect(h.apply('p1', { type: 'shop.buy', id: 'phuSlot' }).ok).toBe(true);
    expect(h.apply('p1', { type: 'shop.buy', id: 'phuSlot' }).ok).toBe(false);
    h.startDay(2);
    expect(h.state.phu.length).toBe(BALANCE.phu.slots + 2);
  });

  it('키오스크: 일부 손님은 줄 없이 바로 주문, 주방이 밀리면 줄을 섬', () => {
    const h = openHost(4);
    h.state.owned.upgrades.kiosk = 1;
    for (let i = 0; i < 40; i++) h.spawnArrival('dine');
    const orders = Object.keys(h.state.orders).length;
    expect(orders).toBeGreaterThan(0);
    // 열린 주문이 kioskMaxOpen개가 되면 더는 키오스크 주문을 받지 않아요.
    expect(orders).toBe(BALANCE.line.kioskMaxOpen);
    expect(h.state.line.length).toBe(BALANCE.line.max);
  });
});

describe('특별 손님과 이벤트', () => {
  const open = (day = 2, seed = 5) => {
    const h = new Host({ seed, mode: 'ai' });
    h.addPlayer('p', '나', 'counter');
    h.startDay(day);
    h.apply('p', { type: 'ready', on: true });
    return h;
  };

  it('1일 차는 이벤트가 없고 2일 차부터 하나씩 정해진다', () => {
    expect(open(1).state.event).toBeNull();
    expect(open(2).state.event).toBeTruthy();
  });

  it('급한 손님은 줄에서 더 빨리 떠난다', () => {
    const h = open();
    h.state.nextCustomerAt = 1e9;
    h.spawnArrival('dine', 'rush');
    h.spawnArrival('dine');
    const limit = BALANCE.line.patience * 0.6;
    for (let t = 0; t < limit + 1; t += 0.1) h.update(0.1);
    expect(h.state.line.length).toBe(1);
    expect(h.state.line[0].kind).toBeUndefined();
  });

  it('어린이 손님은 작은 주문(버거 하나·감자 S·소프트콘)이고 더 오래 기다린다', () => {
    const h = open(3);
    h.state.nextCustomerAt = 1e9;
    h.spawnArrival('dine', 'kid');
    h.spawnArrival('dine');
    const c = h.state.line[0];
    expect(c.kind).toBe('kid');
    expect(c.request.map((e) => e.menuId).slice(1)).toEqual(['fries:S', 'dessert:cone']);
    expect(c.request[0].menuId.startsWith('burger:')).toBe(true);
    for (let t = 0; t < BALANCE.line.patience + 1; t += 0.1) h.update(0.1);
    expect(h.state.line.length).toBe(1);
    expect(h.state.line[0].kind).toBe('kid');
  });

  it('단골은 첫 방문 주문이 늘 먹던 것이 되고, 다음 방문부터 같은 주문을 하며 저장에도 남는다', () => {
    const h = open(3);
    h.state.nextCustomerAt = 1e9;
    h.state.owned.upgrades = {};
    h.spawnArrival('dine', 'regular');
    const first = h.state.line[0];
    expect(first.kind).toBe('regular');
    expect(first.usual).toBeUndefined();
    expect(h.state.regular).toEqual(first.request);
    h.spawnArrival('take', 'regular');
    const second = h.state.line[1];
    expect(second.usual).toBe(true);
    expect(second.request).toEqual(first.request);
    // 저장·불러오기 뒤에도 유지
    h.state.phase = 'settlement';
    h.state.lastSettlement = { day: 3 } as never;
    const save = h.saveData()!;
    expect(save.regular).toEqual(first.request);
    h.loadSave(save);
    expect(h.state.regular).toEqual(first.request);
  });

  it('평론가 주문을 빠르고 정확하게 내면 평점이 더 오르고, 실패하면 더 내려간다', () => {
    const h = open();
    h.state.nextCustomerAt = 1e9;
    h.state.event = null;
    h.spawnArrival('dine', 'critic');
    const c = h.state.line[0];
    expect(c.kind).toBe('critic');
    h.apply('p', { type: 'order.submit', customerId: c.id, entries: c.request, channel: 'dine' });
    const o = Object.values(h.state.orders)[0];
    expect(o.kind).toBe('critic');
    const items = o.lines.flatMap((l) => Array.from({ length: l.qty }, (_, i) => ({ id: i, kind: l.kind, fresh: false, defect: false })));
    const before = h.state.rating;
    const r = h.apply('p', { type: 'order.handover', orderId: o.id, items });
    const base = BALANCE.rating.green;
    expect(h.state.rating - before).toBeCloseTo(Math.min(base + 0.15, BALANCE.rating.max - before), 5);
    void r;
  });

  it('인플루언서에게 완벽한 쟁반을 내면 친구들이 줄을 서고, 아니면 그대로다', () => {
    for (const perfect of [true, false]) {
      const h = open();
      h.state.nextCustomerAt = 1e9;
      h.state.event = null;
      h.spawnArrival('dine', 'influencer');
      const c = h.state.line[0];
      expect(c.kind).toBe('influencer');
      h.apply('p', { type: 'order.submit', customerId: c.id, entries: c.request, channel: 'dine' });
      const o = Object.values(h.state.orders)[0];
      const items = o.lines.flatMap((l) => Array.from({ length: l.qty }, (_, i) => ({ id: i, kind: l.kind, fresh: perfect, defect: false })));
      if (!perfect) items.pop();
      const before = h.state.line.length;
      const r = h.apply('p', { type: 'order.handover', orderId: o.id, items });
      expect(!!(r.data as { perfect?: boolean }).perfect).toBe(perfect);
      expect(h.state.line.length - before).toBe(perfect ? EVENTS.customers.influencer.friends : 0);
    }
  });

  it('재료 특가 날에는 재료비가 20% 싸다', () => {
    const h = open();
    h.state.event = 'sale';
    h.apply('p', { type: 'stock.use', ingredientId: 'cheese', qty: 10 });
    expect(h.state.dayStats.ingredientCost).toBeCloseTo(250 * 10 * 0.8);
  });
});

describe('패티 보관 시간', () => {
  it('보관 시간이 지나면 버리고 phu.expired 이벤트를 보내요', () => {
    const h = new Host({ seed: 1 });
    h.addPlayer('p1', '나', 'board');
    h.startDay(1);
    h.apply('p1', { type: 'ready', on: true });
    const ev: string[] = [];
    const exp: unknown[] = [];
    h.on((e) => {
      ev.push(e.type);
      if (e.type === 'phu.expired') exp.push(e);
    });
    h.state.phu[1] = { type: 'patty_beef', patties: [{ enteredAt: h.state.time }] } as never;
    run(h, BALANCE.phu.holdSeconds + 1);
    expect(h.state.phu[1].patties.length).toBe(0);
    expect(ev).toContain('phu.expired');
    // 화면이 어느 트레이에서 떨어지는지 그릴 수 있게 트레이 번호도 함께 보내요
    expect(exp).toContainEqual({ type: 'phu.expired', pattyType: 'patty_beef', n: 1, slot: 1 });
    expect(h.state.dayStats.expired).toBe(1);
  });
});

describe('탄 바스켓 집계', () => {
  it('타서 버린 바스켓은 burnt로 따로 세요', () => {
    const h = new Host({ seed: 1 });
    h.addPlayer('p1', '나', 'fry');
    h.startDay(1);
    h.apply('p1', { type: 'stat.waste', ingredientId: 'fries', qty: 3, burnt: true });
    h.apply('p1', { type: 'stat.waste', ingredientId: 'fries', qty: 1 });
    expect(h.state.dayStats.wasted).toBe(4);
    expect(h.state.dayStats.burnt).toBe(1);
    expect(h.state.dayStats.burntWaste).toBe(3);
  });
});

describe('혼자 고정비', () => {
  it('×0.3이고 날마다 오르는 폭은 30%만', async () => {
    const { fixedCost } = await import('../src/shared/economy');
    expect(fixedCost(1, true, 0.3, 0.3)).toBe(Math.round(230000 * 0.3));
    expect(fixedCost(3, true, 0.3, 0.3)).toBe(Math.round((230000 + 110000 * 0.3) * 0.3));
    expect(fixedCost(3, false, 0.3, 0.3)).toBe(340000);
  });
});

describe('무한 영업 주말 특수', () => {
  it('5일 뒤 3일마다 배달·단체가 늘어나는 주말 특수', async () => {
    const { dayDef } = await import('../src/data');
    expect(dayDef(8).groupMult).toBe(1.25);
    expect(dayDef(8).title).toContain('주말 특수');
    expect(dayDef(8).channels.deliv).toBeGreaterThan(dayDef(7).channels.deliv);
    expect(dayDef(7).groupMult).toBeUndefined();
    expect(dayDef(11).groupMult).toBe(1.25);
  });
});

describe('신메뉴 시식 이벤트', () => {
  it('오늘의 버거가 정해지고, 더 자주 주문되며 하나당 추가 금액을 받는다', async () => {
    const { expandEntries } = await import('../src/shared/orders');
    const { eventDef } = await import('../src/data');
    let h: Host | null = null;
    for (let seed = 1; seed < 400 && !h; seed++) {
      const x = new Host({ seed, mode: 'ai' });
      x.addPlayer('p', 'P', 'board');
      x.startDay(3);
      if (x.state.event === 'tasting') h = x;
    }
    expect(h).not.toBeNull();
    const s = h!.state;
    expect(s.featured).toBeTruthy();
    const ev = eventDef('tasting')!;
    const f = { id: s.featured!, bonus: ev.featuredBonus! };
    const base = expandEntries([{ menuId: s.featured!, set: 'none', qty: 2 }]);
    const withBonus = expandEntries([{ menuId: s.featured!, set: 'none', qty: 2 }], f);
    expect(withBonus.price - base.price).toBe(ev.featuredBonus! * 2);
    const { generateRequest, sellingMenus } = await import('../src/shared/orders');
    const { Rng } = await import('../src/shared/rng');
    const sell = sellingMenus(3, []);
    const count = (feat?: { id: string; mult: number }) => {
      const r = new Rng(7);
      let n = 0;
      for (let i = 0; i < 400; i++) n += generateRequest('dine', sell, r, BALANCE, 0, false, feat).filter((e) => e.menuId === s.featured).length;
      return n;
    };
    expect(count({ id: s.featured!, mult: ev.featuredWeight! })).toBeGreaterThan(count() * 1.3);
    // 다른 날(이벤트 없음)에는 오늘의 버거가 없음
    h!.startDay(1);
    expect(h!.state.featured).toBeNull();
  });
});

describe('개발자 도구 이벤트 고르기', () => {
  it('forceEvent로 이벤트와 오늘의 버거가 바뀐다', () => {
    const h = new Host({ seed: 5, mode: 'ai' });
    h.addPlayer('p', 'P', 'board');
    h.startDay(3);
    h.forceEvent('tasting');
    expect(h.state.event).toBe('tasting');
    expect(h.state.featured).toBeTruthy();
    h.forceEvent(null);
    expect(h.state.event).toBeNull();
    expect(h.state.featured).toBeNull();
  });
});

describe('첫 손님', () => {
  it('문을 열면 몇 초 안에 첫 손님이 온다', () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const h = new Host({ seed, mode: 'ai' });
      h.addPlayer('p', 'P', 'board');
      h.startDay(1);
      h.apply('p', { type: 'ready', on: true });
      expect(h.state.phase).toBe('open');
      expect(h.state.nextCustomerAt).toBeLessThanOrEqual(BALANCE.phase.firstArrivalMax);
    }
  });
});

describe('팀워크', () => {
  it('AI 부탁을 사람이 20초 안에 들어주면 팀워크 + 다음 주문 팁', () => {
    const h = openHost();
    const ev: { kind: string; by: string; tip: number }[] = [];
    h.on((e) => { if (e.type === 'teamwork') ev.push(e); });
    h.apply('ai:board', { type: 'ping', kind: 'patty', need: ['patty_beef'] });
    run(h, 5);
    h.apply('p1', { type: 'phu.put', pattyType: 'patty_big', count: 1 });
    expect(ev).toEqual([]); // 기다리는 종류가 아니면 아님
    h.apply('p1', { type: 'phu.put', pattyType: 'patty_beef', count: 1 });
    expect(ev).toEqual([{ type: 'teamwork', kind: 'patty', asker: 'ai:board', by: 'p1', tip: BALANCE.economy.teamworkTip }]);
    expect(h.state.dayStats.teamwork).toBe(1);
    // 다음 전달 주문에 팁이 얹힘
    h.spawnArrival('take');
    const c = h.state.line[0];
    h.apply('p1', { type: 'order.submit', customerId: c.id, entries: c.request, channel: 'take' });
    const tipsBefore = h.state.dayStats.tips;
    const r = h.apply('p1', { type: 'order.handover', orderId: 101, items: [] });
    expect(r.ok).toBe(true);
    expect(h.state.dayStats.tips - tipsBefore).toBeGreaterThanOrEqual(BALANCE.economy.teamworkTip);
    expect(h.state.teamTip).toBe(0);
  });
  it('늦으면(20초 넘게) 팀워크 없음, AI가 들어주면 돈 없이 알림만', () => {
    const h = openHost();
    const ev: { by: string; tip: number }[] = [];
    h.on((e) => { if (e.type === 'teamwork') ev.push(e); });
    h.apply('ai:counter', { type: 'ping', kind: 'side' });
    run(h, BALANCE.ping.askSeconds + 1);
    h.apply('p1', { type: 'pass.put', kind: 'fries:M', fresh: 1, defect: false } as never);
    expect(ev).toEqual([]);
    h.apply('p1', { type: 'ping', kind: 'burger' });
    h.apply('ai:board', { type: 'pass.put', kind: 'burger:classic', fresh: 1, defect: false } as never);
    expect(ev.map((e) => [e.by, e.tip])).toEqual([['ai:board', 0]]);
    expect(h.state.dayStats.teamwork).toBe(0);
  });
});

describe('상점 추천', () => {
  const st = (money: number, day: number, upgrades: Record<string, number> = {}, menus: string[] = []) => ({ money, day, owned: { menus, upgrades } });
  it('살 수 있는 것 중 가장 빨리 본전을 뽑는 품목', () => {
    expect(recommendShop(st(100000, 1), 5)?.id).toBe('phuSlot');
    expect(recommendShop(st(100000, 2, { phuSlot: 1 }), 5)?.id).toBe('burger:bulgogi');
    expect(recommendShop(st(35000, 2, { phuSlot: 1 }), 5)?.id).toBe('burger:ice');
  });
  it('캠페인 남은 날 안에 본전을 못 뽑으면 추천하지 않음', () => {
    expect(recommendShop(st(80000, 4, { phuSlot: 1 }, ['burger:bulgogi', 'burger:ice', 'burger:bacondeluxe']), 5)).toBeNull();
    expect(recommendShop({ ...st(80000, 4, { phuSlot: 1 }, ['burger:bulgogi', 'burger:ice', 'burger:bacondeluxe']), endless: true }, 5)?.id).toBe('burger:haejang');
  });
});

describe('혼자 하기 상점 추천', () => {
  it('혼자 하기 측정값으로: 보관함 → (남은 날 안에 본전이면) 불고기, 바스켓·포장대는 추천 안 함', async () => {
    const { SHOP_GAIN_SOLO } = await import('../src/shared/economy');
    const st = (money: number, day: number, upgrades: Record<string, number> = {}, menus: string[] = []) => ({ money, day, owned: { menus, upgrades } });
    expect(recommendShop(st(100000, 1), 5, undefined, SHOP_GAIN_SOLO)?.id).toBe('phuSlot');
    expect(recommendShop(st(100000, 2, { phuSlot: 1 }), 5, undefined, SHOP_GAIN_SOLO)).toBeNull();
    expect(recommendShop({ ...st(1e6, 9, { phuSlot: 1 }), endless: true }, 5, undefined, SHOP_GAIN_SOLO)?.id).toBe('burger:bulgogi');
    const all = ['burger:bulgogi', 'burger:bacondeluxe', 'burger:ice', 'burger:haejang', 'side:onionring'];
    expect(recommendShop({ ...st(1e6, 9, { phuSlot: 2, dispenser: 1, broilerLane: 1 }, all), endless: true }, 5, undefined, SHOP_GAIN_SOLO)).toBeNull();
  });
});

describe('내 자리 상점 추천', () => {
  it('보드를 맡으면 불고기 다음 4구 토스터, AI 팀 기준이면 4구 토스터는 캠페인에서 본전이 안 돼 빠짐', async () => {
    const { shopGains } = await import('../src/shared/economy');
    const st = (money: number, day: number, upgrades: Record<string, number> = {}, menus: string[] = []) => ({ money, day, owned: { menus, upgrades } });
    expect(recommendShop(st(100000, 2, { phuSlot: 1 }), 5, undefined, shopGains(false, 'board'))?.id).toBe('burger:bulgogi');
    expect(recommendShop(st(100000, 2, { phuSlot: 1 }, ['burger:bulgogi']), 5, undefined, shopGains(false, 'board'))?.id).toBe('toaster4');
    expect(recommendShop(st(100000, 2, { phuSlot: 1 }, ['burger:bulgogi']), 5)?.id).not.toBe('toaster4');
    expect(recommendShop(st(100000, 1), 5, undefined, shopGains(false, 'fry'))?.id).toBe('phuSlot');
  });
});

describe('상점 추천 단계', () => {
  it('보관함 2단계는 캠페인 안에서 본전을 못 뽑아 추천하지 않고, 무한 영업에서는 다른 품목이 다 있으면 추천', () => {
    const all = ['burger:bulgogi', 'burger:bacondeluxe', 'burger:ice', 'burger:haejang', 'burger:doublecheese', 'side:onionring', 'side:cheesestick', 'dessert:sundae', 'dessert:shake'];
    const ups = { phuSlot: 1, fryerBasket: 1, packStation: 1, dispenser: 1, toaster4: 1, kiosk: 1, broilerLane: 1 };
    expect(recommendShop({ money: 1e6, day: 3, owned: { menus: all, upgrades: ups } }, 5)).toBeNull();
    expect(recommendShop({ money: 1e6, day: 7, endless: true, owned: { menus: all, upgrades: ups } }, 5)?.id).toBe('phuSlot');
  });
});
