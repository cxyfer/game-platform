// 需求追溯檢查的核心邏輯（CLAUDE.md「追溯」、變更 extract-platform-from-fogport design 第 4 點）。
// 純函式，不碰檔案系統與 git，方便用 fixture 測試；檔案掃描與 git 在 check.ts。
import { matchesGlob } from 'node:path';

/** 需求編號：大寫領域代號、`-`、兩位數字，加上選用的小寫字母後綴（MATCH-10、MATCH-20a）。
 *  `P-ROOM-04` 這類舊編號與 `SDK-INV-02` 不符合這個格式，所以自然被排除。 */
export const ID_SOURCE = '[A-Z]+-\\d{2}[a-z]?';
const ID_ONLY = new RegExp(`^${ID_SOURCE}$`);

export interface RequirementDelta {
  /** 主 spec：沒有 ADDED／MODIFIED 區段標題時，所有需求標題都算在這裡 */
  plain: string[];
  added: string[];
  modified: string[];
  removed: string[];
  renamed: Array<{ from: string; to: string }>;
}

/** 解析 spec.md（主 spec 或變更的 delta）裡的需求編號 */
export function parseSpec(markdown: string): RequirementDelta {
  const out: RequirementDelta = { plain: [], added: [], modified: [], removed: [], renamed: [] };
  type Section = 'plain' | 'added' | 'modified' | 'removed' | 'renamed';
  let section = 'plain' as Section;
  let pendingFrom: string | null = null;
  let fence = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence;
    if (fence) continue;
    const sec = line.match(/^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements\s*$/);
    if (sec) {
      section = sec[1]!.toLowerCase() as Section;
      continue;
    }
    if (/^##\s+/.test(line) && !/^###/.test(line)) section = 'plain';
    if (section === 'renamed') {
      const from = line.match(new RegExp(`FROM:.*Requirement:\\s*(${ID_SOURCE})`));
      const to = line.match(new RegExp(`TO:.*Requirement:\\s*(${ID_SOURCE})`));
      if (from) pendingFrom = from[1]!;
      if (to && pendingFrom) {
        out.renamed.push({ from: pendingFrom, to: to[1]! });
        pendingFrom = null;
      }
      continue;
    }
    const req = line.match(new RegExp(`^###\\s+Requirement:\\s*(${ID_SOURCE})(?:\\s|$)`));
    if (req) out[section === 'plain' ? 'plain' : section].push(req[1]!);
  }
  return out;
}

/** 一個進行中的變更；touched＝這次的改動（PR 或本機未推送的提交）新增或修改了它的 spec */
export interface ChangeSpec extends Omit<RequirementDelta, 'plain'> {
  name: string;
  touched: boolean;
}

export interface Sets {
  /** 每個都至少要有一個測試引用 */
  required: Set<string>;
  /** 測試可以引用的編號（有效 spec） */
  known: Set<string>;
}

/**
 * 有效 spec（design 第 4 點）：
 * - 起點是主 spec；加上所有進行中變更的 ADDED、MODIFIED 與 RENAMED 的新編號。
 * - REMOVED 與 RENAMED 的舊編號只在 touched 的變更上套用；其他變更的舊編號保留。
 * - 覆蓋要求：主 spec 的需求，加上 touched 變更的 ADDED、MODIFIED、RENAMED 新編號，扣掉 touched 變更移除的；
 *   其他進行中變更的需求不要求覆蓋，只用來確認引用的編號存在。
 */
export function computeSets(main: string[], changes: ChangeSpec[]): Sets {
  const known = new Set(main);
  const required = new Set(main);
  for (const c of changes) {
    const fresh = [...c.added, ...c.modified, ...c.renamed.map((r) => r.to)];
    for (const id of fresh) known.add(id);
    if (c.touched) for (const id of fresh) required.add(id);
  }
  for (const c of changes) {
    if (!c.touched) continue;
    for (const id of [...c.removed, ...c.renamed.map((r) => r.from)]) {
      known.delete(id);
      required.delete(id);
    }
  }
  return { required, known };
}

const TITLE_CALL = /\b(?:it|test|describe)(?:\.(?:only|skip|todo|fixme|concurrent|sequential|serial|parallel|describe))*\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;

export interface TestRef {
  id: string;
  file: string;
  line: number;
}

/** 從測試原始碼的標題字串取出方括號內的需求編號：`[ROOM-04] 房主離開時移交` */
export function extractRefs(file: string, source: string): TestRef[] {
  const refs: TestRef[] = [];
  for (const m of source.matchAll(TITLE_CALL)) {
    const title = m[2]!;
    const line = source.slice(0, m.index).split('\n').length;
    for (const b of title.matchAll(/\[([^\]]+)\]/g)) if (ID_ONLY.test(b[1]!)) refs.push({ id: b[1]!, file, line });
  }
  return refs;
}

export interface ScopeConfig {
  /** vitest 的 test.include／test.exclude（相對 repo 根目錄的 glob） */
  vitest: { include: string[]; exclude: string[] };
  /** Playwright 的 testDir 與 testMatch；testMatch 省略時用 Playwright 的預設 */
  playwright: { testDir: string; testMatch?: string[] };
}

export const PLAYWRIGHT_DEFAULT_MATCH = '**/*.@(spec|test).?(c|m)[jt]s?(x)';

/** 掃描範圍與測試實際執行的範圍一致：vitest 涵蓋的檔案加上 Playwright testDir 底下符合 testMatch 的檔案 */
export function inScope(rel: string, cfg: ScopeConfig): boolean {
  const norm = rel.split('\\').join('/');
  if (cfg.vitest.include.some((g) => matchesGlob(norm, g)) && !cfg.vitest.exclude.some((g) => matchesGlob(norm, g))) return true;
  const dir = cfg.playwright.testDir.replace(/^\.\//, '').replace(/\/$/, '');
  if (norm !== dir && !norm.startsWith(`${dir}/`)) return false;
  const inDir = dir === '' ? norm : norm.slice(dir.length + 1);
  return (cfg.playwright.testMatch ?? [PLAYWRIGHT_DEFAULT_MATCH]).some((g) => matchesGlob(inDir, g));
}

export interface Report {
  uncovered: string[];
  unknown: TestRef[];
}

export function check(sets: Sets, refs: TestRef[]): Report {
  const cited = new Set(refs.map((r) => r.id));
  return {
    uncovered: [...sets.required].filter((id) => !cited.has(id)).sort(),
    unknown: refs.filter((r) => !sets.known.has(r.id)),
  };
}
