import type { ClientMsg, ServerMsg, UserPublic } from '@platform/protocol';
import { clientMsg } from '@platform/protocol';
import { displayScore, ladderFor, activeSeason, DEFAULT_MU, DEFAULT_SIGMA } from './rating';
import type { Db } from './db/schema';
import { LobbyError, type Lobby } from './lobby';
import type { Subscriber } from './match/actor';
import type { ExternalMatches } from './external-matches';
import type { MatchManager } from './match/manager';
import type { GameRegistry } from './registry';
import { RateLimiter, uuid, type Clock, type Logger } from './util';

export interface Connection extends Subscriber {
  userId: string;
  user: UserPublic;
  close(code?: number, reason?: string): void;
}

/** 每個連線每秒最多 10 個指令（P-RT-04） */
const CMD_PER_SEC = 10;

/** 把 WebSocket 訊息分派到大廳與對局；平台內唯一處理連線生命週期的地方 */
export class Hub {
  private conns = new Map<string, Connection>();
  private byUser = new Map<string, Set<string>>();
  private cmdLimit: RateLimiter;
  private msgLimit: RateLimiter;

  constructor(
    private d: { db: Db; registry: GameRegistry; lobby: Lobby; matches: MatchManager; external: ExternalMatches; clock: Clock; log: Logger },
  ) {
    this.cmdLimit = new RateLimiter(CMD_PER_SEC, 1_000, d.clock);
    this.msgLimit = new RateLimiter(60, 10_000, d.clock);
  }

  newConnId(): string {
    return uuid();
  }

  isOnline(userId: string): boolean {
    return (this.byUser.get(userId)?.size ?? 0) > 0;
  }

  async open(conn: Connection): Promise<void> {
    this.conns.set(conn.id, conn);
    const set = this.byUser.get(conn.userId) ?? new Set();
    const first = set.size === 0;
    set.add(conn.id);
    this.byUser.set(conn.userId, set);
    const active = this.d.matches.activeMatchOf(conn.userId);
    // 進行中的外接對局也算（EXT-11）：玩家重新連線後可以回到對局頁面
    const ext = active ? null : this.d.external.activeOf(conn.userId);
    conn.send({
      type: 'welcome',
      user: conn.user,
      serverTime: this.d.clock.now(),
      activeMatch: active ? { matchId: active.id, roomId: active.roomId } : ext,
    });
    if (first) {
      await this.d.matches.setConnected(conn.userId, true);
      this.d.lobby.presenceChanged(conn.userId);
    }
  }

  async close(conn: Connection): Promise<void> {
    if (!this.conns.delete(conn.id)) return;
    this.d.matches.unsubscribeAll(conn);
    this.d.lobby.detach(conn);
    const set = this.byUser.get(conn.userId);
    set?.delete(conn.id);
    if (!set?.size) {
      this.byUser.delete(conn.userId);
      this.d.lobby.queue.leave(conn.userId);
      await this.d.matches.setConnected(conn.userId, false);
      this.d.lobby.presenceChanged(conn.userId);
    }
  }

  /** 使用者改名或升級後，更新所有連線上的身分 */
  updateUser(user: UserPublic): void {
    for (const id of this.byUser.get(user.id) ?? []) {
      const c = this.conns.get(id);
      if (c) c.user = user;
    }
  }

  /** 停權：關閉該使用者的所有連線 */
  kickUser(userId: string): void {
    for (const id of [...(this.byUser.get(userId) ?? [])]) this.conns.get(id)?.close(4003, 'banned');
  }

