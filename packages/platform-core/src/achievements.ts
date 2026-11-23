import { canonical, type AchievementCategory, type AchievementCounter, type AchievementDef } from '@platform/game-sdk';
import type { MatchReport, ReportSeat } from '@platform/protocol';
import { sha256 } from './util';

/**
 * 成就（ADR-0003、`openspec/specs/ach`）。這個檔案只有純函式：定義、目錄、計數器的推進、解鎖判斷與重播。
 * 資料庫的讀寫在 `achievements-store.ts`；即時結算與重算都呼叫同一個 `settleAchievements`，
 * 所以成就定義沒有改變時，兩邊的結果一定一致（ACH-11）。
 * 這裡的函式一律不丟錯：丟錯會使結算交易回滾、對局卡住。
 */

/** 去重型只有平台成就能用（SDK-08a）：玩過的不同遊戲，或有結算對局的不同 UTC 日 */
export type PlatformCounter = AchievementCounter | { kind: 'distinct'; of: 'game' | 'day' };

/** 目錄裡的一個成就：全平台識別字加上定義 */
export interface CatalogEntry {
  /** 平台成就 `platform:<id>`、遊戲成就 `<遊戲 id>:<id>`（ACH-01） */
  id: string;
  scope: 'platform' | 'game';
  gameId: string | null;
  nameKey: string;
  descriptionKey: string;
  categories: readonly AchievementCategory[];
  counter: PlatformCounter;
  tiers: readonly number[];
}

const platform = (id: string, counter: PlatformCounter, tiers: number[], categories: readonly AchievementCategory[] = ['versus', 'other']): CatalogEntry => ({
  id: `platform:${id}`,
  scope: 'platform',
  gameId: null,
  nameKey: `ach.platform.${id}`,
  descriptionKey: `ach.platform.${id}.desc`,
  categories,
  counter,
  tiers,
});

/** 平台成就（ACH-08）；門檻只是起點，之後調整由啟動時的重算處理（ACH-12） */
export const PLATFORM_ACHIEVEMENTS: readonly CatalogEntry[] = [
  platform('games-played', { kind: 'count' }, [1, 10, 100]),
  platform('wins', { kind: 'count', when: { result: 'win' } }, [1, 10, 50]),
  platform('versus-wins', { kind: 'count', when: { result: 'win' } }, [1, 10, 50], ['versus']),
  platform('games-variety', { kind: 'distinct', of: 'game' }, [2, 3, 5]),
  platform('active-days', { kind: 'distinct', of: 'day' }, [3, 7, 30]),
];

/** 平台成就加上各遊戲（目前規則版本）宣告的成就 */
export function buildCatalog(games: ReadonlyArray<{ id: string; achievements?: readonly AchievementDef[] }>): CatalogEntry[] {
  const out: CatalogEntry[] = [...PLATFORM_ACHIEVEMENTS];
  for (const g of games) {
    for (const a of g.achievements ?? []) {
      out.push({ id: `${g.id}:${a.id}`, scope: 'game', gameId: g.id, nameKey: a.nameKey, descriptionKey: a.descriptionKey, categories: a.categories, counter: a.counter, tiers: a.tiers });
    }
  }
  return out;
}

/** 依註冊表（各遊戲目前的規則版本）組成就目錄；即時結算與重算用同一份定義（ACH-11） */
export const catalogOf = (registry: { list(): ReadonlyArray<{ id: string; achievements?: readonly AchievementDef[] }> }): CatalogEntry[] => buildCatalog(registry.list());

/** 目前成就定義的指紋（ACH-12）：與順序無關，任何定義的改變都會讓它不同 */
export function catalogFingerprint(entries: readonly CatalogEntry[]): string {
  return sha256(canonical([...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))));
}

/** 一位玩家在一個成就的計數狀態；`seen` 只有去重型才有（遊戲 id 或 UTC 日編號） */
export interface AchState {
  value: number;
  seen?: Array<string | number>;
}

export interface Unlock {
  userId: string;
  achievementId: string;
  /** 第幾級，從 1 開始 */
  tier: number;
  matchId: string;
  seq: number;
  unlockedAt: number;
}

export interface ProgressUpdate {
  userId: string;
  achievementId: string;
  state: AchState;
  /** 造成這次更新的報告的結算序號 */
  seq: number;
}

const DAY_MS = 86_400_000;

/** 這份報告計不計入這個成就：正常結束、分類在宣告內、範圍相符（ACH-01a、ACH-04、ACH-05） */
export function counts(entry: CatalogEntry, report: MatchReport): boolean {
  return report.endReason === 'completed' && entry.categories.includes(report.category) && (entry.scope === 'platform' || entry.gameId === report.gameId);
}

function satisfied(when: Extract<AchievementCounter, { kind: 'count' }>['when'], seat: ReportSeat): boolean {
  if (!when) return true;
  if ('result' in when) return seat.result === when.result;
  return seat.stats[when.stat] === when.equals;
}

