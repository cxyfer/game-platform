import { canonical } from '@platform/game-sdk';
import { EXTERNAL_PROTOCOL_VERSION, matchReport, type ExternalStartRequest, type MatchReport } from '@platform/protocol';
import { catalogOf } from './achievements';
import { signedHeaders, issueEntry } from './external-auth';
import type { Db, Tx } from './db/schema';
import type { ExternalGame } from './external';
import { buildReport, matchCategory } from './report';
import type { GameRegistry } from './registry';
import { lockSettlement } from './sequence';
import { SettleError, settleReport, type SettleContext } from './settlement';
import type { Clock, Logger } from './util';
import { uuid } from './util';

/** 外接協定與入場相關的錯誤；`status` 是對應的 HTTP 狀態 */
export class ExternalError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
  }
}

/** 入場憑證的有效時間（EXT-05） */
export const ENTRY_TTL_MS = 5 * 60_000;

export interface ExternalDeps {
  db: Db;
  registry: GameRegistry;
  clock: Clock;
  log: Logger;
  fetch: typeof fetch;
  /** 開局通知的逾時（EXT-04a） */
  startTimeoutMs: number;
  /** 開局後這麼久沒有報告就作廢（EXT-09） */
  ttlMs: number;
}

export interface ExternalSeat {
  seat: number;
  userId: string;
  name: string;
}

/**
 * 外接遊戲伺服器的對局（ADR-0002 第 2 點）：開局通知、入場憑證、報告送入與逾時作廢。
 * 對局只記在 `external_matches`；平台沒有對局 actor，也沒有觀戰、代打與重播。
 */
export class ExternalMatches {
  /** 進行中的外接對局，依玩家索引（EXT-11） */
  private byUser = new Map<string, { matchId: string; roomId: string }>();
  /** 對局結束（報告結算、逾時作廢）時通知房間 */
  onEnded: (roomId: string, matchId: string, status: 'finished' | 'aborted') => void = () => {};

  constructor(private d: ExternalDeps) {}

  /** 啟動時：沒有完成開局的對局（行程在通知途中結束）標記失敗；進行中的重建索引 */
  async recover(): Promise<void> {
    const now = this.d.clock.now();
    await this.d.db.updateTable('external_matches').set({ status: 'failed', ended_at: now }).where('status', '=', 'starting').execute();
    for (const row of await this.d.db.selectFrom('external_matches').select(['id', 'room_id', 'seats']).where('status', '=', 'playing').execute()) {
      this.index(row.id, row.room_id, JSON.parse(row.seats) as ExternalSeat[]);
    }
  }

  private index(matchId: string, roomId: string, seats: ExternalSeat[]): void {
    for (const s of seats) this.byUser.set(s.userId, { matchId, roomId });
  }

  protected unindex(matchId: string, seats: ExternalSeat[]): void {
    for (const s of seats) if (this.byUser.get(s.userId)?.matchId === matchId) this.byUser.delete(s.userId);
  }

  /** 玩家目前進行中的外接對局（EXT-11） */
  activeOf(userId: string): { matchId: string; roomId: string } | null {
    return this.byUser.get(userId) ?? null;
  }

  /** 進行中的外接對局（重啟後恢復房間用） */
  async playing(): Promise<Array<{ id: string; roomId: string; seats: ExternalSeat[] }>> {
    const rows = await this.d.db.selectFrom('external_matches').select(['id', 'room_id', 'seats']).where('status', '=', 'playing').execute();
    return rows.map((r) => ({ id: r.id, roomId: r.room_id, seats: JSON.parse(r.seats) as ExternalSeat[] }));
  }

  private gameOf(gameId: string): ExternalGame | null {
    return this.d.registry.current(gameId)?.external ?? null;
  }

