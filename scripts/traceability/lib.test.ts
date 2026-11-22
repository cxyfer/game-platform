// 追溯檢查本身的測試：用 fixture 字串與暫存資料夾，不依賴 repo 目前的 spec 與測試狀態。
// 注意：這個檔案本身也會被追溯檢查掃描，所以測試標題不能出現方括號包住的需求編號；
// fixture 裡的標題一律在執行時才組出來。
import { describe, expect, it } from 'vitest';
import { check, computeSets, extractRefs, inScope, parseSpec, type ChangeSpec, type ScopeConfig, type TestRef } from './lib';

/** fixture：執行時才組出帶編號的測試標題 */
const titled = (...ids: string[]) => ids.map((id) => `it('[${id}] 標題', () => {});`).join('\n');
const refsOf = (...ids: string[]): TestRef[] => extractRefs('fixture.test.ts', titled(...ids));

const change = (name: string, over: Partial<ChangeSpec> = {}): ChangeSpec => ({ name, touched: false, added: [], modified: [], removed: [], renamed: [], ...over });

describe('parseSpec', () => {
  it('主 spec：每個需求標題的編號，含字母後綴；程式碼區塊內的標題不算', () => {
    const md = ['## Requirements', '### Requirement: ROOM-04 房主離開時移交', '### Requirement: MATCH-20a 拆開的需求', '```', '### Requirement: FAKE-99 範例', '```', '### Requirement: 沒有編號的標題'].join('\n');
    expect(parseSpec(md).plain).toEqual(['ROOM-04', 'MATCH-20a']);
  });

  it('delta：ADDED、MODIFIED、REMOVED、RENAMED 各自歸類', () => {
    const md = [
      '## ADDED Requirements',
      '### Requirement: A-01 新增',
      '## MODIFIED Requirements',
      '### Requirement: A-02 修改',
      '## REMOVED Requirements',
      '### Requirement: A-03 移除',
      '## RENAMED Requirements',
      '- FROM: `### Requirement: A-04 舊名`',
      '- TO: `### Requirement: A-05 新名`',
    ].join('\n');
    expect(parseSpec(md)).toEqual({ plain: [], added: ['A-01'], modified: ['A-02'], removed: ['A-03'], renamed: [{ from: 'A-04', to: 'A-05' }] });
  });
});

describe('extractRefs', () => {
  it('只讀測試標題方括號內的編號；內文、括號與舊編號、SDK 不變式都不算', () => {
    const src = [
      titled('ROOM-04', 'MATCH-20a'),
      `describe('群組 [${'ROOM-05'}]', () => { test.skip('[${'ROOM-06'}] 略過的測試', () => {}); });`,
      "it('舊編號 P-ROOM-04（P-ROOM-05）[P-ROOM-06] 不算', () => {});",
      "it('[SDK-INV-02] 不變式不算', () => {});",
      "it('內文 ROOM-07 不算', () => { const x = '[ROOM-08]'; });",
    ].join('\n');
    expect(extractRefs('a.test.ts', src).map((r) => r.id)).toEqual(['ROOM-04', 'MATCH-20a', 'ROOM-05', 'ROOM-06']);
  });

  it('回報檔名與行號', () => {
    expect(extractRefs('a.test.ts', `\n\n${titled('ROOM-04')}`)).toEqual([{ id: 'ROOM-04', file: 'a.test.ts', line: 3 }]);
  });
});

describe('inScope：掃描範圍與測試執行範圍一致', () => {
  const cfg: ScopeConfig = {
    vitest: { include: ['{apps,packages}/**/*.test.{ts,tsx}'], exclude: ['**/node_modules/**', '**/dist/**'] },
    playwright: { testDir: 'e2e' },
  };
  it('vitest：.test.tsx 也掃到，node_modules 與 dist 不掃', () => {
    expect(inScope('apps/web/src/a.test.tsx', cfg)).toBe(true);
    expect(inScope('apps/web/src/a.test.ts', cfg)).toBe(true);
    expect(inScope('apps/web/node_modules/x/a.test.ts', cfg)).toBe(false);
    expect(inScope('apps/web/dist/a.test.ts', cfg)).toBe(false);
    expect(inScope('apps/web/src/a.ts', cfg)).toBe(false);
    expect(inScope('tools/a.test.ts', cfg)).toBe(false);
  });
  it('Playwright：testDir 底下符合預設 testMatch 的檔案都掃，包含子資料夾；testDir 以外不掃', () => {
    expect(inScope('e2e/smoke.spec.ts', cfg)).toBe(true);
    expect(inScope('e2e/flows/join.spec.tsx', cfg)).toBe(true);
    expect(inScope('e2e/helpers.ts', cfg)).toBe(false);
    expect(inScope('other/smoke.spec.ts', cfg)).toBe(false);
  });
  it('Playwright：有設定 testMatch 時用它，不用預設', () => {
    const custom: ScopeConfig = { ...cfg, playwright: { testDir: 'e2e', testMatch: ['**/*.e2e.ts'] } };
    expect(inScope('e2e/a.e2e.ts', custom)).toBe(true);
    expect(inScope('e2e/smoke.spec.ts', custom)).toBe(false);
  });
});

