import { describe, expect, it } from 'vitest';
import { expandEntries, generateRequest, meanInterval, rateMultiplier, recipeWithMod, sameRequest, sellingMenus } from '../src/shared/orders';
import { BALANCE, MENU } from '../src/data';
import { Rng } from '../src/shared/rng';

describe('주문 생성', () => {
  it('세트를 낱개로 풀고 가격을 계산', () => {
    const { lines, price } = expandEntries([
      { menuId: 'burger:cheese', set: 'set', flavor: 'zero', qty: 1 },
      { menuId: 'burger:classic', set: 'none', qty: 2 },
      { menuId: 'burger:deluxe', set: 'large', flavor: 'cola', qty: 1 },
    ]);
    expect(lines).toEqual([
      { kind: 'burger:cheese', qty: 1, unitPrice: 5500 },
      { kind: 'fries:M', qty: 1, unitPrice: 1700 },
      { kind: 'drink:zero:M', qty: 1, unitPrice: 1300 },
      { kind: 'burger:classic', qty: 2, unitPrice: 5000 },
      { kind: 'burger:deluxe', qty: 1, unitPrice: 7000 },
      { kind: 'fries:L', qty: 1, unitPrice: 2100 },
      { kind: 'drink:cola:L', qty: 1, unitPrice: 1600 },
    ]);
    expect(price).toBe(5500 + 3000 + 10000 + 7000 + 3700);
  });

  it('배율 계산', () => {
    // 1일 0.7 × 평점(0.7+0.3) × 메뉴 1 × 모드 1
    expect(rateMultiplier({ day: 1, rating: 3, boughtMenus: 0, solo: false })).toBeCloseTo(0.7);
    expect(rateMultiplier({ day: 3, rating: 5, boughtMenus: 2, solo: true })).toBeCloseTo(1 * 1.2 * 1.08 * 0.45);
    // 점심 러시 기본 간격 19초
    expect(meanInterval(100, { day: 3, rating: 3, boughtMenus: 0, solo: false })).toBeCloseTo(19);
  });

  it('솔로는 배달이어도 버거 3개 이하', () => {
    const sell = sellingMenus(3, []);
    const rng = new Rng(7);
    for (let i = 0; i < 200; i++) {
      const req = generateRequest('deliv', sell, rng, BALANCE, 0, true);
      const burgers = req.filter((e) => e.menuId.startsWith('burger:')).reduce((a, e) => a + e.qty, 0);
      expect(burgers).toBeLessThanOrEqual(3);
    }
  });

  it('같은 시드면 같은 결과', () => {
    const sell = sellingMenus(2, []);
    const a = generateRequest('dine', sell, new Rng(42));
    const b = generateRequest('dine', sell, new Rng(42));
    expect(a).toEqual(b);
  });

  it('배달에는 디저트가 없고 버거는 2개 이상', () => {
    const sell = sellingMenus(2, []);
    const rng = new Rng(7);
    for (let i = 0; i < 200; i++) {
      const req = generateRequest('deliv', sell, rng);
      expect(req.some((e) => e.menuId.startsWith('dessert'))).toBe(false);
      const burgers = req.filter((e) => e.menuId.startsWith('burger:')).reduce((s, e) => s + e.qty, 0);
      expect(burgers).toBeGreaterThanOrEqual(2);
    }
  });

  it('판매 메뉴: 새우 버거는 2일 차부터', () => {
    expect(sellingMenus(1, []).has('burger:shrimp')).toBe(false);
    expect(sellingMenus(2, []).has('burger:shrimp')).toBe(true);
    expect(sellingMenus(1, []).has('burger:doublecheese')).toBe(false);
    expect(sellingMenus(1, ['burger:doublecheese']).has('burger:doublecheese')).toBe(true);
  });

  it('POS 입력 비교는 순서·묶음과 무관', () => {
    const a = [
      { menuId: 'burger:cheese', set: 'none' as const, qty: 2 },
      { menuId: 'dessert:cone', set: 'none' as const, qty: 1 },
    ];
    const b = [
      { menuId: 'dessert:cone', set: 'none' as const, qty: 1 },
      { menuId: 'burger:cheese', set: 'none' as const, qty: 1 },
      { menuId: 'burger:cheese', set: 'none' as const, qty: 1 },
    ];
    expect(sameRequest(a, b)).toBe(true);
    expect(sameRequest(a, b.slice(1))).toBe(false);
  });
});

