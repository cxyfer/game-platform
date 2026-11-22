// 追溯檢查的整合測試：在暫存的 git repo 裡建立 spec 與測試，驗證「這次改動碰到哪些變更」的判斷。
// 標題不含方括號編號（會被追溯檢查掃描）；fixture 的測試標題在執行時才組出。
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ScopeConfig } from './lib';
import { runCheck } from './run';

const SCOPE: ScopeConfig = { vitest: { include: ['src/**/*.test.{ts,tsx}'], exclude: ['**/node_modules/**'] }, playwright: { testDir: 'e2e' } };
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'trace-'));
  dirs.push(root);
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: root, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  const write = (rel: string, text: string) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  const spec = (name: string, ...ids: string[]) =>
    write(`openspec/changes/${name}/specs/d/spec.md`, ['## ADDED Requirements', ...ids.map((id) => `### Requirement: ${id} 標題`)].join('\n'));
  const test = (rel: string, ...ids: string[]) => write(rel, ids.map((id) => `it('[${id}] 標題', () => {});`).join('\n'));
  const commit = (msg: string) => {
    git('add', '-A');
    git('commit', '-q', '-m', msg);
  };
  return { root, write, spec, test, commit, git };
}

describe('runCheck：以 base 判斷哪些變更被這次改動修改', () => {
  it('base 之後新增 spec 的變更要求覆蓋；補上測試（含 e2e 與 tsx）後通過', () => {
    const r = repo();
    r.write('README.md', 'x');
    r.commit('base');
    r.git('branch', 'base-ref');
    r.spec('add-thing', 'THING-01', 'THING-02');
    r.test('src/a.test.ts', 'THING-01');
    r.commit('change');
    const first = runCheck({ root: r.root, base: 'base-ref', scope: SCOPE });
    expect(first.noBase).toBe(false);
    expect(first.report.uncovered).toEqual(['THING-02']);
    r.test('e2e/flow.spec.ts', 'THING-02');
    r.test('src/b.test.tsx', 'THING-01');
    expect(runCheck({ root: r.root, base: 'base-ref', scope: SCOPE }).report).toEqual({ uncovered: [], unknown: [] });
  });

  it('base 裡已經有、這次沒動的變更：它的需求不要求覆蓋，測試仍可引用', () => {
    const r = repo();
    r.spec('old-change', 'OLD-01');
    r.commit('base');
    r.git('branch', 'base-ref');
    r.test('src/a.test.ts', 'OLD-01');
    r.write('docs.md', 'unrelated');
    r.commit('unrelated');
    const res = runCheck({ root: r.root, base: 'base-ref', scope: SCOPE });
    expect(res.changes.map((c) => [c.name, c.touched])).toEqual([['old-change', false]]);
    expect(res.report).toEqual({ uncovered: [], unknown: [] });
    // 刪掉引用也不要求
    r.test('src/a.test.ts', 'OLD-99');
    expect(runCheck({ root: r.root, base: 'base-ref', scope: SCOPE }).report.unknown.map((x) => x.id)).toEqual(['OLD-99']);
  });

  it('尚未提交的 spec 修改與新檔案也算被改動；找不到 base 時沒有變更算被改動', () => {
    const r = repo();
    r.write('README.md', 'x');
    r.commit('base');
    r.git('branch', 'base-ref');
    r.spec('wip', 'WIP-01');
    expect(runCheck({ root: r.root, base: 'base-ref', scope: SCOPE }).report.uncovered).toEqual(['WIP-01']);
    const none = runCheck({ root: r.root, base: 'no-such-ref', scope: SCOPE });
    expect(none.noBase).toBe(true);
    expect(none.report.uncovered).toEqual([]);
  });
});
