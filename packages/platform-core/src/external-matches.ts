import { canonical } from '@platform/game-sdk';
import { EXTERNAL_PROTOCOL_VERSION, type ExternalStartRequest } from '@platform/protocol';
import { signedHeaders, issueEntry } from './external-auth';
import type { Db } from './db/schema';
import type { ExternalGame } from './external';
import { matchCategory } from './report';
import type { GameRegistry } from './registry';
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
  async start(init: { roomId: string; gameId: string; rulesetId: string; gameOptions: unknown; seats: Array<{ userId: string; name: string }> }): Promise<string> {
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
    await this.d.db.updateTable('external_matches').set({ status: 'playing' }).where('id', '=', id).where('status', '=', 'starting').execute();
    this.index(id, init.roomId, seats);
    return id;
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
}