describe('변형 주문', () => {
  it('확률에 따라 버거에 빼기·추가가 붙고 품목 종류에 반영', async () => {
    const { generateRequest, expandEntries, sellingMenus } = await import('../src/shared/orders');
    const { Rng } = await import('../src/shared/rng');
    const rng = new Rng(3);
    let mods = 0;
    for (let i = 0; i < 200; i++) {
      const req = generateRequest('dine', sellingMenus(1, []), rng, undefined, 1);
      for (const e of req) if (e.menuId.startsWith('burger:') && e.mod) {
        expect(e.mod).toMatch(/^[+-]/);
        mods++;
      }
      const { lines } = expandEntries(req);
      for (const e of req) if (e.mod) expect(lines.some((l) => l.kind === `${e.menuId}|${e.mod}`)).toBe(true);
    }
    expect(mods).toBeGreaterThan(0);
  });

  it('변형 주문이 다른 메뉴와 같아지지 않음', () => {
    const selling = sellingMenus(3, MENU.burgers.map((b) => b.id));
    const key = (r: string[]) => [...r].sort().join(',');
    const menuKeys = new Set(MENU.burgers.map((b) => key(b.recipe)));
    const rng = new Rng(5);
    for (let i = 0; i < 400; i++) {
      for (const e of generateRequest('deliv', selling, rng, BALANCE, 1)) {
        if (!e.mod) continue;
        const b = MENU.burgers.find((x) => x.id === e.menuId)!;
        expect(menuKeys.has(key(recipeWithMod(b.recipe, e.mod)))).toBe(false);
      }
    }
  });
});

describe('선데', () => {
  it('선데를 팔면 디저트를 곁들이는 주문이 늘어요', () => {
    const count = (menus: string[]) => {
      const sell = sellingMenus(3, menus);
      const rng = new Rng(5);
      let n = 0;
      for (let i = 0; i < 2000; i++) if (generateRequest('dine', sell, rng).some((e) => e.menuId.startsWith('dessert:'))) n++;
      return n;
    };
    expect(count(['dessert:sundae'])).toBeGreaterThan(count([]) * 1.3);
  });
});

describe('arrivalGap (혼자 하기 손님 공백)', () => {
  it('혼자 하기는 soloGapMax, 팀은 teamGapMax를 넘지 않고 평균은 크게 안 바뀌어요', async () => {
    const { arrivalGap } = await import('../src/shared/orders');
    const r = new Rng(7);
    const mean = 200;
    const solo = Array.from({ length: 4000 }, () => arrivalGap(r, mean, true));
    expect(Math.max(...solo)).toBeLessThanOrEqual(BALANCE.phase.soloGapMax);
    const avg = solo.reduce((a, b) => a + b, 0) / solo.length;
    expect(avg).toBeLessThanOrEqual(BALANCE.phase.soloGapMax);
    const team = Array.from({ length: 4000 }, () => arrivalGap(r, 30, false));
    expect(Math.max(...team)).toBeLessThanOrEqual(BALANCE.phase.teamGapMax);
    const tavg = team.reduce((a, b) => a + b, 0) / team.length;
    expect(tavg).toBeGreaterThan(24);
    expect(tavg).toBeLessThan(31);
    const short = Array.from({ length: 4000 }, () => arrivalGap(r, 30, true));
    const savg = short.reduce((a, b) => a + b, 0) / short.length;
    expect(savg).toBeGreaterThan(27);
    expect(savg).toBeLessThan(33);
  });
});
