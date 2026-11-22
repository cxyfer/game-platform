import type { MatchReport } from '@platform/protocol';
import type { Db, DbOrTx } from './db/schema';
import { DEFAULT_RATING_STATE, ladderFor, ladderIdOf, rateSeats, seasonReset, type RatingState } from './rating';
import { lockSettlement } from './sequence';

/**
 * 積分重算（REPORT-09、REPORT-13）：依結算序號把歷史報告與換季紀錄重播一遍，在記憶體裡累積積分。
 * 重播用的 `rateSeats`、`seasonReset` 與即時結算是同一組純函式，所以計算規則沒有改變時結果一定一致；
 * 計算規則改變之後，只要重新套用，就能把全部積分與積分紀錄依新規則重寫。
 */

export type HistoryItem =
  | { kind: 'report'; seq: number; settledAt: number; report: MatchReport }
  | { kind: 'season'; seq: number; at: number; gameId: string; fromSeasonId: string | null; toSeasonId: string };

export interface ReplayedRating extends RatingState {
  ladderId: string;
  userId: string;
  updatedAt: number;
}

export interface ReplayedEvent {
  seq: number;
  matchId: string;
  userId: string;
  ladderId: string;
  muBefore: number;
  sigmaBefore: number;
  muAfter: number;
  sigmaAfter: number;
  gamesAfter: number;
  createdAt: number;
}

interface LadderState {
  gameId: string;
  family: string;
  seasonId: string;
  users: Map<string, RatingState & { updatedAt: number }>;
}

/** 純函式：依序號由小到大重播（呼叫端負責排序） */
export function replayHistory(items: readonly HistoryItem[]): { ratings: ReplayedRating[]; events: ReplayedEvent[]; ladders: Array<{ id: string; gameId: string; family: string; seasonId: string }> } {
  const ladders = new Map<string, LadderState>();
  const ladder = (gameId: string, family: string, seasonId: string): LadderState => {
    const id = ladderIdOf(family, seasonId);
    let l = ladders.get(id);
    if (!l) ladders.set(id, (l = { gameId, family, seasonId, users: new Map() }));
    return l;
  };
  const events: ReplayedEvent[] = [];
  for (const item of items) {
    if (item.kind === 'season') {
      if (!item.fromSeasonId) continue;
      // 與 nextSeason 一致：每個舊賽季的天梯、每位有積分的玩家，都在新賽季得到一列（局數與勝場歸零）
      for (const old of [...ladders.values()].filter((l) => l.gameId === item.gameId && l.seasonId === item.fromSeasonId)) {
        const next = ladder(item.gameId, old.family, item.toSeasonId);
        for (const [userId, st] of old.users) next.users.set(userId, { ...seasonReset(st.mu, st.sigma), games: 0, wins: 0, updatedAt: item.at });
      }
      continue;
    }
    const r = item.report;
    if (r.endReason !== 'completed' || !r.ranked || !r.ladder) continue;
    const l = ladder(r.gameId, r.ladder.family, r.ladder.seasonId);
    const ladderId = ladderIdOf(r.ladder.family, r.ladder.seasonId);
    for (const e of rateSeats(r.seats, (id) => l.users.get(id) ?? DEFAULT_RATING_STATE)) {
      events.push({ seq: item.seq, matchId: r.matchId, userId: e.userId, ladderId, muBefore: e.muBefore, sigmaBefore: e.sigmaBefore, muAfter: e.muAfter, sigmaAfter: e.sigmaAfter, gamesAfter: e.gamesAfter, createdAt: item.settledAt });
      l.users.set(e.userId, { mu: e.muAfter, sigma: e.sigmaAfter, games: e.gamesAfter, wins: e.winsAfter, updatedAt: item.settledAt });
    }
  }
  const ratings: ReplayedRating[] = [];
  for (const [ladderId, l] of ladders) for (const [userId, st] of l.users) ratings.push({ ladderId, userId, mu: st.mu, sigma: st.sigma, games: st.games, wins: st.wins, updatedAt: st.updatedAt });
  return { ratings, events, ladders: [...ladders].map(([id, l]) => ({ id, gameId: l.gameId, family: l.family, seasonId: l.seasonId })) };
}

export class RecomputeError extends Error {
  constructor(
    readonly code: 'legacy-history',
    detail: string,
  ) {
    super(`${code}: ${detail}`);
  }
}

export interface Mismatch {
  kind: 'rating' | 'event';
  /** 積分：`ladderId|userId`；積分紀錄：`matchId|userId` */
  key: string;
  /** 由歷史重算出的值；`null`＝歷史裡沒有這一筆 */
  expected: Record<string, unknown> | null;
  /** 目前資料庫裡的值；`null`＝資料庫沒有這一筆 */
  actual: Record<string, unknown> | null;
}

export interface RecomputeResult {
  /** 是否已經用重算的結果取代資料庫裡的積分與積分紀錄 */
  applied: boolean;
  /** 資料庫有沒有對應報告的積分紀錄（結算序號為 0，REPORT-09a）：歷史不完整，不能套用 */
  legacy: boolean;
  /** 不一致的筆數 */
  count: number;
  /** 前 50 筆不一致的明細 */
  mismatches: Mismatch[];
}

const MAX_DETAIL = 50;

