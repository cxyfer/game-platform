import type { Outcome } from '@platform/game-sdk';
import type { RatingChange } from '@platform/protocol';
import { ordinal, rate, rating } from 'openskill';
import type { Db, DbOrTx, Tx } from './db/schema';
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
export async function ensureSeason(db: Db, gameId: string, families: string[], now: number) {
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
  const id = `${family}:${seasonId.split(':').pop()}`;
  const found = await db.selectFrom('ladders').select('id').where('id', '=', id).executeTakeFirst();
  if (!found) await db.insertInto('ladders').values({ id, game_id: gameId, family, season_id: seasonId }).execute();
  return id;
}

/** 對局結束時在同一個 transaction 內計分（P-RATE-01、P-RATE-06、P-RATE-07） */
export async function rateMatch(
  tx: Tx,
  opts: { matchId: string; gameId: string; family: string; outcome: Outcome; seats: Array<{ seat: number; userId: string | null }>; now: number },
): Promise<RatingChange[]> {
  const season = await activeSeason(tx, opts.gameId);
  if (!season) return [];
  const ladderId = await ladderFor(tx, opts.gameId, opts.family, season.id);
  const inputs: RatingInput[] = [];
  const existing = new Map<string, { games: number; wins: number }>();
  for (const o of opts.outcome.seats) {
    const userId = opts.seats.find((x) => x.seat === o.seat)?.userId;
    if (!userId) continue;
    const r = await tx.selectFrom('ratings').selectAll().where('user_id', '=', userId).where('ladder_id', '=', ladderId).executeTakeFirst();
    existing.set(userId, { games: r?.games ?? 0, wins: r?.wins ?? 0 });
    inputs.push({ userId, seat: o.seat, team: o.team, win: o.result === 'win', mu: r?.mu ?? DEFAULT_MU, sigma: r?.sigma ?? DEFAULT_SIGMA });
  }
  if (opts.outcome.seats.every((o) => o.result === 'draw')) return [];
  const results = computeRatings(inputs);
  const changes: RatingChange[] = [];
  for (const r of results) {
    const prev = existing.get(r.userId)!;
    await tx
      .insertInto('rating_events')
      .values({
        match_id: opts.matchId,
        user_id: r.userId,
        ladder_id: ladderId,
        mu_before: r.mu,
        sigma_before: r.sigma,
        mu_after: r.muAfter,
        sigma_after: r.sigmaAfter,
        created_at: opts.now,
      })
      .execute();
    const games = prev.games + 1;
    const wins = prev.wins + (r.win ? 1 : 0);
    if (prev.games === 0) {
      await tx
        .insertInto('ratings')
        .values({ user_id: r.userId, ladder_id: ladderId, mu: r.muAfter, sigma: r.sigmaAfter, games, wins, updated_at: opts.now })
        .execute();
    } else {
      await tx
        .updateTable('ratings')
        .set({ mu: r.muAfter, sigma: r.sigmaAfter, games, wins, updated_at: opts.now })
        .where('user_id', '=', r.userId)
        .where('ladder_id', '=', ladderId)
        .execute();
    }
    changes.push({
      userId: r.userId,
      ladderId,
      before: displayScore(r.mu, r.sigma),
      after: displayScore(r.muAfter, r.sigmaAfter),
      provisional: games < PLACEMENT_GAMES,
    });
  }
  return changes;
}

/** 管理員切換賽季：舊賽季唯讀保留，新賽季的積分由舊值軟重置（P-RATE-05） */
export async function nextSeason(db: Db, gameId: string, now: number, actorId: string | null): Promise<string> {
  return db.transaction().execute(async (tx) => {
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
