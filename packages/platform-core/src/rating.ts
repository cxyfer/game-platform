import type { RulesetDef } from '@platform/game-sdk';
import type { MatchReport, RatingChange, ReportSeat } from '@platform/protocol';
import { ordinal, rate, rating } from 'openskill';
import type { Db, DbOrTx, Tx } from './db/schema';
import { nextSettlementSeq } from './sequence';
import { uuid } from './util';

/** OpenSkill 預設值：μ = 25、σ = 25/3 */
export const DEFAULT_MU = 25;
export const DEFAULT_SIGMA = 25 / 3;
/** 完成幾局才上榜（P-RATE-04） */
export const PLACEMENT_GAMES = 10;

/** 顯示分數 = ordinal（μ − 3σ）線性映射：新玩家約 1000 分（P-RATE-03，D-PLAT-09） */
export function displayScore(mu: number, sigma: number): number {
  return Math.round(1000 + 40 * ordinal({ mu, sigma }));
}

/** 換賽季：保留 μ、提高 σ（P-RATE-05） */
export function seasonReset(mu: number, sigma: number): { mu: number; sigma: number } {
  return { mu, sigma: Math.min(DEFAULT_SIGMA, Math.sqrt(sigma * sigma + (DEFAULT_SIGMA / 2) ** 2)) };
}

export interface RatingInput {
  userId: string;
  seat: number;
  team: string;
  win: boolean;
  mu: number;
  sigma: number;
}

/**
 * 依 ADR-0003：同陣營為一隊、獨立者各自一隊；獲勝隊伍並列第一，其餘並列第二（P-RATE-02）。
 * 已出局但陣營獲勝的成員算獲勝（由 outcome.result 表達）。
 */
export function computeRatings(players: RatingInput[]): Array<RatingInput & { muAfter: number; sigmaAfter: number }> {
  const teams = new Map<string, RatingInput[]>();
  for (const p of players) teams.set(p.team, [...(teams.get(p.team) ?? []), p]);
  const list = [...teams.values()];
  if (list.length < 2) return players.map((p) => ({ ...p, muAfter: p.mu, sigmaAfter: p.sigma }));
  const ranks = list.map((t) => (t.some((p) => p.win) ? 1 : 2));
  if (ranks.every((r) => r === ranks[0])) return players.map((p) => ({ ...p, muAfter: p.mu, sigmaAfter: p.sigma }));
  const res = rate(
    list.map((t) => t.map((p) => rating({ mu: p.mu, sigma: p.sigma }))),
    { rank: ranks },
  );
  const out: Array<RatingInput & { muAfter: number; sigmaAfter: number }> = [];
  list.forEach((t, i) => t.forEach((p, j) => out.push({ ...p, muAfter: res[i]![j]!.mu, sigmaAfter: res[i]![j]!.sigma })));
  return out;
}

export async function activeSeason(db: DbOrTx, gameId: string) {
  return db.selectFrom('seasons').selectAll().where('game_id', '=', gameId).where('active', '=', 1).executeTakeFirst();
}

/** 確保遊戲有一個進行中的賽季；第一次啟動時建立「第 1 季」 */
export async function ensureSeason(db: DbOrTx, gameId: string, families: string[], now: number) {
  const s = await activeSeason(db, gameId);
  if (s) return s;
  const id = `${gameId}:s1`;
  await db
    .insertInto('seasons')
    .values({ id, game_id: gameId, name: 'S1', started_at: now, ended_at: null, active: 1, approved: JSON.stringify(families) })
    .execute();
  return (await activeSeason(db, gameId))!;
}

export async function ladderFor(db: DbOrTx, gameId: string, family: string, seasonId: string): Promise<string> {
  const id = ladderIdOf(family, seasonId);
  const found = await db.selectFrom('ladders').select('id').where('id', '=', id).executeTakeFirst();
  if (!found) await db.insertInto('ladders').values({ id, game_id: gameId, family, season_id: seasonId }).execute();
  return id;
}

/** 積分局開局時決定的天梯（REPORT-02a） */
export interface LadderRef {
  id: string;
  family: string;
  seasonId: string;
}

/**
 * 積分局開局時決定天梯：遊戲目前進行中的賽季加上規則組的家族。之後結算與重算只看這個結果，不再查詢「當下的賽季」。
 * 遊戲還沒有賽季時建立第 1 季（平台啟動時本來就會確保每款遊戲有賽季）。
 */
export async function startLadder(db: DbOrTx, gameId: string, rulesets: readonly RulesetDef[], rulesetId: string, now: number): Promise<LadderRef> {
  const family = rulesets.find((r) => r.id === rulesetId)?.family;
  if (!family) throw new Error(`unknown ruleset ${rulesetId}`);
  const families = [...new Set(rulesets.filter((r) => r.rankedEligible).map((r) => r.family))];
  const season = await ensureSeason(db, gameId, families, now);
  return { id: await ladderFor(db, gameId, family, season.id), family, seasonId: season.id };
}

