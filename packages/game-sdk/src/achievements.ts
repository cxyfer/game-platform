import { isReportText, REPORT_TEXT_MAX } from './stats';
import type { AchievementCondition, AchievementDef, StatKeyDef } from './types';

/** 成就分類的合法值（ACH-04）；順序固定，指紋與顯示都用這個順序 */
export const ACHIEVEMENT_CATEGORIES = ['versus', 'other'] as const;

const RESULTS = ['win', 'loss', 'draw'] as const;

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

function conditionProblems(where: string, when: unknown, statKeys: readonly StatKeyDef[]): string[] {
  if (typeof when !== 'object' || when === null) return [`${where}.when must be { result } or { stat, equals }`];
  const w = when as Partial<AchievementCondition> & Record<string, unknown>;
  if ('result' in w) {
    return (RESULTS as readonly unknown[]).includes(w.result) ? [] : [`${where}.when.result must be win, loss or draw`];
  }
  if ('stat' in w) {
    const out: string[] = [];
    const def = statKeys.find((k) => k.key === w.stat);
    if (!def) out.push(`${where}.when.stat ${String(w.stat)} is not declared`);
    else if (def.kind !== 'category') out.push(`${where}.when.stat ${String(w.stat)} must be category`);
    if (!isReportText(w.equals)) out.push(`${where}.when.equals must be 1 to ${REPORT_TEXT_MAX} characters`);
    return out;
  }
  return [`${where}.when must be { result } or { stat, equals }`];
}

function numberStatProblems(where: string, stat: unknown, statKeys: readonly StatKeyDef[]): string[] {
  const def = statKeys.find((k) => k.key === stat);
  if (!def) return [`${where}.counter.stat ${String(stat)} is not declared`];
  return def.kind === 'number' ? [] : [`${where}.counter.stat ${String(stat)} must be number`];
}

/**
 * 檢查遊戲宣告的成就（SDK-08a）：回傳所有問題的描述（空陣列＝合格）。
 * 成就的計算不能丟錯（丟錯會使結算交易回滾、對局卡住），所以不合法的宣告在載入時就擋下。
 * 不丟錯：不是陣列、元素不是物件之類的形狀問題也只回報。
 */
export function achievementProblems(defs: unknown, statKeys: readonly StatKeyDef[] | undefined): string[] {
  if (defs === undefined) return [];
  if (!Array.isArray(defs)) return ['achievements must be an array'];
  const keys = statKeys ?? [];
  const out: string[] = [];
  const seen = new Set<string>();
  defs.forEach((raw: unknown, i) => {
    const where = typeof raw === 'object' && raw !== null && typeof (raw as { id?: unknown }).id === 'string' ? `achievement "${(raw as { id: string }).id}"` : `achievements[${i}]`;
    if (typeof raw !== 'object' || raw === null) {
      out.push(`${where} must be an object`);
      return;
    }
    const d = raw as Partial<AchievementDef> & Record<string, unknown>;
    if (!isReportText(d.id) || d.id.includes(':')) out.push(`${where}: id must be 1 to ${REPORT_TEXT_MAX} characters without ':'`);
    else if (seen.has(d.id)) out.push(`${where}: duplicate id`);
    else seen.add(d.id);
    if (!nonEmpty(d.nameKey)) out.push(`${where}: nameKey must not be empty`);
    if (!nonEmpty(d.descriptionKey)) out.push(`${where}: descriptionKey must not be empty`);

    const cats = d.categories;
    if (!Array.isArray(cats) || cats.length === 0 || cats.some((c) => !(ACHIEVEMENT_CATEGORIES as readonly unknown[]).includes(c)) || new Set(cats).size !== cats.length) {
      out.push(`${where}: categories must be a non-empty list of distinct versus or other`);
    }

    const tiers = d.tiers;
    if (!Array.isArray(tiers) || tiers.length === 0 || tiers.some((t, j) => typeof t !== 'number' || !Number.isFinite(t) || t <= 0 || (j > 0 && t <= (tiers[j - 1] as number)))) {
      out.push(`${where}: tiers must be a non-empty list of positive numbers in strictly increasing order`);
    }

    const c = d.counter as Record<string, unknown> | undefined;
    if (typeof c !== 'object' || c === null) {
      out.push(`${where}: counter must be an object`);
    } else if (c.kind === 'sum' || c.kind === 'best') {
      out.push(...numberStatProblems(where, c.stat, keys));
    } else if (c.kind === 'count') {
      if (c.when !== undefined) out.push(...conditionProblems(where, c.when, keys));
    } else if (c.kind === 'streak') {
      out.push(...conditionProblems(where, c.when, keys));
    } else {
      out.push(`${where}: counter.kind ${String(c.kind)} is not supported for games`);
    }
  });
  return out;
}
