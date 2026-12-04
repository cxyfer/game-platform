import { isReportText, REPORT_TEXT_MAX } from './stats';
import type { BotDecision, BotLevel, TimedPreset, TimingPreset } from './types';

export const BOT_LEVELS: readonly BotLevel[] = ['easy', 'normal', 'hard'] as const;
export const TIMED_PRESETS: readonly TimedPreset[] = ['fast', 'standard', 'relaxed'] as const;
export const TIMING_PRESETS: readonly TimingPreset[] = ['fast', 'standard', 'relaxed', 'untimed'] as const;

const LEVEL_FALLBACK: Record<BotLevel, readonly BotLevel[]> = {
  hard: ['hard', 'normal', 'easy'],
  normal: ['normal', 'easy', 'hard'],
  easy: ['easy', 'normal', 'hard'],
};

/** 依規則組宣告的可用等級限制挑選最接近的電腦等級（BOT-04） */
export function resolveBotLevel(requested: BotLevel, allowed?: readonly BotLevel[]): BotLevel {
  if (!allowed || allowed.length === 0 || allowed.includes(requested)) return requested;
  for (const level of LEVEL_FALLBACK[requested]) {
    if (allowed.includes(level)) return level;
  }
  return allowed[0] ?? requested;
}

/** 檢查單一規則組擴充欄位的宣告是否合法（SDK-13b）；回傳問題清單，空陣列代表合格 */
export function rulesetProblems(ruleset: unknown): string[] {
  if (!ruleset || typeof ruleset !== 'object') return ['ruleset must be an object'];
  const r = ruleset as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id : '?';
  const out: string[] = [];

  if (r.botLevels !== undefined) {
    if (!Array.isArray(r.botLevels) || r.botLevels.length === 0) {
      out.push(`ruleset "${id}" botLevels must be a non-empty array`);
    } else {
      const seen = new Set<string>();
      for (const lvl of r.botLevels) {
        if (typeof lvl !== 'string' || !(BOT_LEVELS as readonly string[]).includes(lvl)) {
          out.push(`ruleset "${id}" botLevels has invalid level ${JSON.stringify(lvl)}`);
        } else if (seen.has(lvl)) {
          out.push(`ruleset "${id}" botLevels has duplicate level "${lvl}"`);
        } else {
          seen.add(lvl);
        }
      }
    }
  }

  if (r.groupKey !== undefined && !isReportText(r.groupKey)) {
    out.push(`ruleset "${id}" groupKey must be 1 to ${REPORT_TEXT_MAX} characters`);
  }

  if (r.quickMatchEligible !== undefined && typeof r.quickMatchEligible !== 'boolean') {
    out.push(`ruleset "${id}" quickMatchEligible must be a boolean`);
  }

  if (r.defaultTiming !== undefined && (typeof r.defaultTiming !== 'string' || !(TIMING_PRESETS as readonly string[]).includes(r.defaultTiming))) {
    out.push(`ruleset "${id}" defaultTiming must be fast, standard, relaxed or untimed`);
  }

  if (r.timeBankMs !== undefined && (typeof r.timeBankMs !== 'number' || !Number.isFinite(r.timeBankMs) || r.timeBankMs <= 0)) {
    out.push(`ruleset "${id}" timeBankMs must be a positive finite number`);
  }

  if (r.graceMs !== undefined && (typeof r.graceMs !== 'number' || !Number.isFinite(r.graceMs) || r.graceMs <= 0)) {
    out.push(`ruleset "${id}" graceMs must be a positive finite number`);
  }

  return out;
}

/** 解包電腦策略決策：若符合模組 commandSchema 則視為原始指令直接保留，否則拆解 `{ cmd, recheckAfterMs? }`（SDK-12a） */
export function unpackBotDecision<C>(
  d: BotDecision<C> | null | undefined,
  commandSchema?: { safeParse: (v: unknown) => { success: boolean } },
): { cmd: C | null; recheckAfterMs?: number } {
  if (d === null || d === undefined) return { cmd: null };
  if (commandSchema?.safeParse(d).success) return { cmd: d as C };
  if (typeof d === 'object' && 'cmd' in d && Object.keys(d).every((k) => k === 'cmd' || k === 'recheckAfterMs')) {
    const obj = d as { cmd: C | null; recheckAfterMs?: number };
    return { cmd: obj.cmd, ...(obj.recheckAfterMs !== undefined ? { recheckAfterMs: obj.recheckAfterMs } : {}) };
  }
  return { cmd: d as C };
}