/** 讀回已存在的天梯 */
export async function ladderRef(db: DbOrTx, ladderId: string): Promise<LadderRef> {
  const l = await db.selectFrom('ladders').select(['family', 'season_id']).where('id', '=', ladderId).executeTakeFirstOrThrow();
  return { id: ladderId, family: l.family, seasonId: l.season_id };
}

/** 玩家在某個天梯目前的積分狀態 */
export interface RatingState {
  mu: number;
  sigma: number;
  games: number;
  wins: number;
}

/** 一位玩家在一場對局的積分變化（RATE-06） */
export interface RatingEvent {
  userId: string;
  seat: number;
  muBefore: number;
  sigmaBefore: number;
  muAfter: number;
  sigmaAfter: number;
  /** 結算後在這個天梯的局數與勝場 */
  gamesAfter: number;
  winsAfter: number;
}

export const DEFAULT_RATING_STATE: RatingState = { mu: DEFAULT_MU, sigma: DEFAULT_SIGMA, games: 0, wins: 0 };

/**
 * 純計算：一份積分局報告的座位 → 每位真人玩家的積分變化。不碰資料庫；即時結算與重算共用這一個函式，
 * 所以兩者不可能因為兩份實作不同而不一致（REPORT-09）。
 *
 * - 全部座位都是和局：不改變積分、不計局數、沒有積分紀錄（RATE-02a）。
 * - 其他情形都計入每位真人玩家的局數並產生紀錄，即使積分沒有變化，例如只有一隊或所有隊伍名次相同（RATE-02b）。
 * - 電腦座位不產生紀錄（RATE-01）。
 */
export function rateSeats(seats: readonly ReportSeat[], prev: (userId: string) => RatingState): RatingEvent[] {
  if (seats.every((s) => s.result === 'draw')) return [];
  const inputs: RatingInput[] = [];
  for (const s of seats) {
    if (s.participant.kind !== 'user') continue;
    const st = prev(s.participant.userId);
    inputs.push({ userId: s.participant.userId, seat: s.seat, team: s.team ?? `seat:${s.seat}`, win: s.result === 'win', mu: st.mu, sigma: st.sigma });
  }
  return computeRatings(inputs)
    .map((r) => {
      const st = prev(r.userId);
      return {
        userId: r.userId,
        seat: r.seat,
        muBefore: r.mu,
        sigmaBefore: r.sigma,
        muAfter: r.muAfter,
        sigmaAfter: r.sigmaAfter,
        gamesAfter: st.games + 1,
        winsAfter: st.wins + (r.win ? 1 : 0),
      };
    })
    .sort((a, b) => a.seat - b.seat);
}

/** 天梯 id：規則組家族加上賽季編號（例如 `sample/solo:s1`） */
export function ladderIdOf(family: string, seasonId: string): string {
  return `${family}:${seasonId.split(':').pop()}`;
}

/** 積分變化對玩家顯示的形式 */
export function ratingChangeOf(ladderId: string, e: Pick<RatingEvent, 'userId' | 'muBefore' | 'sigmaBefore' | 'muAfter' | 'sigmaAfter' | 'gamesAfter'>): RatingChange {
  return {
    userId: e.userId,
    ladderId,
    before: displayScore(e.muBefore, e.sigmaBefore),
    after: displayScore(e.muAfter, e.sigmaAfter),
    provisional: e.gamesAfter < PLACEMENT_GAMES,
  };
}

/**
 * 把一份積分局報告的積分變化寫進資料庫（RATE-01、RATE-06）。呼叫端必須已經取得結算序號（settlement.ts 第 4 步）：
 * 取得序號的 UPDATE 是全平台的鎖，之後讀到的積分才不會被另一筆結算交易改掉。
 * 只處理未作廢、有天梯的報告；全部和局時不寫入任何東西（RATE-02a）。
 */
