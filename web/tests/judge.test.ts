import { describe, expect, it } from 'vitest';
import { judgeOrder, clampRating } from '../src/shared/judge';
import { expandEntries } from '../src/shared/orders';
import type { Item, Order } from '../src/shared/types';

function mkOrder(): Order {
  const { lines, price } = expandEntries([{ menuId: 'burger:cheese', set: 'set', flavor: 'cola', qty: 1 }]);
  return { id: 101, channel: 'dine', lines, price, createdAt: 0, state: 'open' };
}
let n = 1;
const it_ = (kind: string, fresh = false, defect = false): Item => ({ id: n++, kind, fresh, defect });

describe('판정', () => {
  it('정확 + 초록: 매출, 팁 10%, 평점 +0.015', () => {
    const r = judgeOrder(mkOrder(), [it_('burger:cheese'), it_('fries:M'), it_('drink:cola:M')], 30);
    expect(r).toMatchObject({ revenue: 8500, refund: 0, tip: 850, zone: 'green', errors: [] });
    expect(r.ratingDelta).toBeCloseTo(0.015);
  });
  it('누락은 환불, 품목당 −0.03', () => {
    const r = judgeOrder(mkOrder(), [it_('burger:cheese')], 100);
    expect(r.revenue).toBe(5500);
    expect(r.refund).toBe(3000);
    expect(r.errors).toEqual(['fries:M', 'drink:cola:M']);
    expect(r.ratingDelta).toBeCloseTo(-0.06 + 0.005); // 노랑
  });
  it('불량 버거와 다른 맛 음료는 오류', () => {
    const r = judgeOrder(mkOrder(), [it_('burger:cheese', true, true), it_('fries:M'), it_('drink:zero:M')], 140);
    expect(r.errors).toEqual(['burger:cheese', 'drink:cola:M']);
    expect(r.freshBonus).toBe(0);
    expect(r.zone).toBe('red');
    expect(r.tip).toBe(0);
  });
  it('갓 구운 버거 +300, 갓 튀긴 감자튀김 +200', () => {
    const r = judgeOrder(mkOrder(), [it_('burger:cheese', true), it_('fries:M', true), it_('drink:cola:M')], 10);
    expect(r.freshBonus).toBe(500);
  });
  it('오류 평점은 주문당 −0.09가 상한', () => {
    const { lines, price } = expandEntries([{ menuId: 'burger:classic', set: 'none', qty: 4 }]);
    const o: Order = { id: 1, channel: 'take', lines, price, createdAt: 0, state: 'open' };
    expect(judgeOrder(o, [], 140).ratingDelta).toBeCloseTo(-0.09);
  });
  it('평점 범위 1~5', () => {
    expect(clampRating(5.3)).toBe(5);
    expect(clampRating(0.2)).toBe(1);
  });
});

describe('완벽한 쟁반', () => {
  it('초록·빠짐없음·버거와 감자 모두 갓 만든 것이면 팁 +5%(최대 500원)', () => {
    const r = judgeOrder(mkOrder(), [it_('burger:cheese', true), it_('fries:M', true), it_('drink:cola:M')], 30);
    expect(r.perfect).toBe(true);
    expect(r.tip).toBe(850 + Math.min(500, Math.round(8500 * 0.05)));
  });
  it('하나라도 식었거나 늦으면 아니에요', () => {
    expect(judgeOrder(mkOrder(), [it_('burger:cheese', true), it_('fries:M', false), it_('drink:cola:M')], 30).perfect).toBe(false);
    expect(judgeOrder(mkOrder(), [it_('burger:cheese', true), it_('fries:M', true), it_('drink:cola:M')], 100).perfect).toBe(false);
  });
});
