import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { safeNextPath } from './next';

describe('登入後的導回路徑（ID-04p）', () => {
  it('[ID-04p] 站內路徑原樣導回：/verify?token=x', () => {
    expect(safeNextPath('/verify?token=x')).toBe('/verify?token=x');
    expect(safeNextPath('/')).toBe('/');
    expect(safeNextPath('/u/abc#top')).toBe('/u/abc#top');
  });

  it('[ID-04p] 站外路徑導回首頁：//evil.example、/\\evil.example、https://evil.example', () => {
    for (const v of ['//evil.example', '/\\evil.example', 'https://evil.example', 'evil.example', 'javascript:alert(1)', '', ' /verify']) {
      expect(safeNextPath(v), JSON.stringify(v)).toBe('/');
    }
  });

  it('[ID-04p] 不是字串（沒有指定、cookie 裡的其他型別）時導回首頁', () => {
    for (const v of [null, undefined, 1, {}, ['/verify']]) expect(safeNextPath(v)).toBe('/');
  });

  it('[ID-04p] 含控制字元的值導回首頁：瀏覽器解析網址時會去掉 TAB、換行，/\\t/evil.example 會變成 //evil.example', () => {
    for (const v of ['/\t/evil.example', '/\n/evil.example', '/\r\n/evil.example', '/\u0000x', '/a\u007fb']) {
      expect(safeNextPath(v), JSON.stringify(v)).toBe('/');
    }
  });

  it('[ID-04p] 任何被接受的值，以站內網址為基準解析後仍在同一個 origin', () => {
    const base = 'https://platform.example';
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 24 }), (tail) => {
        for (const v of [tail, `/${tail}`, `//${tail}`, `/\\${tail}`]) {
          expect(new URL(safeNextPath(v), base).origin).toBe(base);
        }
      }),
    );
  });
});
