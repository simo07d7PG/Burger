import { describe, expect, it } from 'vitest';
import { Host } from '../src/shared/host';
import { createCounter } from '../src/stations/counter';
import { counterHint, deliveryHint, packMissing } from '../src/ui/coach';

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
    expect(deliveryHint(c, h.state)?.to).toBe('[data-drop="driverzone"]');
    const saved = h.state.drivers;
    h.state.drivers = [{ id: 7, orderId: o.id, arrivedAt: h.state.time }];
    expect(deliveryHint(c, h.state)?.text).toContain('기사님께 바로');
    expect(deliveryHint(c, h.state)?.to).toBe('[data-drop="driver:7"]');
    h.state.drivers = saved;
    c.packs[0] = null;
    h.state.drivers = h.state.drivers.map((d) => ({ ...d, arrivedAt: h.state.time + 60 }));
    h.state.deliveryShelf.push({ orderId: o.id } as never);
    expect(deliveryHint(c, h.state)?.sel).toBe('.bag-on-shelf');
    h.state.drivers = [{ id: 9, orderId: o.id, arrivedAt: h.state.time }];
    expect(deliveryHint(c, h.state)?.sel).toBe(`[data-src="bag:${o.id}"]`);
    expect(deliveryHint(c, h.state)?.to).toBe('[data-drop="driver:9"]');
    // 첫 배달을 배운 뒤(일반 안내)에도 와 계신 기사님께 봉투 건네기를 짚어 줘요
    expect(counterHint(c, h.state)?.sel).toBe(`[data-src="bag:${o.id}"]`);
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

