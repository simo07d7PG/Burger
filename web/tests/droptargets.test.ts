import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * 67라운드에서 안내는 "배달 선반으로 끌어요"인데 선반에 data-drop이 없던 버그가 있었습니다.
 * 각 화면이 놓기 판정에서 확인하는 자리 이름은 실제로 그 화면에 data-drop으로 그려져야 합니다.
 */
const VIEWS = ['boardView', 'fryView', 'counterView'];
const read = (f: string) => readFileSync(new URL(`../src/ui/${f}.ts`, import.meta.url), 'utf8');

describe('놓는 자리 점검', () => {
  for (const v of VIEWS) {
    it(`${v}: 판정하는 자리는 모두 data-drop으로 그려진다`, () => {
      const src = read(v);
      const rendered = new Set([...src.matchAll(/data-drop="([a-z]+)/g)].map((m) => m[1]));
      const checked = new Set([...src.matchAll(/\b(?:tk|k) [!=]== '([a-z]+)'/g)].map((m) => m[1]));
      // 손님 종류 등 놓기와 무관한 비교는 빼고, 놓기 판정 이름만
      const NOT_DROPS = new Set(['critic', 'group', 'kid', 'regular', 'influencer', 'rush', 'ping', 'pack']);
      const missing = [...checked].filter((x) => !NOT_DROPS.has(x) && !rendered.has(x));
      expect(missing).toEqual([]);
    });
  }

  it('코치가 가리키는 물건(data-src)은 화면에 있다', () => {
    const coach = readFileSync(new URL('../src/ui/coach.ts', import.meta.url), 'utf8');
    const all = VIEWS.map(read).join('\n');
    const srcs = new Set([...coach.matchAll(/data-src="([a-z]+):/g)].map((m) => m[1]));
    // 템플릿으로 고르는 경우(예: ${SAUCES.has(b) ? 'sauce' : 'ing'}:)도 인정
    const missing = [...srcs].filter((s) => !all.includes(`data-src="${s}:`) && !all.includes(`? '${s}' :`));
    expect(missing).toEqual([]);
  });
});
