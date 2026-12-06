import type { ProfileResponse, ReplayResponse, SuspendedMatch } from '@platform/protocol';
import type { Db } from './db/schema';
import { catalogOf } from './achievements';
import { parseState } from './achievements-store';
import { publicUser } from './identity';
import { displayScore, PLACEMENT_GAMES } from './rating';
import type { GameRegistry } from './registry';
import { toBase64, uuid, type SeedCipher } from './util';

/** 休閒局保存 90 天；積分局永久保存（P-REC-05） */
export const CASUAL_RETENTION_MS = 90 * 24 * 3600_000;

/** 賽後重播資料：seed 只在對局結束後才提供（P-REC-01、P-REC-02） */
export async function replayOf(db: Db, cipher: SeedCipher, matchId: string): Promise<ReplayResponse | null> {
  const m = await db.selectFrom('matches').selectAll().where('id', '=', matchId).executeTakeFirst();
  if (!m || (m.status !== 'finished' && m.status !== 'aborted')) return null;
  const seats = await db.selectFrom('match_seats').selectAll().where('match_id', '=', matchId).orderBy('seat').execute();
  const cmds = await db.selectFrom('match_commands').selectAll().where('match_id', '=', matchId).orderBy('version').execute();
  const suspensions = await db.selectFrom('match_suspensions').selectAll().where('match_id', '=', matchId).orderBy('suspended_at').execute();
  const opts = JSON.parse(m.options) as { gameOptions: unknown };
  return {
    matchId: m.id,
    gameId: m.game_id,
    rulesVersion: m.rules_version,
    rulesetId: m.ruleset_id,
    options: opts.gameOptions,
    seatCount: seats.length,
    seed: toBase64(cipher.decrypt(m.seed)),
    seats: seats.map((s) => ({
      seat: s.seat,
      name: s.name,
      userId: s.user_id,
      bot: s.bot_level as 'easy' | 'normal' | 'hard' | null,
      ...(s.meta != null ? { meta: JSON.parse(s.meta) as Record<string, unknown> } : {}),
    })),
    // 開局快照（REC-06a）：公開座位資訊不含玩家資料，重算 state 時才用得到
    seatInit: seats.map((s) => ({
      attributes: JSON.parse(s.attributes) as Record<string, string>,
      ...(s.meta != null ? { meta: JSON.parse(s.meta) as Record<string, unknown> } : {}),
    })),
    commands: cmds.map((c) => ({ version: c.version, seat: c.seat, source: c.source, payload: JSON.parse(c.payload), at: Number(c.created_at) })),
    outcome: m.outcome ? JSON.parse(m.outcome) : null,
    // 暫存與續玩的時間與原因（MATCH-38）：重播本身是一場連續的對局
    suspensions: suspensions.map((x) => ({ suspendedAt: Number(x.suspended_at), resumedAt: x.resumed_at === null ? null : Number(x.resumed_at), reason: x.reason })),
    status: m.status,
  };
}

/**
 * 個人戰績（RATE-08）：只從結算報告的座位投影算出（`report_seats`），不讀 `match_seats`；
 * 所以休閒局的對局資料被清除之後戰績不變（REC-05a）。作廢的報告不計入總局數、勝率與分項（REPORT-08），只出現在最近對局。
 * 分項只含遊戲宣告為類別的統計鍵，平台不認識任何具體的鍵。
 * 成就（ACH-09）：目前載入的所有成就，加上這位玩家的進度與各級解鎖；解鎖紀錄不在目錄裡的成就不列出（ACH-11a）。
 */