async function loadHistory(db: DbOrTx): Promise<HistoryItem[]> {
  const reports = await db.selectFrom('match_reports').select(['seq', 'settled_at', 'body']).execute();
  const seasons = await db.selectFrom('season_changes').selectAll().execute();
  const items: HistoryItem[] = [
    ...reports.map((r): HistoryItem => ({ kind: 'report', seq: Number(r.seq), settledAt: Number(r.settled_at), report: JSON.parse(r.body) as MatchReport })),
    ...seasons.map((s): HistoryItem => ({ kind: 'season', seq: Number(s.seq), at: Number(s.at), gameId: s.game_id, fromSeasonId: s.from_season_id, toSeasonId: s.to_season_id })),
  ];
  return items.sort((a, b) => a.seq - b.seq);
}

async function compare(db: DbOrTx): Promise<{ replayed: ReturnType<typeof replayHistory>; legacy: boolean; mismatches: Mismatch[] }> {
  const replayed = replayHistory(await loadHistory(db));
  const legacy = (await db.selectFrom('rating_events').select('match_id').where('seq', '=', 0).limit(1).execute()).length > 0;
  const mismatches: Mismatch[] = [];

  const actualRatings = new Map((await db.selectFrom('ratings').selectAll().execute()).map((r) => [`${r.ladder_id}|${r.user_id}`, { mu: r.mu, sigma: r.sigma, games: r.games, wins: r.wins }]));
  const expectedRatings = new Map(replayed.ratings.map((r) => [`${r.ladderId}|${r.userId}`, { mu: r.mu, sigma: r.sigma, games: r.games, wins: r.wins }]));
  const same = (a: Record<string, unknown> | undefined, b: Record<string, unknown> | undefined) => !!a && !!b && Object.keys(a).every((k) => a[k] === b[k]);
  for (const key of new Set([...expectedRatings.keys(), ...actualRatings.keys()])) {
    const expected = expectedRatings.get(key);
    const actual = actualRatings.get(key);
    if (!same(expected, actual)) mismatches.push({ kind: 'rating', key, expected: expected ?? null, actual: actual ?? null });
  }

  const eventValue = (e: { seq: number; ladder: string; muBefore: number; sigmaBefore: number; muAfter: number; sigmaAfter: number; gamesAfter: number }) => e;
  const actualEvents = new Map(
    (await db.selectFrom('rating_events').selectAll().execute()).map((e) => [
      `${e.match_id}|${e.user_id}`,
      eventValue({ seq: Number(e.seq), ladder: e.ladder_id, muBefore: e.mu_before, sigmaBefore: e.sigma_before, muAfter: e.mu_after, sigmaAfter: e.sigma_after, gamesAfter: e.games_after }),
    ]),
  );
  const expectedEvents = new Map(
    replayed.events.map((e) => [`${e.matchId}|${e.userId}`, eventValue({ seq: e.seq, ladder: e.ladderId, muBefore: e.muBefore, sigmaBefore: e.sigmaBefore, muAfter: e.muAfter, sigmaAfter: e.sigmaAfter, gamesAfter: e.gamesAfter })]),
  );
  for (const key of new Set([...expectedEvents.keys(), ...actualEvents.keys()])) {
    const expected = expectedEvents.get(key);
    const actual = actualEvents.get(key);
    if (!same(expected, actual)) mismatches.push({ kind: 'event', key, expected: expected ?? null, actual: actual ?? null });
  }
  return { replayed, legacy, mismatches };
}

/**
 * 從歷史報告與換季紀錄重算積分並與目前的積分、積分紀錄比對（REPORT-09）。
 * `apply=false`（預設）只回報不一致；`apply=true` 在一個交易內用重算的結果取代，期間鎖住結算序號，不與結算、換季交易交錯。
 * 資料庫有沒有對應報告的積分紀錄時，歷史不完整，拒絕套用（REPORT-09a）。
 */
export async function recomputeRatings(db: Db, opts: { apply?: boolean } = {}): Promise<RecomputeResult> {
  const summarize = (applied: boolean, legacy: boolean, mismatches: Mismatch[]): RecomputeResult => ({ applied, legacy, count: mismatches.length, mismatches: mismatches.slice(0, MAX_DETAIL) });
  if (!opts.apply) {
    const { legacy, mismatches } = await compare(db);
    return summarize(false, legacy, mismatches);
  }
  return db.transaction().execute(async (tx) => {
    await lockSettlement(tx);
    const { replayed, legacy, mismatches } = await compare(tx);
    if (legacy) throw new RecomputeError('legacy-history', 'rating events without reports exist; recompute would discard them');
    await tx.deleteFrom('rating_events').execute();
    await tx.deleteFrom('ratings').execute();
    for (const l of replayed.ladders) await ladderFor(tx, l.gameId, l.family, l.seasonId);
    for (const r of replayed.ratings) await tx.insertInto('ratings').values({ user_id: r.userId, ladder_id: r.ladderId, mu: r.mu, sigma: r.sigma, games: r.games, wins: r.wins, updated_at: r.updatedAt }).execute();
    for (const e of replayed.events) {
      await tx
        .insertInto('rating_events')
        .values({ seq: e.seq, games_after: e.gamesAfter, match_id: e.matchId, user_id: e.userId, ladder_id: e.ladderId, mu_before: e.muBefore, sigma_before: e.sigmaBefore, mu_after: e.muAfter, sigma_after: e.sigmaAfter, created_at: e.createdAt })
        .execute();
    }
    return summarize(true, false, mismatches);
  });
}