  /**
   * 開局（EXT-04、EXT-04a）：先記下對局（狀態 starting），再通知遊戲伺服器。
   * 通知在資料庫交易之外：不能在任何交易或結算鎖裡呼叫外部服務。失敗就標記 failed 並丟出 `external-start-failed`。
   */
  async start(init: { roomId: string; gameId: string; rulesetId: string; gameOptions: unknown; seats: Array<{ userId: string; name: string }>; canCommit?: () => boolean }): Promise<string> {
    const game = this.gameOf(init.gameId);
    if (!game) throw new ExternalError('match-not-found', 404);
    const now = this.d.clock.now();
    const id = uuid();
    const seats: ExternalSeat[] = init.seats.map((s, seat) => ({ seat, userId: s.userId, name: s.name }));
    const options = init.gameOptions ?? {};
    const expiresAt = now + this.d.ttlMs;
    const category = matchCategory(seats);
    await this.d.db
      .insertInto('external_matches')
      .values({ id, room_id: init.roomId, game_id: init.gameId, server_id: init.gameId, rules_version: game.descriptor.rulesVersion, ruleset_id: init.rulesetId, options: canonical(options), category, seats: JSON.stringify(seats), started_at: now, expires_at: expiresAt, status: 'starting', ended_at: null })
      .execute();
    const request: ExternalStartRequest = { protocol: EXTERNAL_PROTOCOL_VERSION, matchId: id, gameId: init.gameId, rulesVersion: game.descriptor.rulesVersion, rulesetId: init.rulesetId, options, category, startedAt: now, expiresAt, seats };
    const accepted = await this.notify(game, JSON.stringify(request));
    if (!accepted) {
      await this.d.db.updateTable('external_matches').set({ status: 'failed', ended_at: this.d.clock.now() }).where('id', '=', id).execute();
      throw new ExternalError('external-start-failed', 502);
    }
    if (init.canCommit && !init.canCommit()) {
      await this.d.db.updateTable('external_matches').set({ status: 'failed', ended_at: this.d.clock.now() }).where('id', '=', id).execute();
      throw new ExternalError('room-closed', 409);
    }
    await this.d.db.updateTable('external_matches').set({ status: 'playing' }).where('id', '=', id).where('status', '=', 'starting').execute();
    if (init.canCommit && !init.canCommit()) {
      await this.d.db.updateTable('external_matches').set({ status: 'failed', ended_at: this.d.clock.now() }).where('id', '=', id).execute();
      throw new ExternalError('room-closed', 409);
    }
    this.index(id, init.roomId, seats);
    return id;
  }

  /** 開局在 `start()` 完成後到房間切入 `playing` 之間的空窗被關房時，退回索引並標記失敗 */
  async cancelPendingStart(matchId: string): Promise<void> {
    const row = await this.d.db.selectFrom('external_matches').select(['seats', 'status']).where('id', '=', matchId).executeTakeFirst();
    if (!row || row.status !== 'playing') return;
    this.unindex(matchId, JSON.parse(row.seats) as ExternalSeat[]);
    await this.d.db.updateTable('external_matches').set({ status: 'failed', ended_at: this.d.clock.now() }).where('id', '=', matchId).where('status', '=', 'playing').execute();
  }