export async function profileOf(db: Db, registry: GameRegistry, userId: string): Promise<ProfileResponse | null> {
  const user = await db.selectFrom('users').selectAll().where('id', '=', userId).executeTakeFirst();
  if (!user) return null;
  const rows = await db
    .selectFrom('report_seats')
    .innerJoin('match_reports', 'match_reports.match_id', 'report_seats.match_id')
    .select(['match_reports.match_id', 'match_reports.game_id', 'match_reports.ended_at', 'match_reports.ranked', 'match_reports.void', 'match_reports.body', 'report_seats.result', 'report_seats.stats'])
    .where('report_seats.user_id', '=', userId)
    .orderBy('match_reports.ended_at', 'desc')
    .orderBy('match_reports.seq', 'desc')
    .execute();
  const totals = { games: 0, wins: 0 };
  const stats = new Map<string, { gameId: string; key: string; labelKey: string; values: Record<string, { games: number; wins: number }> }>();
  for (const r of rows) {
    if (r.void) continue;
    const win = r.result === 'win' ? 1 : 0;
    totals.games++;
    totals.wins += win;
    const seatStats = JSON.parse(r.stats) as Record<string, string | number>;
    for (const def of registry.current(r.game_id)?.module.statKeys ?? []) {
      const v = seatStats[def.key];
      if (def.kind !== 'category' || typeof v !== 'string') continue;
      const entry = stats.get(`${r.game_id}\u0000${def.key}`) ?? { gameId: r.game_id, key: def.key, labelKey: def.labelKey, values: {} };
      stats.set(`${r.game_id}\u0000${def.key}`, entry);
      const cell = (entry.values[v] ??= { games: 0, wins: 0 });
      cell.games++;
      cell.wins += win;
    }
  }
  const ratings = await db
    .selectFrom('ratings')
    .innerJoin('ladders', 'ladders.id', 'ratings.ladder_id')
    .innerJoin('seasons', 'seasons.id', 'ladders.season_id')
    .select(['ratings.ladder_id', 'ladders.family', 'seasons.name', 'ratings.mu', 'ratings.sigma', 'ratings.games'])
    .where('ratings.user_id', '=', userId)
    .execute();
  const progress = new Map((await db.selectFrom('achievement_progress').select(['achievement_id', 'state']).where('user_id', '=', userId).execute()).map((r) => [r.achievement_id, parseState(r.state)?.value ?? 0]));
  const unlocked = new Map<string, { unlockedAt: number; matchId: string }>();
  for (const r of await db.selectFrom('achievement_unlocks').selectAll().where('user_id', '=', userId).execute()) unlocked.set(`${r.achievement_id}#${r.tier}`, { unlockedAt: Number(r.unlocked_at), matchId: r.match_id });
  const achievements = catalogOf(registry).map((e) => ({
    id: e.id,
    scope: e.scope,
    gameId: e.gameId,
    nameKey: e.nameKey,
    descriptionKey: e.descriptionKey,
    progress: progress.get(e.id) ?? 0,
    tiers: e.tiers.map((threshold, i) => ({ threshold, unlockedAt: unlocked.get(`${e.id}#${i + 1}`)?.unlockedAt ?? null, matchId: unlocked.get(`${e.id}#${i + 1}`)?.matchId ?? null })),
  }));
  const rulesets = new Map<string, string>();
  for (const r of rows.slice(0, 20)) {
    const body = JSON.parse(r.body) as { rulesetId: string };
    rulesets.set(r.match_id, body.rulesetId);
  }
  // 外接對局沒有平台重播（EXT-10）：它們的報告來自外接遊戲伺服器，對局只記在 external_matches
  const recent = rows.slice(0, 20);
  const external = recent.length ? new Set((await db.selectFrom('external_matches').select('id').where('id', 'in', recent.map((r) => r.match_id)).execute()).map((r) => r.id)) : new Set<string>();
  return {
    user: publicUser(user),
    totals,
    byStat: [...stats.values()],
    ratings: ratings.map((r) => ({
      ladderId: r.ladder_id,
      family: r.family,
      season: r.name,
      score: displayScore(r.mu, r.sigma),
      games: r.games,
      provisional: r.games < PLACEMENT_GAMES,
    })),
    achievements,
    recent: recent.map((r) => ({
      matchId: r.match_id,
      gameId: r.game_id,
      rulesetId: rulesets.get(r.match_id)!,
      endedAt: Number(r.ended_at),
      result: r.void ? null : r.result,
      ranked: !!r.ranked,
      status: r.void ? ('aborted' as const) : ('finished' as const),
      replayable: !external.has(r.match_id),
    })),
  };
}

/**
 * 自己暫存中的對局（REC-07）：座位上沒有離開房間的真人才看得到；`ttlMs` 是保存期限，到期時間由暫存時間算出。
 * 沒有的人看不到別人的清單，已離開的座位不列入。`roomId` 由呼叫者依目前的續玩房補上
 */
export async function suspendedOf(db: Db, userId: string, ttlMs: number): Promise<SuspendedMatch[]> {
  const rows = await db
    .selectFrom('matches')
    .innerJoin('match_seats', 'match_seats.match_id', 'matches.id')
    .select(['matches.id', 'matches.game_id', 'matches.ruleset_id', 'matches.suspended_at', 'match_seats.seat as mine'])
    .where('matches.status', '=', 'suspended')
    .where('match_seats.user_id', '=', userId)
    .orderBy('matches.suspended_at', 'desc')
    .execute();
  const out: SuspendedMatch[] = [];
  for (const r of rows) {
    const sus = await db.selectFrom('match_suspensions').selectAll().where('match_id', '=', r.id).where('resumed_at', 'is', null).orderBy('suspended_at', 'desc').executeTakeFirst();
    if (!sus) continue;
    const left = JSON.parse(sus.left_seats) as number[];
    if (left.includes(r.mine)) continue;
    const seats = await db.selectFrom('match_seats').selectAll().where('match_id', '=', r.id).orderBy('seat').execute();
    const suspendedAt = Number(r.suspended_at);
    out.push({
      matchId: r.id,
      gameId: r.game_id,
      rulesetId: r.ruleset_id,
      suspendedAt,
      expiresAt: suspendedAt + ttlMs,
      reason: sus.reason,
      seats: seats.map((x) => ({ seat: x.seat, name: x.name, userId: x.user_id, bot: x.bot_level as 'easy' | 'normal' | 'hard' | null, left: left.includes(x.seat) })),
      roomId: null,
    });
  }
  return out;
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
      await tx.deleteFrom('match_suspensions').where('match_id', '=', id).execute();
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