const numberStat = (seat: ReportSeat, key: string): number | null => {
  const v = seat.stats[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};

/** 推進一場對局後的計數狀態（純函式；呼叫端已確認這場對局計入這個成就） */
export function advance(entry: Pick<CatalogEntry, 'counter'>, state: AchState | null, seat: ReportSeat, ctx: { gameId: string; settledAt: number }): AchState {
  const prev: AchState = state ?? { value: 0 };
  const c = entry.counter;
  switch (c.kind) {
    case 'count':
      return satisfied(c.when, seat) ? { value: prev.value + 1 } : prev;
    case 'streak':
      return { value: satisfied(c.when, seat) ? prev.value + 1 : 0 };
    case 'sum': {
      const n = numberStat(seat, c.stat);
      const sum = n === null ? NaN : prev.value + n;
      return Number.isFinite(sum) ? { value: sum } : prev; // 溢位成無限大時不改變，canonical 不接受非有限數字
    }
    case 'best': {
      const n = numberStat(seat, c.stat);
      return n === null ? prev : { value: Math.max(prev.value, n) };
    }
    case 'distinct': {
      const item = c.of === 'game' ? ctx.gameId : Math.floor(ctx.settledAt / DAY_MS);
      const seen = prev.seen ?? [];
      return seen.includes(item) ? prev : { value: seen.length + 1, seen: [...seen, item] };
    }
    default:
      return prev; // 未知的計數器（不應該發生，載入時已檢查）：不改變，不丟錯
  }
}

export interface AchReader {
  (userId: string, achievementId: string): { state: AchState | null; unlocked: ReadonlySet<number> };
}

/** 報告裡的真人玩家，每位只取第一個座位（ACH-13） */
export function humanSeats(report: MatchReport): Array<{ userId: string; seat: ReportSeat }> {
  const seen = new Set<string>();
  const out: Array<{ userId: string; seat: ReportSeat }> = [];
  for (const seat of report.seats) {
    if (seat.participant.kind !== 'user' || seen.has(seat.participant.userId)) continue;
    seen.add(seat.participant.userId);
    out.push({ userId: seat.participant.userId, seat });
  }
  return out;
}

/**
 * 一份報告對所有成就的影響：回傳有變化的進度與新解鎖的級別（ACH-02、ACH-03、ACH-07）。
 * 只用 `read` 讀取目前的狀態，不寫任何東西；即時結算與重播共用。
 */
export function settleAchievements(
  entries: readonly CatalogEntry[],
  report: MatchReport,
  seq: number,
  settledAt: number,
  read: AchReader,
): { progress: ProgressUpdate[]; unlocks: Unlock[] } {
  const progress: ProgressUpdate[] = [];
  const unlocks: Unlock[] = [];
  if (report.endReason !== 'completed') return { progress, unlocks };
  const live = entries.filter((e) => counts(e, report));
  if (!live.length) return { progress, unlocks };
  for (const { userId, seat } of humanSeats(report)) {
    for (const entry of live) {
      const { state, unlocked } = read(userId, entry.id);
      const next = advance(entry, state, seat, { gameId: report.gameId, settledAt });
      if (canonical(next) !== canonical(state ?? { value: 0 })) progress.push({ userId, achievementId: entry.id, state: next, seq });
      entry.tiers.forEach((threshold, i) => {
        if (next.value >= threshold && !unlocked.has(i + 1)) unlocks.push({ userId, achievementId: entry.id, tier: i + 1, matchId: report.matchId, seq, unlockedAt: settledAt });
      });
    }
  }
  return { progress, unlocks };
}

/** 依序號由小到大重播歷史報告（呼叫端負責排序；換季紀錄不影響成就，ACH-14，所以不是輸入） */
export function replayAchievements(
  entries: readonly CatalogEntry[],
  history: ReadonlyArray<{ seq: number; settledAt: number; report: MatchReport }>,
): { progress: ProgressUpdate[]; unlocks: Unlock[] } {
  const states = new Map<string, ProgressUpdate>();
  const unlocked = new Map<string, Set<number>>();
  const unlocks: Unlock[] = [];
  for (const h of history) {
    const res = settleAchievements(entries, h.report, h.seq, h.settledAt, (u, a) => ({ state: states.get(`${u}|${a}`)?.state ?? null, unlocked: unlocked.get(`${u}|${a}`) ?? new Set() }));
    for (const p of res.progress) states.set(`${p.userId}|${p.achievementId}`, p);
    for (const u of res.unlocks) {
      const k = `${u.userId}|${u.achievementId}`;
      unlocked.set(k, (unlocked.get(k) ?? new Set()).add(u.tier));
      unlocks.push(u);
    }
  }
  return { progress: [...states.values()], unlocks };
}