describe('코치: 놓을 곳(to)', () => {
  it('안내가 가리키는 놓을 곳 이름은 모두 화면에 실제로 있는 data-drop', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('src/ui/coach.ts', 'utf8');
    const views = ['boardView', 'fryView', 'counterView'].map((v) => readFileSync(`src/ui/${v}.ts`, 'utf8')).join('\n');
    const names = [...src.matchAll(/data-drop="([a-z]+)/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(8);
    for (const n of new Set(names)) expect(views, n).toMatch(new RegExp(`data-drop="${n}[":]`));
  });

  it('보드: 패티 안내는 지금 쌓는 자리로 놓으라고 짚어 줘요', async () => {
    const { boardHint } = await import('../src/ui/coach');
    const { createBoard } = await import('../src/stations/board');
    const h = new Host({ seed: 3, mode: 'ai' });
    h.addPlayer('p', '나', 'board');
    h.startDay(1);
    h.state.orders = { 1: { id: 1, state: 'open', channel: 'dine', lines: [{ kind: 'burger:classic', qty: 1 }] } as never };
    h.state.pass = [];
    h.state.bags = {};
    const b = createBoard();
    b.rack = 1;
    expect(boardHint(b, h.state, 0)?.to).toBe(`[data-drop="spot:${b.selected}"]`);
    b.spots[1] = [{ ing: 'bun_bottom' } as never];
    // 보관함에 패티가 없으면 다른 재료부터
    h.state.phu = h.state.phu.map(() => ({ type: null, patties: [] }));
    let hint = boardHint(b, h.state, 0)!;
    expect(hint.sel).toMatch(/ing:|sauce:/);
    expect(hint.to).toBe('[data-drop="spot:1"]');
    h.state.phu[0] = { type: 'patty_beef', patties: [{ enteredAt: 0 }] };
    hint = boardHint(b, h.state, 0)!;
    expect(hint.sel).toContain('patty:patty_beef');
    expect(hint.to).toBe('[data-drop="spot:1"]');
    // 패티만 남았는데 보관함에 없으면 프라이에 알리기
    h.state.phu[0] = { type: null, patties: [] };
    const { recipeWithMod, burgerDef } = await import('../src/shared/orders');
    const burgerId = 'burger:classic';
    const rec = recipeWithMod(burgerDef(burgerId)!.recipe).filter((r) => r !== 'patty_beef' && r !== 'bun_top');
    b.spots[1] = rec.map((ing) => ({ ing }) as never);
    expect(boardHint(b, h.state, 0)?.text).toContain('프라이에 알려요');
    // 이미 알렸으면 또 누르라고 하지 않고 기다리라고만
    h.state.pings.push({ from: 'p1', kind: 'patty', at: 0 });
    expect(boardHint(b, h.state, 5)?.text).toContain('패티가 오는 중');
    expect(boardHint(b, h.state, 25)?.text).toContain('프라이에 알려요');
    // 프라이가 이미 굽는 중이면 알리기 대신 남은 시간 안내
    h.state.phase = 'open';
    h.state.eta = { patty_beef: 40 };
    expect(boardHint(b, h.state, 25)?.text).toContain('익는 중');
    // 쌓던 버거가 어느 주문에도 맞지 않으면(예: 주문이 끝남) 버리라고 짚어 줘요(안내가 사라져 손이 멈추던 문제)
    b.spots[1] = [{ ing: 'bun_bottom' } as never, { ing: 'cheese' } as never, { ing: 'cheese' } as never, { ing: 'cheese' } as never, { ing: 'cheese' } as never];
    const lost = boardHint(b, h.state, 25)!;
    expect(lost.sel).toBe('[data-src="burger:1"]');
    expect(lost.to).toBe('[data-drop="trash"]');
  });
});

describe('카운터 코치: 음료·디저트', () => {
  function setup(lines: { kind: string; qty: number }[]) {
    const h = openHost();
    h.state.orders = { 5: { id: 5, state: 'open', channel: 'dine', lines } as never };
    h.state.line = [];
    h.state.pass = [];
    const c = createCounter();
    c.packs[0] = { orderId: 5, items: [] };
    return { h, c };
  }
  it('덜 찬 컵이 있으면 새 컵 대신 그 컵을 노즐로, 자리가 꽉 차면 안 쓰는 컵을 버리라고', async () => {
    const { counterHint } = await import('../src/ui/coach');
    const { h, c } = setup([{ kind: 'drink:cola:M', qty: 1 }]);
    expect(counterHint(c, h.state)?.sel).toBe('[data-src="cupstack:M"]');
    c.cups[1] = { size: 'M', flavor: 'cola', fill: 0.4, lid: false };
    expect(counterHint(c, h.state)).toMatchObject({ sel: '[data-src="cup:1"]', to: '[data-drop="nozzle:cola"]' });
    c.cups = c.cups.map(() => ({ size: 'L', flavor: 'zero', fill: 0.3, lid: false }));
    expect(counterHint(c, h.state)).toMatchObject({ sel: '[data-src="cup:0"]', to: '[data-drop="trash"]' });
  });
  it('소프트콘: 콘 집기 → 기계 → 쟁반', async () => {
    const { counterHint } = await import('../src/ui/coach');
    const { h, c } = setup([{ kind: 'dessert:cone', qty: 1 }]);
    expect(counterHint(c, h.state)).toMatchObject({ sel: '[data-src="conestack:cone"]', to: '[data-drop="softserve"]' });
    c.cone = { kind: 'cone', fill: 0.3, done: false, syrup: null };
    expect(counterHint(c, h.state)?.to).toBe('[data-drop="softserve"]');
    c.cone = { kind: 'cone', fill: 0.9, done: true, syrup: null };
    expect(counterHint(c, h.state)).toMatchObject({ sel: '[data-src="cone"]', to: '[data-drop="pack:0"]' });
  });
});

describe('프라이 코치: 보드가 기다리는 패티', () => {
  it('굽는 중·보관함을 빼고 모자란 패티 종류를 레인으로 안내', async () => {
    const { fryHint, pattyDeficit } = await import('../src/ui/coach');
    const { createFry } = await import('../src/stations/fry');
    const h = new Host({ seed: 3, mode: 'ai' });
    h.addPlayer('p', '나', 'fry');
    h.startDay(1);
    const s = h.state;
    s.orders = { 1: { id: 1, state: 'open', channel: 'dine', lines: [{ kind: 'burger:chicken', qty: 2 }] } as never };
    s.pass = [];
    s.bags = {};
    s.phu = [{ type: 'patty_beef', patties: [{ enteredAt: 0 }] }, { type: null, patties: [] }, { type: null, patties: [] }];
    const f = createFry();
    expect(pattyDeficit(f, s)).toBe('patty_chicken');
    // 치킨 패티는 튀김기에서: 빈 바스켓으로
    expect(fryHint(f, s, 100)).toMatchObject({ sel: '[data-src="frz:patty_chicken"]', to: '[data-drop="basket:0"]' });
    f.baskets[0] = { ...f.baskets[0], item: 'patty_chicken' as never, qty: 2, state: 'cooking', doneAt: 999 };
    expect(pattyDeficit(f, s)).toBeNull();
    // 브로일러 패티는 레인으로
    s.orders = { 2: { id: 2, state: 'open', channel: 'dine', lines: [{ kind: 'burger:deluxe', qty: 1 }] } as never };
    s.phu = [{ type: null, patties: [] }, { type: null, patties: [] }, { type: null, patties: [] }];
    const hint = fryHint(f, s, 100);
    expect(hint?.to).toMatch(/^\[data-drop="lane:/);
    expect(hint?.sel).toBe('[data-src="frz:patty_big"]');
  });
});

describe('2일 차 가벼운 안내', () => {
  it('2일 차부터 영업 중 손을 10초 넘게 놓았을 때만', async () => {
    const { nudgeDue, COACH_IDLE_SEC } = await import('../src/ui/coach');
    expect(nudgeDue({ day: 1, phase: 'open', time: 100 }, 0)).toBe(false);
    expect(nudgeDue({ day: 2, phase: 'open', time: 100 }, 100 - COACH_IDLE_SEC + 1)).toBe(false);
    expect(nudgeDue({ day: 2, phase: 'open', time: 100 }, 100 - COACH_IDLE_SEC)).toBe(true);
    expect(nudgeDue({ day: 2, phase: 'prep', time: 100 }, 0)).toBe(false);
    expect(nudgeDue({ day: 3, phase: 'open', time: 100 }, -1)).toBe(false);
  });
});

describe('2일 차 점검으로 고친 안내', () => {
  it('줄이 길면 담기보다 주문 받기를 먼저', async () => {
    const { counterHint } = await import('../src/ui/coach');
    const h = openHost();
    const s = h.state;
    s.orders = { 5: { id: 5, state: 'open', channel: 'dine', lines: [{ kind: 'drink:cola:M', qty: 1 }] } as never };
    s.pass = [];
    const c = createCounter();
    c.packs[0] = { orderId: 5, items: [] };
    const req = [{ menuId: 'drink:M', set: 'none', flavor: 'cola', qty: 1 }];
    s.line = [1, 2].map((id) => ({ id, channel: 'dine', request: req, arrivedAt: s.time } as never));
    expect(counterHint(c, s)?.sel).toBe('[data-src="cupstack:M"]');
    s.line.push({ id: 3, channel: 'dine', request: req, arrivedAt: s.time } as never);
    const hint = counterHint(c, s)!;
    expect(hint.sel).toBe('.bubble .req:not(.in)');
    expect(hint.text).toContain('손님이 기다려요');
  });

  it('POS에 이 손님 주문이 아닌 줄이 섞이면 지우기부터', async () => {
    const { counterHint } = await import('../src/ui/coach');
    const h = openHost();
    const s = h.state;
    s.orders = {} as never;
    s.pass = [];
    const c = createCounter();
    const req = [{ menuId: 'drink:M', set: 'none', flavor: 'cola', qty: 1 }];
    s.line = [1, 2, 3].map((id) => ({ id, channel: 'dine', request: req, arrivedAt: s.time } as never));
    c.pos = [{ menuId: 'drink:M', set: 'none', flavor: 'sprite', qty: 1 } as never];
    expect(counterHint(c, s)?.sel).toBe('[data-act="posclear"]');
    c.pos = [{ ...req[0], qty: 2 } as never];
    expect(counterHint(c, s)?.sel).toBe('[data-act="posclear"]');
    c.pos = [{ ...req[0] } as never];
    expect(counterHint(c, s)?.sel).toBe('[data-act="pay"]');
  });

  it('번이 굽는 중이어도 빈 토스터 칸이 있고 주문이 밀리면 하나 더 넣으라고', async () => {
    const { boardHint } = await import('../src/ui/coach');
    const { createBoard } = await import('../src/stations/board');
    const h = new Host({ seed: 3, mode: 'ai' });
    h.addPlayer('p', '나', 'board');
    h.startDay(1);
    h.state.orders = { 1: { id: 1, state: 'open', channel: 'dine', lines: [{ kind: 'burger:classic', qty: 3 }] } as never };
    h.state.pass = [];
    h.state.bags = {};
    const b = createBoard();
    b.rack = 0;
    b.toaster = b.toaster.map((_, i) => (i === 0 ? (1 as never) : null));
    expect(boardHint(b, h.state, 0)?.text).toContain('하나 더');
    b.toaster = b.toaster.map(() => 1 as never);
    expect(boardHint(b, h.state, 0)?.text).toContain('잠깐만요');
  });
});

describe('보드: 패티를 기다리는 버거가 있을 때', () => {
  it('옆 포장지에서 패티가 있는 버거부터 만들라고', async () => {
    const { boardHint } = await import('../src/ui/coach');
    const { createBoard } = await import('../src/stations/board');
    const { recipeWithMod, burgerDef } = await import('../src/shared/orders');
    const h = new Host({ seed: 3, mode: 'ai' });
    h.addPlayer('p', '나', 'board');
    h.startDay(1);
    const s = h.state;
    s.orders = { 1: { id: 1, state: 'open', channel: 'dine', lines: [{ kind: 'burger:chicken', qty: 1 }, { kind: 'burger:classic', qty: 1 }] } as never };
    s.pass = [];
    s.bags = {};
    s.phu = [{ type: 'patty_beef', patties: [{ enteredAt: 0 }] }, { type: null, patties: [] }, { type: null, patties: [] }];
    const b = createBoard();
    // 치킨 버거: 치킨 패티만 빼고 다 쌓음
    b.spots[0] = recipeWithMod(burgerDef('burger:chicken')!.recipe).filter((r) => r !== 'patty_chicken' && r !== 'bun_top').map((ing) => ({ ing }) as never);
    b.selected = 0;
    b.rack = 1;
    expect(boardHint(b, s, 0)).toMatchObject({ sel: '.tray-rack', to: '[data-drop="spot:1"]' });
    // 옆에 번을 놓으면 클래식(비프 패티 있음)을 이어서
    b.spots[1] = [{ ing: 'bun_bottom' } as never];
    b.rack = 0;
    expect(boardHint(b, s, 0)).toMatchObject({ sel: '[data-src="patty:patty_beef"]', to: '[data-drop="spot:1"]' });
  });
});

describe('보드: 뚜껑·불량', () => {
  it('뚜껑은 그 포장지의 뚜껑을, 불량이면 버리기를 짚어요', async () => {
    const { boardHint } = await import('../src/ui/coach');
    const { createBoard } = await import('../src/stations/board');
    const { recipeWithMod, burgerDef } = await import('../src/shared/orders');
    const h = new Host({ seed: 3, mode: 'ai' });
    h.addPlayer('p', '나', 'board');
    h.startDay(1);
    h.state.orders = { 1: { id: 1, state: 'open', channel: 'dine', lines: [{ kind: 'burger:classic', qty: 1 }] } as never };
    h.state.pass = [];
    h.state.bags = {};
    const b = createBoard();
    b.spots[1] = recipeWithMod(burgerDef('burger:classic')!.recipe).filter((r) => r !== 'bun_top').map((ing) => ({ ing }) as never);
    b.selected = 1;
    expect(boardHint(b, h.state, 0)?.sel).toBe('[data-act="crown:1"]');
    b.defect = { spot: 1, kind: 'burger:classic' };
    expect(boardHint(b, h.state, 0)?.sel).toBe('[data-act="defect.trash"]');
  });
});

describe('혼자 하기: 다른 자리 탭 안내', () => {
  it('지금 자리에 급한 일이 없으면, 바로 할 일이 있는 자리 탭만 짚어요', async () => {
    const { soloTabHint } = await import('../src/ui/coach');
    const names = { board: '보드', fry: '프라이', counter: '카운터' };
    const none = { board: null, fry: null, counter: null };
    const work = { sel: '.x', text: '일' };
    const wait = { sel: '.x', text: '기다려요', idle: true };
    const badges = { board: 1, fry: 2, counter: 3 };
    expect(soloTabHint('board', { board: work, fry: work, counter: work }, { ...none, fry: '바스켓 완료' }, badges, names)).toBeNull();
    expect(soloTabHint('board', { board: wait, fry: work, counter: work }, { ...none, fry: '바스켓 완료' }, badges, names)?.sel).toBe('[data-act="tab:fry"]');
    expect(soloTabHint('board', { board: wait, fry: work, counter: work }, none, badges, names)?.sel).toBe('[data-act="tab:counter"]');
    // 가 봐도 기다리기만 하는 자리로는 안 보내요
    expect(soloTabHint('board', { board: wait, fry: wait, counter: null }, { ...none, fry: '패티 없음' }, badges, names)).toBeNull();
    expect(soloTabHint('board', { board: null, fry: null, counter: null }, none, badges, names)).toBeNull();
  });
});
