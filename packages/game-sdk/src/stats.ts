import type { StatKeyDef, StatValue } from './types';

export interface StatProblem {
  key: string;
  /** `undeclared`＝沒有宣告；`kind`＝值的種類與宣告不符 */
  reason: 'undeclared' | 'kind';
  /** 宣告的種類（`undeclared` 時沒有） */
  expected?: StatKeyDef['kind'];
}

/** 值是否符合宣告的種類：類別是字串，數值是有限數字 */
export function statValueMatches(kind: StatKeyDef['kind'], value: unknown): boolean {
  return kind === 'category' ? typeof value === 'string' : typeof value === 'number' && Number.isFinite(value);
}

/**
 * 檢查一個座位的統計：回傳所有違規（空陣列＝合格）。
 * 平台（結算入口、託管模組組報告）與測試工具共用這一個判斷（SDK-07a、REPORT-04）。
 */
export function statProblems(defs: readonly StatKeyDef[] | undefined, stats: Record<string, unknown> | undefined): StatProblem[] {
  const out: StatProblem[] = [];
  for (const [key, value] of Object.entries(stats ?? {})) {
    const def = defs?.find((d) => d.key === key);
    if (!def) out.push({ key, reason: 'undeclared' });
    else if (!statValueMatches(def.kind, value)) out.push({ key, reason: 'kind', expected: def.kind });
  }
  return out;
}

/** 只留下宣告過且種類相符的鍵；`dropped` 是被丟棄的鍵（REPORT-04a） */
export function keepDeclaredStats(defs: readonly StatKeyDef[] | undefined, stats: Record<string, unknown> | undefined): { kept: Record<string, StatValue>; dropped: StatProblem[] } {
  const dropped = statProblems(defs, stats);
  const bad = new Set(dropped.map((p) => p.key));
  const kept: Record<string, StatValue> = {};
  for (const [key, value] of Object.entries(stats ?? {})) if (!bad.has(key)) kept[key] = value as StatValue;
  return { kept, dropped };
}

/** 違規的文字描述，給測試工具與 log 用 */
export function describeStatProblem(p: StatProblem): string {
  return p.reason === 'undeclared' ? `${p.key} is not declared` : `${p.key} must be ${p.expected}`;
}
