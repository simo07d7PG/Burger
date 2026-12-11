import { dayDef } from '../src/data';
import { describe, expect, it } from 'vitest';
import { Host } from '../src/shared/host';
import { AiTeam, BoardAI, FryAI } from '../src/bots/ai';
import type { Role } from '../src/shared/types';

function runDay(day: number, seed: number, menus: string[] = []) {
  const h = new Host({ seed, mode: 'ai' });
  h.addPlayer('p', 'AI', 'board');
  const team = new AiTeam(h, 'pro');
  for (const r of ['board', 'fry', 'counter'] as Role[]) team.enabled[r] = true;
  h.state.money = 1e9;
  h.state.owned.menus.push(...menus);
  h.startDay(day);
  h.apply('p', { type: 'ready', on: true });
  for (let i = 0; i < 20000 && h.state.phase !== 'settlement'; i++) {
    h.update(0.1);
    team.tick(0.1);
  }
  return h;
}

describe('AI 팀원', () => {
  it('AI 세 명만으로 1일 차가 끝까지 돌아감', () => {
    const h = runDay(1, 7);
    expect(h.state.phase).toBe('settlement');
    const st = h.state.lastSettlement!.stats;
    expect(st.ordersDone).toBeGreaterThanOrEqual(14);
    expect(st.ordersFailed).toBeLessThanOrEqual(3);
    expect(st.itemErrors).toBe(0);
  });

  it('2일 차(배달 포함)도 끝까지 돌아감', () => {
    const h = runDay(2, 8);
    expect(h.state.phase).toBe('settlement');
    expect(h.state.lastSettlement!.stats.ordersDone).toBeGreaterThan(15);
  });
});

describe('이색 메뉴', () => {
  it('아이스·해장 버거를 사면 주문이 들어오고 AI가 만들어 낸다', () => {
    const h = runDay(2, 11, ['burger:ice', 'burger:haejang']);
    expect(h.state.phase).toBe('settlement');
    const done = Object.values(h.state.orders).filter((o) => o.state === 'done');
    const kinds = done.flatMap((o) => o.lines.map((l) => l.kind.split('|')[0]));
    expect(kinds.some((k) => k === 'burger:ice' || k === 'burger:haejang')).toBe(true);
    expect(h.state.lastSettlement!.stats.itemErrors).toBe(0);
  });

  it('불고기 버거를 사면 불고기 소스로 AI가 만들어 낸다', () => {
    const h = runDay(3, 12, ['burger:bulgogi']);
    const done = Object.values(h.state.orders).filter((o) => o.state === 'done');
    expect(done.some((o) => o.lines.some((l) => l.kind.split('|')[0] === 'burger:bulgogi'))).toBe(true);
    expect(h.state.lastSettlement!.stats.itemErrors).toBe(0);
  });
});

describe('밀크셰이크', () => {
  it('셰이크를 사면 AI 카운터가 흔들어 담아 낸다', () => {
    const h = runDay(3, 21, ['dessert:shake']);
    const done = Object.values(h.state.orders).filter((o) => o.state === 'done');
    expect(done.some((o) => o.lines.some((l) => l.kind.startsWith('dessert:shake:')))).toBe(true);
    expect(h.state.lastSettlement!.stats.itemErrors).toBe(0);
  });
});

describe('솔로 간소 모드', () => {
  it('매장·포장 손님은 3초 뒤 자동 접수', () => {
    const h = new Host({ seed: 3, mode: 'solo' });
    h.addPlayer('p', '나', 'board');
    h.startDay(1);
    h.apply('p', { type: 'ready', on: true });
    h.spawnArrival('dine');
    expect(h.state.line.length).toBe(1);
    for (let i = 0; i < 31; i++) h.update(0.1);
    expect(h.state.line.length).toBe(0);
    expect(Object.values(h.state.orders).length).toBeGreaterThan(0);
  });
});