describe('追溯規則（computeSets＋check）', () => {
  it('缺測試：主 spec 的需求沒有測試引用時失敗', () => {
    const sets = computeSets(['ROOM-04', 'ROOM-05'], []);
    expect(check(sets, refsOf('ROOM-04'))).toEqual({ uncovered: ['ROOM-05'], unknown: [] });
  });

  it('引用不存在的編號：算未知', () => {
    const sets = computeSets(['ROOM-04'], []);
    const r = check(sets, refsOf('ROOM-04', 'ROOM-99'));
    expect(r.uncovered).toEqual([]);
    expect(r.unknown.map((x) => x.id)).toEqual(['ROOM-99']);
  });

  it('帶字母後綴的編號：MATCH-20a 能對上，也只對得上 MATCH-20a', () => {
    const sets = computeSets(['MATCH-20', 'MATCH-20a'], []);
    expect(check(sets, refsOf('MATCH-20a'))).toEqual({ uncovered: ['MATCH-20'], unknown: [] });
    expect(check(sets, refsOf('MATCH-20', 'MATCH-20a'))).toEqual({ uncovered: [], unknown: [] });
  });

  it('舊編號與 SDK 不變式：不要求也不當成未知', () => {
    const sets = computeSets(['ROOM-04'], []);
    const refs = extractRefs('a.test.ts', [titled('ROOM-04'), "it('舊編號（P-ROOM-04）與 [SDK-INV-02] 不變式', () => {});"].join('\n'));
    expect(check(sets, refs)).toEqual({ uncovered: [], unknown: [] });
  });

  it('進行中變更 ADDED 的需求被測試引用：不算未知；被這次改動修改的變更才要求覆蓋', () => {
    const touched = [change('c', { added: ['NEW-01', 'NEW-02'], touched: true })];
    expect(check(computeSets([], touched), refsOf('NEW-01'))).toEqual({ uncovered: ['NEW-02'], unknown: [] });
    const untouched = [change('c', { added: ['NEW-01', 'NEW-02'] })];
    expect(check(computeSets([], untouched), refsOf('NEW-01'))).toEqual({ uncovered: [], unknown: [] });
  });

  it('其他進行中變更的需求不要求覆蓋', () => {
    const sets = computeSets(['ROOM-04'], [change('other', { added: ['OTHER-01'], modified: ['OTHER-02'] })]);
    expect(check(sets, refsOf('ROOM-04'))).toEqual({ uncovered: [], unknown: [] });
  });

  it('這次改動碰到的變更 REMOVED 的需求：被測試引用時算未知', () => {
    const sets = computeSets(['ROOM-04', 'ROOM-05'], [change('c', { removed: ['ROOM-05'], touched: true })]);
    const r = check(sets, refsOf('ROOM-04', 'ROOM-05'));
    expect(r.unknown.map((x) => x.id)).toEqual(['ROOM-05']);
  });

  it('其他進行中變更 REMOVED 或 RENAMED 的舊編號：仍被接受，新編號也一併加入', () => {
    const others = [change('c1', { removed: ['ROOM-05'] }), change('c2', { renamed: [{ from: 'ROOM-06', to: 'ROOM-60' }] })];
    const sets = computeSets(['ROOM-04', 'ROOM-05', 'ROOM-06'], others);
    expect(check(sets, refsOf('ROOM-04', 'ROOM-05', 'ROOM-06', 'ROOM-60'))).toEqual({ uncovered: [], unknown: [] });
  });

  it('主 spec 需求的最後一個測試被刪除：失敗', () => {
    const sets = computeSets(['ROOM-04'], [change('unrelated', { added: ['X-01'] })]);
    expect(check(sets, []).uncovered).toEqual(['ROOM-04']);
  });

  it('這次改動碰到的變更 REMOVED 了主 spec 的需求、並一起刪掉它的測試：通過', () => {
    const sets = computeSets(['ROOM-04', 'ROOM-05'], [change('c', { removed: ['ROOM-05'], touched: true })]);
    expect(check(sets, refsOf('ROOM-04'))).toEqual({ uncovered: [], unknown: [] });
  });

  it('RENAMED：被改動碰到時舊編號不再有效、新編號要求覆蓋', () => {
    const sets = computeSets(['ROOM-06'], [change('c', { renamed: [{ from: 'ROOM-06', to: 'ROOM-60' }], touched: true })]);
    expect(check(sets, refsOf('ROOM-06'))).toMatchObject({ uncovered: ['ROOM-60'] });
    expect(check(sets, refsOf('ROOM-60'))).toEqual({ uncovered: [], unknown: [] });
  });
});
