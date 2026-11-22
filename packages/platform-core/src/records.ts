import type { ProfileResponse, ReplayResponse } from '@platform/protocol';
import type { Db } from './db/schema';
import { publicUser } from './identity';
import { displayScore, PLACEMENT_GAMES } from './rating';
import { toBase64, uuid, type SeedCipher } from './util';

/** 休閒局保存 90 天；積分局永久保存（P-REC-05） */
export const CASUAL_RETENTION_MS = 90 * 24 * 3600_000;

/** 賽後重播資料：seed 只在對局結束後才提供（P-REC-01、P-REC-02） */
export async function replayOf(db: Db, cipher: SeedCipher, matchId: string): Promise<ReplayResponse | null> {
  const m = await db.selectFrom('matches').selectAll().where('id', '=', matchId).executeTakeFirst();
  if (!m || (m.status !== 'finished' && m.status !== 'aborted')) return null;
  const seats = await db.selectFrom('match_seats').selectAll().where('match_id', '=', matchId).orderBy('seat').execute();
  const cmds = await db.selectFrom('match_commands').selectAll().where('match_id', '=', matchId).orderBy('version').execute();
  const opts = JSON.parse(m.options) as { gameOptions: unknown };
  return {
    matchId: m.id,
    gameId: m.game_id,
    rulesVersion: m.rules_version,
    rulesetId: m.ruleset_id,
    options: opts.gameOptions,
    seatCount: seats.length,
    seed: toBase64(cipher.decrypt(m.seed)),
    seats: seats.map((s) => ({ seat: s.seat, name: s.name, userId: s.user_id, bot: s.bot_level as 'easy' | 'normal' | 'hard' | null })),
    // 開局快照（REC-06a）：公開座位資訊不含玩家資料，重算 state 時才用得到
    seatInit: seats.map((s) => ({ attributes: JSON.parse(s.attributes) as Record<string, string> })),
    commands: cmds.map((c) => ({ version: c.version, seat: c.seat, source: c.source, payload: JSON.parse(c.payload), at: Number(c.created_at) })),
    outcome: m.outcome ? JSON.parse(m.outcome) : null,
    status: m.status,
  };
}

/** 個人戰績（P-RATE-08）：資料來自 outcome.stats */
export async function profileOf(db: Db, userId: string): Promise<ProfileResponse | null> {
  const user = await db.selectFrom('users').selectAll().where('id', '=', userId).executeTakeFirst();
  if (!user) return null;
  const rows = await db
    .selectFrom('match_seats')
    .innerJoin('matches', 'matches.id', 'match_seats.match_id')
    .select(['matches.id', 'matches.ruleset_id', 'matches.ended_at', 'matches.status', 'matches.ranked', 'match_seats.result', 'match_seats.stats'])
    .where('match_seats.user_id', '=', userId)
    .orderBy('matches.started_at', 'desc')
    .execute();
  const totals = { games: 0, wins: 0 };
  const byFaction: ProfileResponse['byFaction'] = {};
  const byCharacter: ProfileResponse['byCharacter'] = {};
  for (const r of rows) {
    if (r.status !== 'finished') continue;
    const win = r.result === 'win' ? 1 : 0;
    totals.games++;
    totals.wins += win;
    const stats = r.stats ? (JSON.parse(r.stats) as Record<string, string | number>) : {};
    const f = String(stats.faction ?? '');
    const c = String(stats.character ?? '');
    if (f) {
      byFaction[f] ??= { games: 0, wins: 0 };
      byFaction[f]!.games++;
      byFaction[f]!.wins += win;
    }
    if (c) {
      byCharacter[c] ??= { games: 0, wins: 0 };
      byCharacter[c]!.games++;
      byCharacter[c]!.wins += win;
    }
  }
  const ratings = await db
    .selectFrom('ratings')
    .innerJoin('ladders', 'ladders.id', 'ratings.ladder_id')
    .innerJoin('seasons', 'seasons.id', 'ladders.season_id')
    .select(['ratings.ladder_id', 'ladders.family', 'seasons.name', 'ratings.mu', 'ratings.sigma', 'ratings.games'])
    .where('ratings.user_id', '=', userId)
    .execute();
  return {
    user: publicUser(user),
    totals,
    byFaction,
    byCharacter,
    ratings: ratings.map((r) => ({
      ladderId: r.ladder_id,
      family: r.family,
      season: r.name,
      score: displayScore(r.mu, r.sigma),
      games: r.games,
      provisional: r.games < PLACEMENT_GAMES,
    })),
    recent: rows.slice(0, 20).map((r) => {
      const stats = r.stats ? (JSON.parse(r.stats) as Record<string, string | number>) : {};
      return {
        matchId: r.id,
        rulesetId: r.ruleset_id,
        endedAt: r.ended_at === null ? null : Number(r.ended_at),
        result: r.result,
        faction: r.status === 'finished' ? String(stats.faction ?? '') || null : null,
        ranked: !!r.ranked,
        status: r.status,
      };
    }),
  };
}

