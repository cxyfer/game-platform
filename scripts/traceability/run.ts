// 追溯檢查的組裝：讀 spec、掃測試、用 git 判斷這次改動碰到哪些變更的 spec。
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { check, computeSets, extractRefs, inScope, parseSpec, type ChangeSpec, type Report, type ScopeConfig, type Sets, type TestRef } from './lib';

const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.worktrees', '.tmp', 'test-results', 'playwright-report', 'coverage']);

function git(root: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

/** 這次改動碰到的檔案：和 base 的 merge-base 比較（含尚未提交的修改與新檔案）；找不到 base 回傳 null */
export function changedFiles(root: string, base: string | null): Set<string> | null {
  if (!base || git(root, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]) === null) return null;
  const mb = git(root, ['merge-base', 'HEAD', base])?.trim() || base;
  const diff = git(root, ['diff', '--name-only', mb]);
  if (diff === null) return null;
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard']) ?? '';
  return new Set([...diff.split('\n'), ...untracked.split('\n')].filter(Boolean));
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

export function loadSpecs(root: string, changed: Set<string> | null): { main: string[]; changes: ChangeSpec[] } {
  const main: string[] = [];
  const specsDir = join(root, 'openspec/specs');
  if (existsSync(specsDir)) {
    for (const d of readdirSync(specsDir)) {
      const f = join(specsDir, d, 'spec.md');
      if (existsSync(f)) main.push(...parseSpec(readFileSync(f, 'utf8')).plain);
    }
  }
  const changes: ChangeSpec[] = [];
  const changesDir = join(root, 'openspec/changes');
  if (existsSync(changesDir)) {
    for (const name of readdirSync(changesDir)) {
      if (name === 'archive' || !statSync(join(changesDir, name)).isDirectory()) continue;
      const c: ChangeSpec = { name, touched: false, added: [], modified: [], removed: [], renamed: [] };
      const sd = join(changesDir, name, 'specs');
      if (existsSync(sd)) {
        for (const d of readdirSync(sd)) {
          const f = join(sd, d, 'spec.md');
          if (!existsSync(f)) continue;
          const doc = parseSpec(readFileSync(f, 'utf8'));
          c.added.push(...doc.added);
          c.modified.push(...doc.modified);
          c.removed.push(...doc.removed);
          c.renamed.push(...doc.renamed);
          if (changed?.has(relative(root, f).split('\\').join('/'))) c.touched = true;
        }
      }
      changes.push(c);
    }
  }
  return { main, changes };
}

export interface RunResult {
  report: Report;
  sets: Sets;
  refs: TestRef[];
  files: number;
  mainCount: number;
  changes: ChangeSpec[];
  /** base 找不到：沒有任何變更算被這次改動修改 */
  noBase: boolean;
}

export function runCheck(opts: { root: string; base: string | null; scope: ScopeConfig }): RunResult {
  const changed = changedFiles(opts.root, opts.base);
  const { main, changes } = loadSpecs(opts.root, changed);
  const sets = computeSets(main, changes);
  const refs: TestRef[] = [];
  let files = 0;
  for (const abs of walk(opts.root)) {
    const rel = relative(opts.root, abs).split('\\').join('/');
    if (!inScope(rel, opts.scope)) continue;
    files++;
    refs.push(...extractRefs(rel, readFileSync(abs, 'utf8')));
  }
  return { report: check(sets, refs), sets, refs, files, mainCount: main.length, changes, noBase: changed === null };
}