export async function applyRatings(tx: Tx, report: MatchReport, seq: number, now: number): Promise<RatingChange[]> {
  if (report.endReason !== 'completed' || !report.ranked || !report.ladder) return [];
  const ladderId = await ladderFor(tx, report.gameId, report.ladder.family, report.ladder.seasonId);
  const prev = new Map<string, RatingState>();
  // 已有積分列的玩家：換季軟重置會替每位玩家建一列（局數為 0），所以「第一局」不等於「沒有列」
  const hasRow = new Set<string>();
  for (const s of report.seats) {
    if (s.participant.kind !== 'user') continue;
    const userId = s.participant.userId;
    const r = await tx.selectFrom('ratings').selectAll().where('user_id', '=', userId).where('ladder_id', '=', ladderId).executeTakeFirst();
    prev.set(userId, r ? { mu: r.mu, sigma: r.sigma, games: r.games, wins: r.wins } : DEFAULT_RATING_STATE);
    if (r) hasRow.add(userId);
  }
  const events = rateSeats(report.seats, (id) => prev.get(id) ?? DEFAULT_RATING_STATE);
  const changes: RatingChange[] = [];
  for (const e of events) {
    await tx
      .insertInto('rating_events')
      .values({
        seq,
        games_after: e.gamesAfter,
        match_id: report.matchId,
        user_id: e.userId,
        ladder_id: ladderId,
        mu_before: e.muBefore,
        sigma_before: e.sigmaBefore,
        mu_after: e.muAfter,
        sigma_after: e.sigmaAfter,
        created_at: now,
      })
      .execute();
    if (!hasRow.has(e.userId)) {
      await tx.insertInto('ratings').values({ user_id: e.userId, ladder_id: ladderId, mu: e.muAfter, sigma: e.sigmaAfter, games: e.gamesAfter, wins: e.winsAfter, updated_at: now }).execute();
    } else {
      await tx
        .updateTable('ratings')
        .set({ mu: e.muAfter, sigma: e.sigmaAfter, games: e.gamesAfter, wins: e.winsAfter, updated_at: now })
        .where('user_id', '=', e.userId)
        .where('ladder_id', '=', ladderId)
        .execute();
    }
    changes.push(ratingChangeOf(ladderId, e));
  }
  return changes;
}

/**
 * 管理員切換賽季：舊賽季停用但榜單保留，新賽季的積分由舊值軟重置（RATE-05）。
 * 換季記錄成換季紀錄，與報告共用結算序號（REPORT-13）；序號必須在讀 `ratings` 之前取得，與結算交易一樣先拿全域鎖。
 * 軟重置的邏輯必須與 `recompute.ts` 的重播一致（同一個 `seasonReset`，每位在舊天梯有積分的玩家都得到新天梯的一列）。
 */
export async function nextSeason(db: Db, gameId: string, now: number, actorId: string | null): Promise<string> {
  return db.transaction().execute(async (tx) => {
    const seq = await nextSettlementSeq(tx);
    const cur = await activeSeason(tx, gameId);
    const n = cur ? Number(cur.id.split(':s').pop()) + 1 : 1;
    const id = `${gameId}:s${n}`;
    const approved = cur?.approved ?? '[]';
    if (cur) await tx.updateTable('seasons').set({ active: 0, ended_at: now }).where('id', '=', cur.id).execute();
    await tx.insertInto('seasons').values({ id, game_id: gameId, name: `S${n}`, started_at: now, ended_at: null, active: 1, approved }).execute();
    if (cur) {
      const ladders = await tx.selectFrom('ladders').selectAll().where('season_id', '=', cur.id).execute();
      for (const l of ladders) {
        const nl = await ladderFor(tx, gameId, l.family, id);
        const rows = await tx.selectFrom('ratings').selectAll().where('ladder_id', '=', l.id).execute();
        for (const r of rows) {
          const s = seasonReset(r.mu, r.sigma);
          await tx.insertInto('ratings').values({ user_id: r.user_id, ladder_id: nl, mu: s.mu, sigma: s.sigma, games: 0, wins: 0, updated_at: now }).execute();
        }
      }
    }
    await tx.insertInto('season_changes').values({ seq, game_id: gameId, from_season_id: cur?.id ?? null, to_season_id: id, at: now }).execute();
    await tx.insertInto('audit_log').values({ id: uuid(), actor_id: actorId, action: 'season.next', detail: JSON.stringify({ gameId, from: cur?.id ?? null, to: id }), created_at: now }).execute();
    return id;
  });
}

export async function leaderboard(db: Db, ladderId: string, limit = 100) {
  const rows = await db
    .selectFrom('ratings')
    .innerJoin('users', 'users.id', 'ratings.user_id')
    .select(['ratings.user_id', 'users.display_name', 'ratings.mu', 'ratings.sigma', 'ratings.games', 'ratings.wins'])
    .where('ratings.ladder_id', '=', ladderId)
    .where('ratings.games', '>=', PLACEMENT_GAMES)
    .where('users.banned_at', 'is', null)
    .execute();
  return rows
    .map((r) => ({ userId: r.user_id, name: r.display_name, mu: r.mu, sigma: r.sigma, games: r.games, wins: r.wins, score: displayScore(r.mu, r.sigma) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((r, i) => ({ rank: i + 1, ...r }));
}
