// 需求追溯檢查：spec 裡每個編號至少有一個測試引用，測試引用的編號必須存在於有效 spec。
// 用法：pnpm trace [--base <ref>]
//   base 是判斷「這次改動新增或修改了哪些變更的 spec」的比較基準；預設 origin/main，
//   CI 的 PR 傳 origin/<base>，push 到 main 傳 github.event.before。找不到 base 時沒有變更算被改到。
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ScopeConfig } from './lib';
import { runCheck } from './run';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** 範圍從 vitest 與 Playwright 的設定讀取，不另外寫死 glob */
async function loadScope(): Promise<ScopeConfig> {
  const vitest = (await import(pathToFileURL(join(ROOT, 'vitest.config.ts')).href)).default as { test?: { include?: string[]; exclude?: string[] } };
  const pw = (await import(pathToFileURL(join(ROOT, 'playwright.config.ts')).href)).default as { testDir?: string; testMatch?: string | RegExp | Array<string | RegExp> };
  return {
    vitest: { include: vitest.test?.include ?? ['**/*.{test,spec}.?(c|m)[jt]s?(x)'], exclude: vitest.test?.exclude ?? ['**/node_modules/**', '**/dist/**'] },
    playwright: { testDir: pw.testDir ?? '.', testMatch: pw.testMatch === undefined ? undefined : [pw.testMatch].flat().map(String) },
  };
}

const i = process.argv.indexOf('--base');
const base = (i >= 0 ? process.argv[i + 1] : process.env.TRACE_BASE) ?? 'origin/main';
const r = runCheck({ root: ROOT, base, scope: await loadScope() });

if (r.noBase) console.warn(`找不到比較基準 ${base}：沒有任何變更算「被這次改動修改」，只檢查主 spec 與引用的編號是否存在`);
console.log(`掃描 ${r.files} 個測試檔；主 spec ${r.mainCount} 條需求；進行中的變更 ${r.changes.length} 個（被這次改動修改：${r.changes.filter((c) => c.touched).map((c) => c.name).join('、') || '無'}）`);
console.log(`要求覆蓋 ${r.sets.required.size} 條，測試引用 ${new Set(r.refs.map((x) => x.id)).size} 個不同的編號`);
for (const id of r.report.uncovered) console.error(`✗ 沒有測試引用：${id}`);
for (const x of r.report.unknown) console.error(`✗ 引用了不存在的編號：${x.id}（${x.file}:${x.line}）`);
if (r.report.uncovered.length || r.report.unknown.length) process.exit(1);
console.log('✓ 追溯檢查通過');