  /** 送出簽章的開局通知；2xx 才算接受，逾時、連線失敗與其他回應都算失敗（記錄原因，不含密鑰） */
  private async notify(game: ExternalGame, body: string): Promise<boolean> {
    const ctrl = new AbortController();
    const timer = this.d.clock.setTimeout(() => ctrl.abort(), this.d.startTimeoutMs);
    try {
      const res = await this.d.fetch(game.descriptor.startUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...signedHeaders(game.descriptor.id, game.secret, this.d.clock.now(), body) },
        body,
        signal: ctrl.signal,
        redirect: 'manual',
      });
      if (res.status >= 200 && res.status < 300) return true;
      this.d.log.warn('external game rejected the match start', { gameId: game.descriptor.id, status: res.status });
      return false;
    } catch (e) {
      this.d.log.warn('external game start notification failed', { gameId: game.descriptor.id, error: (e as Error).message });
      return false;
    } finally {
      timer.cancel();
    }
  }

  /** 座位上的玩家取得入場憑證（EXT-05、EXT-05a）；不是座位玩家、對局不存在或不是進行中，一律是 `not-in-match` */
  async entryFor(userId: string, matchId: string): Promise<{ token: string; playUrl: string; expiresAt: number }> {
    const row = await this.d.db.selectFrom('external_matches').selectAll().where('id', '=', matchId).executeTakeFirst();
    const seat = row && row.status === 'playing' ? (JSON.parse(row.seats) as ExternalSeat[]).find((s) => s.userId === userId) : undefined;
    const game = row ? this.gameOf(row.game_id) : null;
    if (!row || !seat || !game) throw new ExternalError('not-in-match', 403);
    const expiresAt = this.d.clock.now() + ENTRY_TTL_MS;
    return { token: issueEntry(game.secret, { v: 1, matchId, userId, seat: seat.seat, exp: expiresAt }), playUrl: game.descriptor.playUrl, expiresAt };
  }

  private settleContext(now: number): SettleContext {
    return { now, statKeys: (gameId, rulesVersion) => this.d.registry.get(gameId, rulesVersion)?.module.statKeys, catalog: catalogOf(this.d.registry) };
  }

  /**
   * 外接遊戲伺服器送入結算報告（EXT-07、EXT-08、REPORT-11～11c）。呼叫端已驗過簽章，`serverId` 是簽章證明的來源。
   *
   * 整個檢查與結算在同一個交易、先鎖住結算序號：與逾時作廢（reapExpired）、其他結算互斥，狀態檢查與寫入不會交錯（EXT-09）。
   * 任何一步失敗都回滾，沒有任何資料寫入。對局已結束時只接受「相同內容的重送」（回傳原本的序號並標示重複）。
   */
  async acceptReport(serverId: string, input: unknown): Promise<{ seq: number; duplicate: boolean }> {
    const matchId = typeof input === 'object' && input !== null ? (input as { matchId?: unknown }).matchId : undefined;
    if (typeof matchId !== 'string' || !matchId) throw new ExternalError('bad-request', 400);
    let ended: { roomId: string; seats: ExternalSeat[] } | null = null;
    let result: { seq: number; duplicate: boolean };
    try {
      result = await this.d.db.transaction().execute(async (tx) => {
        await lockSettlement(tx);
        const row = await tx.selectFrom('external_matches').selectAll().where('id', '=', matchId).executeTakeFirst();
        if (!row) throw new ExternalError('match-not-found', 404);
        if (row.server_id !== serverId) throw new ExternalError('wrong-server', 403);
        const now = this.d.clock.now();
        // 已結束：只可能是相同內容的重送（回傳原結果）或內容不同（report-conflict），兩者都由結算入口判斷
        if (row.status === 'finished') {
          const r = await settleReport(tx, input, this.settleContext(now));
          return { seq: r.seq, duplicate: r.duplicate };
        }
        if (row.status !== 'playing') throw new ExternalError('match-closed', 409);
        const parsed = matchReport.safeParse(input);
        if (parsed.success) {
          if (!consistent(parsed.data, row)) throw new ExternalError('report-mismatch', 400);
          if (parsed.data.ranked) throw new ExternalError('ranked-not-allowed', 400);
        }
        const r = await settleReport(tx, input, this.settleContext(now));
        await tx.updateTable('external_matches').set({ status: 'finished', ended_at: now }).where('id', '=', matchId).where('status', '=', 'playing').execute();
        ended = { roomId: row.room_id, seats: JSON.parse(row.seats) as ExternalSeat[] };
        return { seq: r.seq, duplicate: r.duplicate };
      });
    } catch (e) {
      if (e instanceof SettleError) throw new ExternalError(e.code, e.code === 'report-conflict' ? 409 : 400);
      throw e;
    }
    // 交易提交之後才更新記憶體索引並通知房間
    const done = ended as { roomId: string; seats: ExternalSeat[] } | null;
    if (done) {
      this.unindex(matchId, done.seats);
      this.onEnded(done.roomId, matchId, 'finished');
    }
    return result;
  }

  /** 到期仍沒有報告的外接對局全部作廢（EXT-09）；回傳作廢的數量。由伺服器的定時器與啟動時呼叫 */
  async reapExpired(): Promise<number> {
    const due = await this.d.db.selectFrom('external_matches').select('id').where('status', '=', 'playing').where('expires_at', '<=', this.d.clock.now()).execute();
    let n = 0;
    for (const { id } of due) {
      try {
        if (await this.abort(id)) n++;
      } catch (e) {
        this.d.log.error('external match abort failed', { matchId: id, error: String((e as Error)?.stack ?? e) });
      }
    }
    return n;
  }

  /** 作廢一場對局：在鎖住結算序號的交易內重新檢查狀態，報告先到就略過（EXT-09 的競態） */
  private async abort(matchId: string): Promise<boolean> {
    let ended: { roomId: string; seats: ExternalSeat[] } | null = null;
    await this.d.db.transaction().execute(async (tx: Tx) => {
      await lockSettlement(tx);
      const row = await tx.selectFrom('external_matches').selectAll().where('id', '=', matchId).executeTakeFirst();
      if (!row || row.status !== 'playing') return;
      const now = this.d.clock.now();
      const seats = JSON.parse(row.seats) as ExternalSeat[];
      const report = buildReport({
        matchId,
        gameId: row.game_id,
        rulesVersion: row.rules_version,
        rulesetId: row.ruleset_id,
        gameOptions: JSON.parse(row.options),
        startedAt: Number(row.started_at),
        endedAt: now,
        ladder: null,
        seats: seats.map((s) => ({ seat: s.seat, userId: s.userId, bot: null })),
        outcome: null,
        statKeys: undefined,
        log: this.d.log,
      });
      await settleReport(tx, report, this.settleContext(now));
      await tx.updateTable('external_matches').set({ status: 'aborted', ended_at: now }).where('id', '=', matchId).execute();
      ended = { roomId: row.room_id, seats };
    });
    const done = ended as { roomId: string; seats: ExternalSeat[] } | null;
    if (!done) return false;
    this.unindex(matchId, done.seats);
    this.onEnded(done.roomId, matchId, 'aborted');
    this.d.log.info('external match aborted after expiry', { matchId });
    return true;
  }
}

/** 報告與開局紀錄完全一致（REPORT-11a）：遊戲、規則版本、規則組、選項、座位名單（每個座位是哪位使用者）與分類 */
function consistent(report: MatchReport, row: { game_id: string; rules_version: string; ruleset_id: string; options: string; category: string; seats: string }): boolean {
  if (report.gameId !== row.game_id || report.rulesVersion !== row.rules_version || report.rulesetId !== row.ruleset_id || report.category !== row.category) return false;
  try {
    if (canonical(report.options ?? {}) !== row.options) return false;
  } catch {
    return false;
  }
  const seats = JSON.parse(row.seats) as ExternalSeat[];
  return report.seats.length === seats.length && report.seats.every((s, i) => s.participant.kind === 'user' && s.participant.userId === seats[i]!.userId);
}