  async message(conn: Connection, raw: string): Promise<void> {
    if (raw.length > 16_384) return conn.close(1009, 'too large');
    if (!this.msgLimit.allow(conn.id)) return conn.send({ type: 'error', code: 'rate-limited', messageKey: 'platform.err.rate-limited' });
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return conn.send({ type: 'error', code: 'bad-json', messageKey: 'platform.err.bad-message' });
    }
    const parsed = clientMsg.safeParse(data);
    if (!parsed.success) return conn.send({ type: 'error', code: 'bad-message', messageKey: 'platform.err.bad-message' });
    try {
      await this.dispatch(conn, parsed.data);
    } catch (e) {
      if (e instanceof LobbyError) return conn.send({ type: 'error', code: e.code, messageKey: e.messageKey ?? `platform.err.${e.code}` });
      this.d.log.error('hub dispatch failed', { type: parsed.data.type, error: String((e as Error)?.stack ?? e) });
      conn.send({ type: 'error', code: 'internal', messageKey: 'platform.err.internal' });
    }
  }

  private async dispatch(conn: Connection, msg: ClientMsg): Promise<void> {
    const { lobby, matches } = this.d;
    switch (msg.type) {
      case 'hello': {
        if (msg.resume) {
          const m = matches.get(msg.resume.matchId);
          if (m) await m.subscribe(conn, { resumeFrom: msg.resume.lastVersion });
        }
        return;
      }
      case 'ping':
        return conn.send({ type: 'pong', t: msg.t, serverTime: this.d.clock.now() });
      case 'room.join': {
        const state = lobby.join(msg.roomId, conn.user, conn, msg.as);
        if (state.matchId) await matches.get(state.matchId)?.subscribe(conn);
        return;
      }
      case 'room.leave':
        return lobby.leave(msg.roomId, conn.userId);
      case 'room.sit':
        return lobby.sit(msg.roomId, conn.userId, msg.seat);
      case 'room.stand':
        return lobby.stand(msg.roomId, conn.userId);
      case 'room.ready':
        return lobby.ready(msg.roomId, conn.userId, msg.ready);
      case 'room.settings':
        return lobby.updateSettings(msg.roomId, conn.userId, msg.settings);
      case 'room.kick':
        return lobby.kick(msg.roomId, conn.userId, msg.userId);
      case 'room.transfer':
        return lobby.transfer(msg.roomId, conn.userId, msg.userId);
      case 'room.bot':
        return lobby.setBot(msg.roomId, conn.userId, msg.seat, msg.level);
      case 'room.seatMeta':
        return lobby.setSeatMeta(msg.roomId, conn.userId, msg.seat, msg.meta);
      case 'room.start':
        await lobby.start(msg.roomId, conn.userId);
        return;
      case 'room.rematch':
        return lobby.rematch(msg.roomId, conn.userId);
      case 'queue.join': {
        let score = 1000;
        if (msg.ranked) {
          const family = this.d.registry.ruleset(msg.gameId, msg.rulesetId)?.family;
          const season = await activeSeason(this.d.db, msg.gameId);
          if (family && season) {
            const ladderId = await ladderFor(this.d.db, msg.gameId, family, season.id);
            const r = await this.d.db.selectFrom('ratings').selectAll().where('user_id', '=', conn.userId).where('ladder_id', '=', ladderId).executeTakeFirst();
            score = displayScore(r?.mu ?? DEFAULT_MU, r?.sigma ?? DEFAULT_SIGMA);
          }
        }
        return lobby.queue.join(conn.user, conn, msg.gameId, msg.rulesetId, msg.ranked, score);
      }
      case 'queue.leave':
        return lobby.queue.leave(conn.userId);
      case 'match.watch': {
        const m = matches.get(msg.matchId);
        if (!m) throw new LobbyError('no-match');
        return m.subscribe(conn);
      }
      case 'match.unwatch':
        matches.get(msg.matchId)?.unsubscribe(conn.id);
        return;
      case 'cmd': {
        if (!this.cmdLimit.allow(conn.id)) {
          return conn.send({ type: 'reject', commandId: msg.commandId, code: 'rate-limited', messageKey: 'platform.err.rate-limited', resync: false });
        }
        const m = matches.get(msg.matchId);
        if (!m) return conn.send({ type: 'reject', commandId: msg.commandId, code: 'no-match', messageKey: 'platform.err.no-match', resync: false });
        return m.submit(conn, msg);
      }
      case 'match.autopass':
        return matches.get(msg.matchId)?.setAutopass(conn.userId, msg.on);
      case 'match.suspend': {
        const m = matches.get(msg.matchId);
        if (!m) throw new LobbyError('no-match');
        return m.suspendAction(conn, msg.action);
      }
      case 'chat':
        return lobby.chat(msg.roomId, conn.user, msg.text, msg.phrase);
    }
  }

  broadcastAll(msg: ServerMsg): void {
    for (const c of this.conns.values()) c.send(msg);
  }
}
