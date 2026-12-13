import { describe, expect, it } from 'vitest';
import { MENU } from '../src/data';
import { identifyBurger, editDistance } from '../src/stations/identify';
import { recipeWithMod, kindName } from '../src/shared/orders';

const base = MENU.burgers.filter((b) => b.unlock === 'base');
const recipe = (id: string) => MENU.burgers.find((b) => b.id === id)!.recipe;

describe('버거 판별', () => {
  it('레시피와 같으면 그 버거', () => {
    expect(identifyBurger(recipe('burger:cheese'), base)).toEqual({ kind: 'burger:cheese', exact: true });
    expect(identifyBurger(recipe('burger:deluxe'), base)).toEqual({ kind: 'burger:deluxe', exact: true });
  });
  it('번 사이 재료 순서는 상관없음', () => {
    const swapped = ['bun_bottom', 'mayo', 'lettuce', 'tomato', 'patty_big', 'onion', 'bun_top'];
    expect(identifyBurger(swapped, base)).toEqual({ kind: 'burger:deluxe', exact: true });
  });
  it('토핑 하나가 빠지거나 더해지면 변형 버거', () => {
    expect(identifyBurger(['bun_bottom', 'patty_chicken', 'mayo', 'bun_top'], base)).toEqual({ kind: 'burger:chicken|-lettuce', exact: true });
    expect(identifyBurger([...recipe('burger:cheese').slice(0, -1), 'cheese', 'bun_top'], base)).toEqual({ kind: 'burger:cheese|+cheese', exact: true });
    expect(kindName('burger:chicken|-lettuce')).toBe('치킨 버거 (양상추 빼기)');
  });
  it('둘 이상 다르거나 패티가 다르면 불량', () => {
    expect(identifyBurger(['bun_bottom', 'patty_chicken', 'bun_top'], base).exact).toBe(false);
    const wrongPatty = ['bun_bottom', 'patty_big', 'pickle', 'ketchup', 'bun_top'];
    expect(identifyBurger(wrongPatty, base).exact).toBe(false);
  });
  it('번이 빠지면 불량', () => {
    expect(identifyBurger(recipe('burger:cheese').slice(0, -1), base).exact).toBe(false);
  });
  it('클래식 + 치즈는 치즈버거(변형보다 정확한 레시피 우선)', () => {
    const s = ['bun_bottom', 'patty_beef', 'cheese', 'pickle', 'ketchup', 'bun_top'];
    expect(identifyBurger(s, base)).toEqual({ kind: 'burger:cheese', exact: true });
  });
  it('판매하지 않는 레시피는 정확 판정되지 않음', () => {
    expect(identifyBurger(recipe('burger:shrimp'), base).kind).not.toBe('burger:shrimp');
  });
  it('변형 레시피 만들기', () => {
    expect(recipeWithMod(recipe('burger:classic'), '-pickle')).toEqual(['bun_bottom', 'patty_beef', 'ketchup', 'bun_top']);
    expect(recipeWithMod(recipe('burger:classic'), '+cheese').at(-2)).toBe('cheese');
    expect(editDistance(['a', 'b'], ['b', 'a'])).toBe(2);
  });
});
