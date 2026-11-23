import { canonical, statProblems, describeStatProblem, type StatKeyDef } from '@platform/game-sdk';
import { MATCH_REPORT_FORMAT, matchReport, type MatchReport, type RatingChange } from '@platform/protocol';
import type { Db, Tx } from './db/schema';
import { PLATFORM_ACHIEVEMENTS, type CatalogEntry, type Unlock } from './achievements';
import { applyAchievements, unlocksOfMatch } from './achievements-store';
import { applyRatings, ladderIdOf, ratingChangeOf } from './rating';
import { nextSettlementSeq } from './sequence';

export type SettleErrorCode = 'unsupported-format' | 'bad-report' | 'undeclared-stat' | 'report-conflict';

/** 結算拒絕一份報告（REPORT-04、REPORT-05、REPORT-10、REPORT-12）；被拒絕時沒有任何資料寫入 */
export class SettleError extends Error {
  constructor(
    readonly code: SettleErrorCode,
    detail: string,
  ) {
    super(`${code}: ${detail}`);
  }
}

export interface SettleContext {
  now: number;
  /** 該遊戲在報告的規則版本宣告的統計鍵；遊戲或版本不存在時回傳 undefined（視為沒有宣告） */
  statKeys: (gameId: string, rulesVersion: string) => readonly StatKeyDef[] | undefined;
  /** 成就目錄（平台成就加上各遊戲目前規則版本宣告的成就）；沒有提供時只有平台成就（ACH-01） */
  catalog?: readonly CatalogEntry[];
}

export interface SettleResult {
  /** 結算序號：全平台遞增，與換季紀錄共用同一個序列（REPORT-12、REPORT-13） */
  seq: number;
  settledAt: number;
  /** 積分局的積分變化；休閒局、作廢局、全和局為空陣列 */
  ratings: RatingChange[];
  /** 這場對局解鎖的成就（所有玩家），取自解鎖紀錄（ACH-10a） */
  unlocks: Unlock[];
  /** 這份報告之前已經結算過（REPORT-05）：回傳的是原本的結果 */
  duplicate: boolean;
}

/**
 * 結算一份報告（ADR-0003）：在呼叫端提供的交易內，寫報告、戰績投影與積分；任何一步失敗就丟出錯誤，
 * 由呼叫端的交易整個回滾（REPORT-06）。步驟：
 * 1. 版本與格式（REPORT-10、REPORT-12）；2. 同一場對局只接受一份報告（REPORT-05）；3. 統計鍵（REPORT-04）；
 * 4. 取得結算序號（見 nextSettlementSeq，必須在讀積分之前）；5. 寫報告與座位投影；6. 寫積分（RATE-01）；
 * 7. 成就（ACH-05）：同一個交易內、取得序號之後；回傳的解鎖內容取自解鎖紀錄（ACH-10a）。
 */
export async function settleReport(tx: Tx, input: unknown, ctx: SettleContext): Promise<SettleResult> {
  if (typeof input !== 'object' || input === null || (input as { format?: unknown }).format !== MATCH_REPORT_FORMAT) {
    throw new SettleError('unsupported-format', `supported format is ${MATCH_REPORT_FORMAT}`);
  }
  const parsed = matchReport.safeParse(input);
  if (!parsed.success) throw new SettleError('bad-report', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  const report = parsed.data;
  const body = canonical(report);

  const existing = await tx.selectFrom('match_reports').selectAll().where('match_id', '=', report.matchId).executeTakeFirst();
  if (existing) {
    if (existing.body !== body) throw new SettleError('report-conflict', `match ${report.matchId} already has a different report`);
    return duplicateResult(tx, report, Number(existing.seq), Number(existing.settled_at), existing.ladder_id);
  }

  const declared = ctx.statKeys(report.gameId, report.rulesVersion);
  for (const s of report.seats) {
    const problems = statProblems(declared, s.stats);
    if (problems.length) throw new SettleError('undeclared-stat', `seat ${s.seat}: ${problems.map(describeStatProblem).join(', ')}`);
  }

  const seq = await nextSettlementSeq(tx);
  const voided = report.endReason === 'abandoned';
  const ladderId = report.ladder ? ladderIdOf(report.ladder.family, report.ladder.seasonId) : null;
  await tx
    .insertInto('match_reports')
    .values({
      match_id: report.matchId,
      format: report.format,
      seq,
      settled_at: ctx.now,
      game_id: report.gameId,
      ranked: report.ranked ? 1 : 0,
      void: voided ? 1 : 0,
      ladder_id: ladderId,
      category: report.category,
      ended_at: report.endedAt,
      body,
    })
    .execute();
  await tx
    .insertInto('report_seats')
    .values(
      report.seats.map((s) => ({
        match_id: report.matchId,
        seat: s.seat,
        user_id: s.participant.kind === 'user' ? s.participant.userId : null,
        bot_level: s.participant.kind === 'bot' ? s.participant.level : null,
        result: s.result,
        team: s.team,
        stats: JSON.stringify(s.stats),
      })),
    )
    .execute();

  const ratings = await applyRatings(tx, report, seq, ctx.now);
  await applyAchievements(tx, report, seq, ctx.now, ctx.catalog ?? PLATFORM_ACHIEVEMENTS);
  return { seq, settledAt: ctx.now, ratings, unlocks: await unlocksOfMatch(tx, report.matchId), duplicate: false };
}

/** 在自己的交易裡結算（測試與之後的伺服器之間 API 用；對局流程在自己的交易裡呼叫 settleReport） */
export function settle(db: Db, input: unknown, ctx: SettleContext): Promise<SettleResult> {
  return db.transaction().execute((tx) => settleReport(tx, input, ctx));
}

/** 重送相同內容：從積分紀錄還原原本的結果，不改任何資料（REPORT-05） */
async function duplicateResult(tx: Tx, report: MatchReport, seq: number, settledAt: number, ladderId: string | null): Promise<SettleResult> {
  const events = await tx.selectFrom('rating_events').selectAll().where('match_id', '=', report.matchId).execute();
  const order = new Map(report.seats.map((s, i) => [s.participant.kind === 'user' ? s.participant.userId : '', i]));
  const ratings = events
    .sort((a, b) => (order.get(a.user_id) ?? 0) - (order.get(b.user_id) ?? 0))
    .map((e) => ratingChangeOf(ladderId ?? e.ladder_id, { userId: e.user_id, muBefore: e.mu_before, sigmaBefore: e.sigma_before, muAfter: e.mu_after, sigmaAfter: e.sigma_after, gamesAfter: e.games_after }));
  return { seq, settledAt, ratings, unlocks: await unlocksOfMatch(tx, report.matchId), duplicate: true };
}