/** 清掉過期的休閒局紀錄 */
export async function purgeOldMatches(db: Db, now: number): Promise<number> {
  const old = await db
    .selectFrom('matches')
    .select('id')
    .where('ranked', '=', 0)
    .where('status', 'in', ['finished', 'aborted'])
    .where('ended_at', '<', now - CASUAL_RETENTION_MS)
    .execute();
  for (const { id } of old) {
    await db.transaction().execute(async (tx) => {
      await tx.deleteFrom('match_commands').where('match_id', '=', id).execute();
      await tx.deleteFrom('match_snapshots').where('match_id', '=', id).execute();
      await tx.deleteFrom('match_seats').where('match_id', '=', id).execute();
      await tx.deleteFrom('matches').where('id', '=', id).execute();
    });
  }
  return old.length;
}

// ─── 檢舉與管理（P-CHAT-03） ───

export async function fileReport(db: Db, reporterId: string, body: { targetUserId: string; matchId?: string; messageId?: string; reason: string }, now: number) {
  const id = uuid();
  await db
    .insertInto('reports')
    .values({ id, reporter_id: reporterId, target_user_id: body.targetUserId, match_id: body.matchId ?? null, message_id: body.messageId ?? null, reason: body.reason, status: 'open', created_at: now, handled_by: null })
    .execute();
  return id;
}

export async function listReports(db: Db) {
  const rows = await db
    .selectFrom('reports')
    .leftJoin('users as t', 't.id', 'reports.target_user_id')
    .leftJoin('chat_messages', 'chat_messages.id', 'reports.message_id')
    .select(['reports.id', 'reports.reporter_id', 'reports.target_user_id', 't.display_name as target_name', 't.banned_at', 'reports.match_id', 'reports.reason', 'reports.status', 'reports.created_at', 'chat_messages.text as message_text'])
    .orderBy('reports.created_at', 'desc')
    .limit(200)
    .execute();
  return rows.map((r) => ({ ...r, created_at: Number(r.created_at), banned: r.banned_at !== null }));
}

export async function setBanned(db: Db, actorId: string, userId: string, banned: boolean, now: number) {
  await db.transaction().execute(async (tx) => {
    await tx.updateTable('users').set({ banned_at: banned ? now : null }).where('id', '=', userId).execute();
    if (banned) await tx.deleteFrom('sessions').where('user_id', '=', userId).execute();
    await tx.updateTable('reports').set({ status: 'resolved', handled_by: actorId }).where('target_user_id', '=', userId).where('status', '=', 'open').execute();
    await tx.insertInto('audit_log').values({ id: uuid(), actor_id: actorId, action: banned ? 'user.ban' : 'user.unban', detail: JSON.stringify({ userId }), created_at: now }).execute();
  });
}
