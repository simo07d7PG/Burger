import { describe, expect, it } from 'vitest';
import { computeCoverage, computeShortage } from '../src/shared/coverage';
import type { Item, Order } from '../src/shared/types';

const order = (id: number, createdAt: number, lines: [string, number][]): Order => ({
  id, channel: 'dine', createdAt, state: 'open', price: 0,
  lines: lines.map(([kind, qty]) => ({ kind, qty, unitPrice: 0 })),
});
const item = (id: number, kind: string): Item => ({ id, kind, fresh: false, defect: false });

describe('충족 표시', () => {
  it('오래된 주문부터 전달대 재고를 배정', () => {
    const orders = [order(102, 5, [['burger:cheese', 2]]), order(101, 1, [['burger:cheese', 1], ['fries:M', 1]])];
    const pass = [item(1, 'burger:cheese'), item(2, 'burger:cheese')];
    const cov = computeCoverage(orders, pass, []);
    expect(cov[101]).toEqual([1, 0]);
    expect(cov[102]).toEqual([1]);
  });
  it('용기에 담긴 것이 먼저', () => {
    const orders = [order(101, 1, [['burger:cheese', 1]]), order(102, 2, [['burger:cheese', 1]])];
    const pass = [item(1, 'burger:cheese')];
    const cov = computeCoverage(orders, pass, [{ orderId: 101, items: [item(9, 'burger:cheese')] }]);
    expect(cov[101]).toEqual([1]);
    expect(cov[102]).toEqual([1]);
  });
  it('부족 수량은 포지션별', () => {
    const orders = [order(101, 1, [['burger:cheese', 2], ['fries:M', 1], ['drink:cola:M', 1]])];
    const pass = [item(1, 'burger:cheese')];
    expect(computeShortage(orders, pass, [], 'board')).toEqual({ 'burger:cheese': 1 });
    expect(computeShortage(orders, pass, [], 'fry')).toEqual({ 'fries:M': 1 });
  });
});
