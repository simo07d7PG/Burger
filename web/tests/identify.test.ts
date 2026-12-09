import { describe, expect, it } from 'vitest';
import { MENU } from '../src/data';
import { identifyBurger, editDistance } from '../src/stations/identify';

const base = MENU.burgers.filter((b) => b.unlock === 'base');
const recipe = (id: string) => MENU.burgers.find((b) => b.id === id)!.recipe;

describe('버거 판별', () => {
  it('정확한 순서면 그 버거', () => {
    expect(identifyBurger(recipe('burger:cheese'), base)).toEqual({ kind: 'burger:cheese', exact: true });
    expect(identifyBurger(recipe('burger:deluxe'), base)).toEqual({ kind: 'burger:deluxe', exact: true });
  });
  it('순서가 뒤바뀌면 불량, 가장 비슷한 레시피', () => {
    const swapped = ['bun_bottom', 'patty_big', 'lettuce', 'tomato', 'onion', 'mayo', 'bun_top'];
    const r = identifyBurger(swapped, base);
    expect(r.exact).toBe(false);
    expect(r.kind).toBe('burger:deluxe');
  });
  it('재료가 빠지면 불량', () => {
    const missing = ['bun_bottom', 'patty_chicken', 'mayo', 'bun_top'];
    const r = identifyBurger(missing, base);
    expect(r).toMatchObject({ exact: false, kind: 'burger:chicken', distance: 1 });
  });
  it('동률이면 메뉴 순서가 앞선 것', () => {
    // 클래식까지 1(피클→치즈), 치즈버거까지 1(피클 누락)
    const s = ['bun_bottom', 'patty_beef', 'cheese', 'ketchup', 'bun_top'];
    expect(editDistance(s, recipe('burger:classic'))).toBe(1);
    expect(editDistance(s, recipe('burger:cheese'))).toBe(1);
    expect(identifyBurger(s, base).kind).toBe('burger:classic');
  });
  it('판매하지 않는 레시피는 정확 판정되지 않음', () => {
    const r = identifyBurger(recipe('burger:shrimp'), base);
    expect(r.exact).toBe(false);
  });
});