describe('5일 캠페인', () => {
  it('3일 차 뒤에는 정산(다음 날), 5일 차 뒤에는 캠페인 통과', () => {
    expect(runDay(3, 21).state.phase).toBe('settlement');
    const h = runDay(5, 22);
    expect(['clear', 'gameover']).toContain(h.state.phase);
  });

  it('정산 화면 저장 → 새 호스트에서 불러와 다음 날 시작', () => {
    const h = runDay(2, 31);
    expect(h.state.phase).toBe('settlement');
    h.state.owned.upgrades.phuSlot = 1;
    const save = JSON.parse(JSON.stringify(h.saveData()));
    expect(save.day).toBe(2);
    const h2 = new Host({ seed: 99, mode: 'ai' });
    h2.addPlayer('p', 'AI', 'board');
    h2.loadSave(save);
    expect(h2.state.phase).toBe('settlement');
    expect(h2.state.money).toBe(h.state.money);
    expect(h2.state.lastSettlement?.day).toBe(2);
    h2.apply('p', { type: 'ready', on: true });
    expect(h2.state.day).toBe(3);
    expect(h2.state.phase).toBe('prep');
    expect(h2.state.owned.upgrades.phuSlot).toBe(1);
    expect(h2.state.phu.length).toBe(4);
  });

  it('통과 뒤 무한 영업: 상점을 거쳐 6일 차, 손님 +5%, 6일 차 뒤에도 정산', () => {
    const h = runDay(5, 22);
    expect(h.state.phase).toBe('clear');
    expect(h.apply('p', { type: 'endless' }).ok).toBe(true);
    expect(h.state.phase).toBe('settlement');
    expect(h.state.endless).toBe(true);
    h.apply('p', { type: 'ready', on: true });
    expect(h.state.day).toBe(6);
    expect(dayDef(6).rateMult).toBeCloseTo(dayDef(5).rateMult * 1.05);
    expect(dayDef(7).title).toContain('2일째');
    const team = new AiTeam(h, 'pro');
    for (const r of ['board', 'fry', 'counter'] as Role[]) team.enabled[r] = true;
    h.apply('p', { type: 'ready', on: true });
    for (let i = 0; i < 20000 && h.state.phase !== 'settlement'; i++) {
      h.update(0.1);
      team.tick(0.1);
    }
    expect(h.state.phase).toBe('settlement');
    // 무한 영업이 아니면 통과 화면에서만 쓸 수 있습니다.
    expect(h.apply('p', { type: 'endless' }).ok).toBe(false);
  });
});

describe('상점 사이드', () => {
  it('어니언링·치즈스틱을 사면 AI가 튀겨서 주문이 나가요', () => {
    const h = runDay(2, 11, ['side:onionring', 'side:cheesestick']);
    const done = Object.values(h.state.orders).filter((o) => o.state === 'done');
    const kinds = new Set(done.flatMap((o) => o.lines.map((l) => l.kind)));
    expect(kinds.has('side:onionring') || kinds.has('side:cheesestick')).toBe(true);
  });
});

describe('무전기 알리기', () => {
  function setup(ping: boolean | string, prep?: (ai: FryAI, h: Host) => void) {
    const h = new Host({ seed: 1, mode: 'ai' });
    h.addPlayer('p1', '나', 'board');
    h.startDay(1);
    h.apply('p1', { type: 'ready', on: true });
    h.spawnArrival('take');
    const c = h.state.line[0];
    c.request = [{ menuId: 'burger:classic', set: 'set', flavor: c.request.find((e) => e.flavor)?.flavor ?? 'cola', qty: 1 }];
    expect(h.apply('p1', { type: 'order.submit', customerId: c.id, entries: c.request, channel: 'take' }).ok).toBe(true);
    for (const p of h.state.phu) p.patties = [];
    if (ping) h.apply('p1', { type: 'ping', kind: typeof ping === 'string' ? ping : 'patty' });
    const ai = new FryAI(h, 'fry', 'pro');
    ai.reset();
    prep?.(ai, h);
    (ai as unknown as { act(): boolean }).act();
    return ai.handCounts;
  }
  it('보드가 알리면 AI 프라이가 감자보다 모자란 패티를 먼저 굽는다', () => {
    expect(setup(false)['broiler.load']).toBeUndefined();
    expect(setup(true)['broiler.load']).toBe(1);
  });
  it('사이드 급해요: 출구 팬 패티 옮기기보다 감자 소금·담기를 먼저', () => {
    const prep = (ai: FryAI) => {
      const st = (ai as unknown as { state: { pan: { type: string; at: number }[]; bin: { amount: number; at: number }[] } }).state;
      st.pan.push({ type: 'patty_beef', at: 0 });
      st.bin.push({ amount: 4, at: 0 });
    };
    expect(setup(false, prep)['pan.move']).toBe(1);
    const c = setup('side', prep);
    expect(c['pan.move']).toBeUndefined();
    expect((c['salt'] ?? 0) + (c['scoop'] ?? 0)).toBe(1);
  });
});

