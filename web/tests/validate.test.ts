import { describe, expect, it } from 'vitest';
import { validOp } from '../src/net/validate';

describe('온라인 요청 모양 검사', () => {
  it('정상 요청은 통과한다', () => {
    expect(validOp({ type: 'ready', on: true })).toBe(true);
    expect(validOp({ type: 'endless' })).toBe(true);
    expect(validOp({ type: 'phu.put', pattyType: 'beef', count: 2 })).toBe(true);
    expect(validOp({ type: 'pass.return', item: { id: 3, kind: 'burger:classic', fresh: true, defect: false } })).toBe(true);
    expect(validOp({ type: 'order.submit', customerId: 1, channel: 'dine', entries: [{ menuId: 'classic', set: 'set', qty: 1 }] })).toBe(true);
    expect(validOp({ type: 'order.handover', orderId: 4, items: [{ id: 7, kind: 'burger:classic', fresh: true, defect: false }, { id: -1, kind: 'drink:cola:M', fresh: false, defect: false }] })).toBe(true);
    expect(validOp({ type: 'pass.put', kind: 'burger:classic|-pickle', fresh: true, defect: false })).toBe(true);
    expect(validOp({ type: 'ping', kind: 'patty', need: ['beef'] })).toBe(true);
    expect(validOp({ type: 'eta', eta: { beef: 12.5 } })).toBe(true);
    expect(validOp({ type: 'stat.waste', ingredientId: 'beef', qty: 1 })).toBe(true);
  });

  it('깨지거나 엉뚱한 값은 막는다', () => {
    for (const bad of [null, [], 5, { type: 'nope' }, { type: 'pass.return', item: {} }, { type: 'phu.put', pattyType: 'beef', count: 1e7 }, { type: 'ready', on: 'yes' }, { type: 'role.select', role: 'chef' }, { type: 'stock.use', ingredientId: 'beef', qty: -5 }, { type: 'eta', eta: { beef: null } }, { type: 'order.handover', orderId: 1, items: [null] }, { type: 'ping', kind: 'patty', need: ['<img src=x onerror=alert(1)>'] }, { type: 'pass.put', kind: '<b>x</b>', fresh: true, defect: false }])
      expect(validOp(bad)).toBe(false);
  });
});