describe('버거 급해요', () => {
  const pick = (ping: boolean) => {
    const h = new Host({ seed: 1, mode: 'ai' });
    h.addPlayer('p1', '나', 'board');
    h.startDay(1);
    h.apply('p1', { type: 'ready', on: true });
    if (ping) h.apply('p1', { type: 'ping', kind: 'burger' });
    const ai = new BoardAI(h, 'board', 'pro');
    ai.reset();
    const w = ai as unknown as { state: { spots: { ing: string }[][]; selected: number; rack: number }; targets: (string | null)[]; act(): boolean };
    w.state.spots[0] = [{ ing: 'bun_bottom' }, { ing: 'patty_beef' }] as never;
    w.state.spots[1] = [{ ing: 'bun_bottom' }, { ing: 'patty_beef' }, { ing: 'cheese' }] as never;
    w.state.rack = 4;
    w.targets[0] = 'burger:cheese';
    w.targets[1] = 'burger:cheese';
    w.act();
    return w.state.selected;
  };
  it('AI 보드가 거의 다 된 버거부터 재료를 올린다', () => {
    expect(pick(false)).toBe(0);
    expect(pick(true)).toBe(1);
  });
});

describe('AI가 사람 자리에 알리기', () => {
  function pings(human: Role | null) {
    const h = new Host({ seed: 5, mode: 'ai' });
    h.addPlayer('p', '나', human ?? 'board');
    const team = new AiTeam(h, 'pro');
    for (const r of ['board', 'fry', 'counter'] as Role[]) team.enabled[r] = r !== human;
    const got: string[] = [];
    h.on((e) => { if (e.type === 'ping') got.push(`${e.from}>${e.kind}`); });
    h.startDay(1);
    h.apply('p', { type: 'ready', on: true });
    for (let i = 0; i < 2400; i++) {
      h.update(0.1);
      team.tick(0.1);
    }
    return got;
  }
  it('사람이 프라이를 비워 두면 AI 보드가 패티를, AI 카운터가 사이드를 알린다', () => {
    const got = pings('fry');
    expect(got).toContain('ai:board>patty');
    expect(got).toContain('ai:counter>side');
    expect(got.some((g) => g.endsWith('>burger'))).toBe(false);
  });
  it('AI 셋만 일하면 알리지 않는다', () => {
    expect(pings(null)).toEqual([]);
  });
});

describe('4구 토스터', () => {
  const go = (owned: boolean) => {
    const h = new Host({ seed: 5, mode: 'ai' });
    h.addPlayer('p1', '나', 'board');
    if (owned) h.state.owned.upgrades.toaster4 = 1;
    h.startDay(1);
    h.apply('p1', { type: 'ready', on: true });
    const ai = new BoardAI(h, 'board', 'pro');
    ai.reset();
    const w = ai as unknown as { state: { toaster: (number | null)[]; rack: number }; autoToast(): void };
    w.state.rack = 0;
    w.autoToast();
    return { toasting: w.state.toaster.filter((t) => t !== null).length, slots: w.state.toaster.length, hands: ai.handCounts };
  };
  it('토스터 4칸이면 번이 손을 쓰지 않고 저절로 들어간다', () => {
    const r = go(true);
    expect(r.slots).toBe(4);
    expect(r.toasting).toBeGreaterThanOrEqual(2);
    expect(r.hands['toaster.load'] ?? 0).toBe(0);
    expect(go(false).toasting).toBe(0);
  });
});

describe('준비 시간 건너뛰기', () => {
  it('준비 완료로 바로 열면 AI 프라이는 그동안 구워 둔 것으로 친다', () => {
    const h = new Host({ seed: 5, mode: 'ai' });
    h.addPlayer('p1', '나', 'board');
    h.startDay(1);
    const ai = new FryAI(h, 'fry', 'rookie');
    ai.tick(0.01);
    h.apply('p1', { type: 'ready', on: true });
    expect(h.state.phase).toBe('open');
    ai.tick(0.01);
    const st = (ai as unknown as { state: { lanes: { doneAt: number }[][] } }).state;
    const cooking = st.lanes.flat();
    expect(cooking.length).toBeGreaterThan(0);
    expect(Math.min(...cooking.map((p) => p.doneAt)) - h.state.time).toBeLessThan(BALANCE_BROIL - 20);
  });
});
const BALANCE_BROIL = 40;
