import { resolveBotLevel, type BotLevel, type SeatAttributes, type SeatMeta } from '@platform/game-sdk';
import type { RoomSeatState, RoomSettings, RoomState, RoomSummary, ServerMsg, UserPublic } from '@platform/protocol';
import { QUICK_PHRASES, roomSettings } from '@platform/protocol';
import type { PlayerAttributes } from './attributes';
import type { Db } from './db/schema';
import { ExternalError, type ExternalMatches } from './external-matches';
import type { Identity } from './identity';
import type { MatchSettings, Subscriber } from './match/actor';
import { ResumeError, type MatchManager } from './match/manager';
import { activeSeason } from './rating';
import type { GameRegistry } from './registry';
import { inviteCode, RateLimiter, uuid, type Clock, type Logger } from './util';

export class LobbyError extends Error {
  constructor(
    readonly code: string,
    readonly messageKey?: string,
  ) {
    super(code);
  }
}

interface SeatSlot {
  userId: string | null;
  bot: BotLevel | null;
  ready: boolean;
  seatedAt: number;
  meta?: SeatMeta;
}

interface Member {
  user: UserPublic;
  subs: Set<Subscriber>;
}

const KICK_BAN_MS = 10 * 60_000;
const IDLE_CLOSE_MS = 10 * 60_000;

class Room {
  id = uuid();
  code = inviteCode();
  state: RoomState['state'] = 'waiting';
  seats: SeatSlot[] = [];
  members = new Map<string, Member>();
  kicked = new Map<string, number>();
  matchId: string | null = null;
  lastMatchId: string | null = null;
  idleSince: number | null = null;
  /** 每次 `r.settings` 套用變更時遞增，讓跨 `await` 的並行 `updateSettings` 能基於最新設定重算而不互相覆寫 */
  settingsEpoch = 0;
  /** 續玩房（MATCH-36）：要續玩的暫存對局與保留給原使用者的座位；開始續玩之後清掉 */
  resume: { matchId: string; reserved: Array<{ seat: number; userId: string; name: string }> } | null = null;
  constructor(
    public hostId: string,
    public settings: RoomSettings,
    public quick: boolean,
  ) {
    this.resize(settings.seats);
  }
  resize(n: number) {
    while (this.seats.length < n) this.seats.push({ userId: null, bot: null, ready: false, seatedAt: 0 });
    this.seats.length = n;
  }
  seatOf(userId: string): number {
    return this.seats.findIndex((s) => s.userId === userId);
  }
  unreadyAll() {
    for (const s of this.seats) s.ready = false;
  }
}

export interface LobbyDeps {
  db: Db;
  registry: GameRegistry;
  matches: MatchManager;
  /** 外接遊戲伺服器的對局（EXT-04） */
  external: ExternalMatches;
  identity: Identity;
  /** 玩家資料：開局時快照每位真人在這款遊戲的欄位（REC-06） */
  attributes: PlayerAttributes;
  clock: Clock;
  log: Logger;
  /** 使用者是否有任何連線（房間座位顯示用） */
  isOnline: (userId: string) => boolean;
}

/** 房間與配對（SPEC §4） */
export class Lobby {
  private rooms = new Map<string, Room>();
  /** 正在開局的房間與它的真人：開局途中（建立對局、通知遊戲伺服器）要等 I/O，期間房間與玩家都視為已被佔用（EXT-11） */
  private starting = new Map<string, string[]>();
  /** 暫存對局 id → 它的續玩房（同一場對局同時只有一間，MATCH-36） */
  private resumeRooms = new Map<string, string>();
  private byCode = new Map<string, string>();
  private chatLimit: RateLimiter;
  readonly queue: QuickMatch;

  constructor(private d: LobbyDeps) {
    this.chatLimit = new RateLimiter(5, 10_000, d.clock);
    this.queue = new QuickMatch(this, d);
    d.matches.onEnded = (m, status) => void this.matchEnded(m.roomId, m.id, status);
    d.external.onEnded = (roomId, matchId, status) => void this.matchEnded(roomId, matchId, status);
    d.matches.onSuspended = (m) => void this.matchSuspended(m.roomId, m.id);
  }

  // ─── 查詢 ───

  get(roomId: string): Room | null {
    return this.rooms.get(roomId) ?? null;
  }

  /** 暫存對局目前的續玩房（沒有就 null） */
  resumeRoomOf(matchId: string): string | null {
    return this.resumeRooms.get(matchId) ?? null;
  }

  idByCode(code: string): string | null {
    return this.byCode.get(code.toUpperCase()) ?? null;
  }

  /** 公開房列表（P-ROOM-07） */
  list(filter: { gameId?: string; rulesetId?: string; ranked?: boolean }): RoomSummary[] {
    const out: RoomSummary[] = [];
    for (const r of this.rooms.values()) {
      if (r.settings.visibility !== 'public' || r.state === 'closed' || r.quick) continue;
      if (filter.gameId && r.settings.gameId !== filter.gameId) continue;
      if (filter.rulesetId && r.settings.rulesetId !== filter.rulesetId) continue;
      if (filter.ranked !== undefined && r.settings.ranked !== filter.ranked) continue;
      out.push({
        id: r.id,
        code: null,
        gameId: r.settings.gameId,
        rulesetId: r.settings.rulesetId,
        ranked: r.settings.ranked,
        seats: r.seats.length,
        taken: r.seats.filter((s) => s.userId || s.bot).length,
        state: r.state,
        hostName: r.members.get(r.hostId)?.user.name ?? '',
        spectators: r.settings.spectators,
      });
    }
    return out.sort((a, b) => Number(a.state !== 'waiting') - Number(b.state !== 'waiting'));
  }

  stateOf(r: Room): RoomState {
    const seats: RoomSeatState[] = r.seats.map((s, seat) => {
      const m = s.userId ? r.members.get(s.userId) : null;
      return {
        seat,
        user: m?.user ?? null,
        bot: s.bot,
        ready: s.ready,
        connected: s.userId ? this.d.isOnline(s.userId) : true,
        ...(s.meta !== undefined ? { meta: s.meta } : {}),
      };
    });
    const seated = new Set(r.seats.map((s) => s.userId).filter(Boolean));
    return {
      id: r.id,
      code: r.code,
      hostId: r.hostId,
      settings: r.settings,
      state: r.state,
      seats,
      spectators: [...r.members.values()].filter((m) => !seated.has(m.user.id)).map((m) => m.user),
      matchId: r.matchId,
      lastMatchId: r.lastMatchId,
      blockedKey: r.state === 'waiting' ? this.blockedReasonSync(r) : null,
      quick: r.quick,
      resume: r.resume,
    };
  }

  private broadcast(r: Room, msg?: ServerMsg) {
    const m = msg ?? { type: 'room.state', room: this.stateOf(r) };
    for (const mem of r.members.values()) for (const s of mem.subs) s.send(m);
  }

  /** 玩家是否在進行中的對局裡有座位，或在別的房間正在開局：託管對局或外接對局（P-ROOM-10、EXT-11）；`exceptRoom` 是自己這間房 */
  private inMatch(userId: string, exceptRoom?: string): boolean {
    for (const [roomId, users] of this.starting) if (roomId !== exceptRoom && users.includes(userId)) return true;
    return !!this.d.matches.activeMatchOf(userId) || !!this.d.external.activeOf(userId);
  }

  // ─── 設定驗證 ───

  private validate(settings: RoomSettings): RoomSettings {
    const s = roomSettings.parse(settings);
    const ruleset = this.d.registry.ruleset(s.gameId, s.rulesetId);
    if (!ruleset) throw new LobbyError('unknown-ruleset');
    // 外接遊戲不能是積分局、不能有電腦（EXT-03、EXT-03a）
    if (this.d.registry.current(s.gameId)?.external) {
      if (s.ranked) throw new LobbyError('external-ranked');
      if (s.botFill) throw new LobbyError('external-no-bots');
    }
    // 積分局必須計時（MATCH-18）：不計時的對局可以被無限拖延
    if (s.ranked && s.timing === 'untimed') throw new LobbyError('ranked-untimed');
    if (s.seats < ruleset.seats.min || s.seats > ruleset.seats.max) throw new LobbyError('bad-seat-count');
    if (s.ranked) {
      if (!ruleset.rankedEligible) throw new LobbyError('ranked-ruleset');
      const opts = ruleset.options.safeParse({});
      if (!opts.success) throw new LobbyError('bad-game-options');
      // 積分局設定鎖定：標準窗口、不補電腦、遊戲選項用規則組預設值（P-ROOM-06、P-MATCH-16、ROOM-11f）
      return { ...s, windowMode: 'standard', botFill: null, gameOptions: opts.data as Record<string, unknown> };
    }
    if (s.botFill && ruleset.botLevels && !ruleset.botLevels.includes(s.botFill)) throw new LobbyError('bad-bot-level');
    const opts = ruleset.options.safeParse(s.gameOptions);
    if (!opts.success) throw new LobbyError('bad-game-options');
    return { ...s, gameOptions: opts.data as Record<string, unknown> };
  }

  // ─── 房間操作 ───

  /** 積分局資格（ROOM-06）：規則組可計分，且在進行中賽季的核可清單內；建房、改設定與排隊都用同一個檢查 */
  async ensureRankedApproved(gameId: string, rulesetId: string): Promise<void> {
    const ruleset = this.d.registry.ruleset(gameId, rulesetId);
    if (!ruleset?.rankedEligible) throw new LobbyError('ranked-ruleset');
    const season = await activeSeason(this.d.db, gameId);
    const approved: string[] = season ? JSON.parse(season.approved) : [];
    if (!approved.includes(ruleset.family)) throw new LobbyError('ranked-ruleset');
  }

  async create(host: UserPublic, settings: RoomSettings, opts: { quick?: boolean } = {}): Promise<Room> {
    const s = this.validate(settings);
    if (s.ranked && !opts.quick) {
      if (!(await this.d.identity.isVerifiedMember(host.id))) throw new LobbyError('ranked-requires-member');
      await this.ensureRankedApproved(s.gameId, s.rulesetId);
    }
    const r = new Room(host.id, s, !!opts.quick);
    while (this.byCode.has(r.code)) r.code = inviteCode();
    this.rooms.set(r.id, r);
    this.byCode.set(r.code, r.id);
    r.members.set(host.id, { user: host, subs: new Set() });
    r.idleSince = this.d.clock.now();
    await this.persist(r);
    this.scheduleIdle(r);
    return r;
  }

  join(roomId: string, user: UserPublic, sub: Subscriber, as: 'player' | 'spectator' = 'player'): RoomState {
    const r = this.mustGet(roomId);
    const until = r.kicked.get(user.id);
    if (until && until > this.d.clock.now()) throw new LobbyError('kicked');
    let m = r.members.get(user.id);
    if (!m) {
      m = { user, subs: new Set() };
      r.members.set(user.id, m);
    }
    m.user = user;
    m.subs.add(sub);
    r.idleSince = null;
    // 入房時自動入座第一個空位（還沒開始、而且不是觀戰）
    if (as === 'player' && r.state === 'waiting' && r.seatOf(user.id) < 0) {
      // 續玩房只能坐保留給自己的座位（MATCH-36）
      const free = r.resume ? (r.resume.reserved.find((x) => x.userId === user.id)?.seat ?? -1) : r.seats.findIndex((s) => !s.userId && !s.bot);
      if (free >= 0 && !r.seats[free]!.userId && !r.seats[free]!.bot && !this.starting.has(r.id) && !this.inMatch(user.id) && (!r.settings.ranked || user.kind === 'member')) {
        this.seatUser(r, user.id, free);
        if (r.settings.ranked) this.recheckRankedSeat(r, user.id);
      }
    }
    this.broadcast(r);
    return this.stateOf(r);
  }

  /**
   * 積分等待房的自動入座只能同步檢查 `kind`；背景補查帳號是否真的通過驗證（ROOM-06），
   * 沒有通過（例如舊版留下的未驗證密碼帳號）就把座位讓出來。開局時 `startReserved` 仍會嚴格阻擋
   */
  private recheckRankedSeat(r: Room, userId: string): void {
    void this.d.identity.isVerifiedMember(userId).then(
      (ok) => {
        if (ok || r.state !== 'waiting' || !r.settings.ranked) return;
        const cur = r.seatOf(userId);
        if (cur < 0) return;
        r.seats[cur] = { userId: null, bot: null, ready: false, seatedAt: 0 };
        void this.changed(r).catch(() => undefined);
      },
      () => undefined,
    );
  }

  /** 連線關閉時，把這個連線從所有房間移除（不等於離開房間） */
  detach(sub: Subscriber): void {
    for (const r of this.rooms.values()) {
      if (!sub.userId) continue;
      const m = r.members.get(sub.userId);
      if (m?.subs.delete(sub)) this.broadcast(r);
    }
  }

  /** 使用者上線／離線時更新座位顯示 */
  presenceChanged(userId: string): void {
    for (const r of this.rooms.values()) if (r.members.has(userId)) this.broadcast(r);
  }

  async leave(roomId: string, userId: string): Promise<void> {
    const r = this.mustGet(roomId);
    const seat = r.seatOf(userId);
    if (r.state === 'playing' && r.matchId) {
      // 對局中離開房間等於放棄，由電腦代打到結束（P-ROOM-09）
      await this.d.matches.get(r.matchId)?.leave(userId);
    }
    if (seat >= 0 && r.state !== 'playing') {
      const keepMeta = r.resume && r.seats[seat]!.meta !== undefined ? { meta: r.seats[seat]!.meta } : {};
      r.seats[seat] = { userId: null, bot: null, ready: false, seatedAt: 0, ...keepMeta };
    }
    const subs = r.members.get(userId)?.subs ?? new Set();
    r.members.delete(userId);
    for (const s of subs) s.send({ type: 'room.closed', roomId: r.id, reason: 'left' });
    if (r.hostId === userId) this.transferHost(r);
    if (r.state === 'closed') return;
    if (!r.members.size) r.idleSince = this.d.clock.now();
    await this.persist(r);
    this.broadcast(r);
  }

  /** 房主離開：移交給最早入座的真人；沒有真人就關房（P-ROOM-04） */
  private transferHost(r: Room) {
    const next = r.seats
      .filter((s) => s.userId && s.userId !== r.hostId && r.members.has(s.userId))
      .sort((a, b) => a.seatedAt - b.seatedAt)[0];
    if (next) r.hostId = next.userId!;
    else if (r.state !== 'playing') void this.close(r, 'host-left');
  }

  private seatUser(r: Room, userId: string, seat: number) {
    const cur = r.seatOf(userId);
    if (cur === seat) return;
    if (cur >= 0) {
      const keepCurMeta = r.resume && r.seats[cur]!.meta !== undefined ? { meta: r.seats[cur]!.meta } : {};
      r.seats[cur] = { userId: null, bot: null, ready: false, seatedAt: 0, ...keepCurMeta };
    }
    const keepTargetMeta = r.resume && r.seats[seat]!.meta !== undefined ? { meta: r.seats[seat]!.meta } : {};
    r.seats[seat] = { userId, bot: null, ready: false, seatedAt: this.d.clock.now(), ...keepTargetMeta };
  }

  async sit(roomId: string, userId: string, seat: number): Promise<void> {
    const r = this.mustWaiting(roomId);
    if (this.starting.has(r.id)) throw new LobbyError('start-in-progress');
    const mem = r.members.get(userId);
    if (!mem) throw new LobbyError('not-in-room');
    if (r.settings.ranked && !(await this.d.identity.isVerifiedMember(userId))) throw new LobbyError('ranked-requires-member');
    if (this.isClosed(r)) throw new LobbyError('no-room');
    if (r.state !== 'waiting') throw new LobbyError('room-not-waiting');
    if (this.starting.has(r.id)) throw new LobbyError('start-in-progress');
    if (r.members.get(userId) !== mem) throw new LobbyError('not-in-room');
    if (seat < 0 || seat >= r.seats.length) throw new LobbyError('bad-seat');
    const s = r.seats[seat]!;
    if (r.resume && !r.resume.reserved.some((x) => x.userId === userId && x.seat === seat)) throw new LobbyError('seat-reserved');
    if (s.userId && s.userId !== userId) throw new LobbyError('seat-taken');
    if (s.bot) throw new LobbyError('seat-taken');
    if (this.inMatch(userId)) throw new LobbyError('already-in-match');
    this.seatUser(r, userId, seat);
    await this.changed(r);
  }

  async stand(roomId: string, userId: string): Promise<void> {
    const r = this.mustWaiting(roomId);
    if (this.starting.has(r.id)) throw new LobbyError('start-in-progress');
    const seat = r.seatOf(userId);
    if (seat >= 0) {
      const keepMeta = r.resume && r.seats[seat]!.meta !== undefined ? { meta: r.seats[seat]!.meta } : {};
      r.seats[seat] = { userId: null, bot: null, ready: false, seatedAt: 0, ...keepMeta };
    }
    await this.changed(r);
  }

  async ready(roomId: string, userId: string, ready: boolean): Promise<void> {
    const r = this.mustWaiting(roomId);
    if (this.starting.has(r.id)) throw new LobbyError('start-in-progress');
    const seat = r.seatOf(userId);
    if (seat < 0) throw new LobbyError('not-seated');
    r.seats[seat]!.ready = ready;
    await this.changed(r);
  }

  /** 開始前房主可以改設定；任何設定變更都會取消所有人的準備狀態（P-ROOM-03） */
  async updateSettings(roomId: string, userId: string, patch: Partial<RoomSettings>): Promise<void> {
    const r = this.mustWaiting(roomId);
    if (this.starting.has(r.id)) throw new LobbyError('start-in-progress');
    this.mustHost(r, userId);
    if (r.resume) throw new LobbyError('resume-locked');
    if (patch.ranked && !r.settings.ranked && !(await this.d.identity.isVerifiedMember(userId))) throw new LobbyError('ranked-requires-member');
    if (this.starting.has(r.id) || r.state !== 'waiting') throw new LobbyError(this.starting.has(r.id) ? 'start-in-progress' : 'room-not-waiting');
    this.mustHost(r, userId);
    const computeNext = () => {
      const nextGameId = patch.gameId ?? r.settings.gameId;
      const nextRulesetId = patch.rulesetId ?? r.settings.rulesetId;
      const targetRuleset = this.d.registry.ruleset(nextGameId, nextRulesetId);
      const adjustedPatch = { ...patch };
      // 切換規則組且未顯式指定 botFill 時，將不再允許的補位電腦等級降級至規則組允許的等級（ROOM-11c）
      if (
        patch.rulesetId &&
        patch.rulesetId !== r.settings.rulesetId &&
        patch.botFill === undefined &&
        r.settings.botFill &&
        targetRuleset?.botLevels &&
        !targetRuleset.botLevels.includes(r.settings.botFill)
      ) {
        adjustedPatch.botFill = resolveBotLevel(r.settings.botFill, targetRuleset.botLevels);
      }
      return { targetRuleset, next: this.validate({ ...r.settings, ...adjustedPatch }) };
    };
    const verified = new Set<string>();
    let { targetRuleset, next } = computeNext();
    let baseEpoch = r.settingsEpoch;
    let checkedApprovedKey = '';
    for (;;) {
      if (this.starting.has(r.id) || r.state !== 'waiting') throw new LobbyError(this.starting.has(r.id) ? 'start-in-progress' : 'room-not-waiting');
      this.mustHost(r, userId);
      if (baseEpoch !== r.settingsEpoch) {
        ({ targetRuleset, next } = computeNext());
        baseEpoch = r.settingsEpoch;
      }
      if (!next.ranked) break;
      const key = `${next.gameId}|${next.rulesetId}`;
      if (checkedApprovedKey !== key) {
        // 積分局：規則組必須在進行中賽季的核可清單內（ROOM-06）
        await this.ensureRankedApproved(next.gameId, next.rulesetId);
        checkedApprovedKey = key;
        continue;
      }
      const pending = r.seats.flatMap((s) => (s.userId && !verified.has(s.userId) ? [s.userId] : []));
      if (!pending.length) break;
      for (const u of pending) {
        if (!(await this.d.identity.isVerifiedMember(u))) throw new LobbyError('ranked-requires-member');
        verified.add(u);
      }
    }
    if (next.seats < r.seats.filter((s) => s.userId || s.bot).length) {
      // 縮減座位時不能把已入座的人擠掉
      const lost = r.seats.slice(next.seats).some((s) => s.userId || s.bot);
      if (lost) throw new LobbyError('seats-occupied');
    }
    if (next.ranked) {
      for (const s of r.seats) {
        if (s.bot) {
          s.bot = null;
          delete s.meta;
        }
      }
    } else if (targetRuleset?.botLevels) {
      // 切換規則組後同步清除或降級已入座但不被允許的電腦等級（ROOM-11c）
      for (const s of r.seats) {
        if (s.bot && !targetRuleset.botLevels.includes(s.bot)) {
          s.bot = resolveBotLevel(s.bot, targetRuleset.botLevels);
          if (!s.bot) delete s.meta;
        }
      }
    }
    const rulesetChanged = next.gameId !== r.settings.gameId || next.rulesetId !== r.settings.rulesetId;
    r.settings = next;
    r.settingsEpoch++;
    r.resize(next.seats);
    if (rulesetChanged) {
      const nextGame = this.d.registry.current(next.gameId);
      const nextSchema = targetRuleset?.seatMetaSchema ?? nextGame?.module.seatMetaSchema;
      for (const s of r.seats) {
        if (s.meta === undefined) continue;
        if (!nextSchema) {
          delete s.meta;
          continue;
        }
        const parsed = nextSchema.safeParse(s.meta);
        if (!parsed.success || !parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
          delete s.meta;
        } else {
          s.meta = parsed.data as SeatMeta;
        }
      }
    }
    r.unreadyAll();
    await this.changed(r);
  }

  /** 開始前房主可以踢人；被踢的人 10 分鐘內不能再加入同一房（P-ROOM-05） */
  async kick(roomId: string, hostId: string, userId: string): Promise<void> {
    const r = this.mustWaiting(roomId);
    if (this.starting.has(r.id)) throw new LobbyError('start-in-progress');
    this.mustHost(r, hostId);
    if (r.resume) throw new LobbyError('resume-locked');
    if (userId === hostId) throw new LobbyError('cannot-kick-self');
    r.kicked.set(userId, this.d.clock.now() + KICK_BAN_MS);
    const seat = r.seatOf(userId);
    if (seat >= 0) r.seats[seat] = { userId: null, bot: null, ready: false, seatedAt: 0 };
    const subs = r.members.get(userId)?.subs ?? new Set();
    r.members.delete(userId);
    for (const s of subs) s.send({ type: 'room.closed', roomId: r.id, reason: 'kicked' });
    await this.changed(r);
  }

  async transfer(roomId: string, hostId: string, userId: string): Promise<void> {
    const r = this.mustGet(roomId);
    this.mustHost(r, hostId);
    if (!r.members.has(userId)) throw new LobbyError('not-in-room');
    r.hostId = userId;
    await this.changed(r);
  }

  async setBot(roomId: string, hostId: string, seat: number, level: BotLevel | null): Promise<void> {
    const r = this.mustWaiting(roomId);
    if (this.starting.has(r.id)) throw new LobbyError('start-in-progress');
    this.mustHost(r, hostId);
    if (r.resume) throw new LobbyError('resume-locked');
    if (r.settings.ranked && level) throw new LobbyError('ranked-no-bots');
    if (level && this.d.registry.current(r.settings.gameId)?.external) throw new LobbyError('external-no-bots');
    const ruleset = this.d.registry.ruleset(r.settings.gameId, r.settings.rulesetId);
    if (level && ruleset?.botLevels && !ruleset.botLevels.includes(level)) throw new LobbyError('bad-bot-level');
    const s = r.seats[seat];
    if (!s) throw new LobbyError('bad-seat');
    if (s.userId) throw new LobbyError('seat-taken');
    const keepMeta = level !== null && s.bot !== null && s.meta !== undefined ? { meta: s.meta } : {};
    r.seats[seat] = { userId: null, bot: level, ready: false, seatedAt: 0, ...keepMeta };
    await this.changed(r);
  }

  /** 設定或清除座位自訂資料（SDK 6.1）：真人可改自己座位，房主可改任何電腦座位或自己座位 */
  async setSeatMeta(roomId: string, userId: string, seat: number, meta: SeatMeta | null): Promise<void> {
    const r = this.mustWaiting(roomId);
    if (this.starting.has(r.id)) throw new LobbyError('start-in-progress');
    if (r.resume) throw new LobbyError('resume-locked');
    if (!r.members.has(userId)) throw new LobbyError('not-in-room');
    const s = r.seats[seat];
    if (!s) throw new LobbyError('bad-seat');
    if (s.userId) {
      if (s.userId !== userId) throw new LobbyError('not-seat-owner');
    } else if (s.bot) {
      if (r.hostId !== userId) throw new LobbyError('not-host');
    } else {
      throw new LobbyError('seat-empty');
    }
    const g = this.d.registry.current(r.settings.gameId);
    const ruleset = g?.module.rulesets.find((x) => x.id === r.settings.rulesetId);
    const schema = ruleset?.seatMetaSchema ?? g?.module.seatMetaSchema;
    if (!schema) throw new LobbyError('seat-meta-unsupported');
    let nextMeta: SeatMeta | undefined;
    if (meta !== null) {
      const parsed = schema.safeParse(meta);
      if (!parsed.success || !parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
        throw new LobbyError('bad-seat-meta');
      }
      nextMeta = parsed.data as SeatMeta;
    }
    if (g?.module.validateSeatMeta) {
      const candidate = r.seats.map((slot, idx) => ({
        seat: idx,
        occupied: Boolean(slot.userId || slot.bot),
        meta: idx === seat ? nextMeta : slot.meta,
      }));
      const err = g.module.validateSeatMeta(candidate, r.settings.rulesetId, 'edit');
      if (err) throw new LobbyError('invalid-seat-meta', err);
    }
    if (nextMeta === undefined) delete s.meta;
    else s.meta = nextMeta;
    await this.changed(r);
  }

  private async changed(r: Room) {
    await this.persist(r);
    this.broadcast(r);
  }

  /** 同步檢查開始條件（不含需要查資料庫的積分資格），回傳 i18n key */
  private blockedReasonSync(r: Room): string | null {
    // 續玩房（MATCH-36a）：所有保留座位的真人都要入座並準備；規則版本在載入對局時才檢查
    if (r.resume) {
      if (r.resume.reserved.some((x) => r.seatOf(x.userId) !== x.seat)) return 'room.blocked.resume-absent';
      if (r.seats.some((s) => s.userId && !s.ready && s.userId !== r.hostId)) return 'room.blocked.not-ready';
      return null;
    }
    const ruleset = this.d.registry.ruleset(r.settings.gameId, r.settings.rulesetId);
    if (!ruleset) return 'room.blocked.ruleset';
    const humans = r.seats.filter((s) => s.userId);
    const bots = r.seats.filter((s) => s.bot);
    const fill = r.settings.botFill ? r.seats.length - humans.length - bots.length : 0;
    // 全電腦對局（G4）：只限休閒房，而且房主在房內觀戰（D-PLAT-27）
    if (!humans.length && (r.settings.ranked || !r.members.has(r.hostId))) return 'room.blocked.no-humans';
    if (humans.length + bots.length + fill < ruleset.seats.min) return 'room.blocked.not-enough';
    if (humans.some((s) => !s.ready && s.userId !== r.hostId)) return 'room.blocked.not-ready';
    if (r.settings.ranked && (bots.length || r.settings.botFill)) return 'room.blocked.ranked-bots';
    const g = this.d.registry.current(r.settings.gameId);
    if (g?.module.validateSeatMeta) {
      const err = g.module.validateSeatMeta(
        r.seats.map((s, idx) => ({
          seat: idx,
          occupied: Boolean(s.userId || s.bot || r.settings.botFill),
          meta: s.userId || s.bot ? s.meta : undefined,
        })),
        r.settings.rulesetId,
        'start',
      );
      if (err) return err;
    }
    return null;
  }

  /** 開始條件：人數達下限、所有真人都已準備；積分局另見 P-ROOM-06 */
  async start(roomId: string, hostId: string, opts: { force?: boolean } = {}): Promise<string> {
    const r = this.mustWaiting(roomId);
    if (!opts.force) this.mustHost(r, hostId);
    // 房主按下開始就等於準備好了
    const hs = r.seatOf(hostId);
    if (hs >= 0) r.seats[hs]!.ready = true;
    if (opts.force) for (const s of r.seats) if (s.userId) s.ready = true;
    const blocked = this.blockedReasonSync(r);
    if (blocked) {
      if (blocked.startsWith('room.blocked.')) throw new LobbyError(blocked.replace('room.blocked.', 'start-'));
      throw new LobbyError('invalid-seat-meta', blocked);
    }
    if (r.resume) return this.startResume(r);
    const g = this.d.registry.current(r.settings.gameId)!;
    const ruleset = g.module.rulesets.find((x) => x.id === r.settings.rulesetId)!;
    const humans = r.seats.filter((s) => s.userId);
    // 同一間房開局途中不能再開始；玩家在別間房進行中或開局中也不行。檢查與預約之間沒有 await，所以不會交錯（EXT-11）
    if (this.starting.has(r.id)) throw new LobbyError('start-in-progress');
    for (const s of humans) if (this.inMatch(s.userId!, r.id)) throw new LobbyError('already-in-match');
    this.starting.set(r.id, humans.map((s) => s.userId!));
    try {
      return await this.startReserved(r, g, ruleset, humans);
    } finally {
      this.starting.delete(r.id);
    }
  }

  /** `start` 通過檢查並預約之後的部分：積分資格、建立對局或通知遊戲伺服器 */
  private async startReserved(r: Room, g: NonNullable<ReturnType<GameRegistry['current']>>, ruleset: { rankedEligible: boolean; family: string; seats: { min: number } }, humans: Room['seats']): Promise<string> {
    const settings = { ...r.settings };
    // 進入任何 await 之前快照座位與玩家名稱：期間離房的真人會被 leave() 從 members 與座位移除，名稱與座位編號不能再回頭查
    const roomSeats = r.seats.map((s, seatIndex) => ({
      ...s,
      meta: s.meta !== undefined ? structuredClone(s.meta) : undefined,
      seatIndex,
      name: s.userId ? (r.members.get(s.userId)?.user.name ?? '?') : null,
    }));
    const names = new Map(roomSeats.filter((s) => s.userId).map((s) => [s.userId!, s.name ?? '?'] as const));
    if (settings.ranked) {
      if (!ruleset.rankedEligible) throw new LobbyError('ranked-ruleset');
      const season = await activeSeason(this.d.db, settings.gameId);
      const approved: string[] = season ? JSON.parse(season.approved) : [];
      if (!approved.includes(ruleset.family)) throw new LobbyError('ranked-ruleset');
      for (const s of humans) if (!(await this.d.identity.isVerifiedMember(s.userId!))) throw new LobbyError('ranked-requires-member');
    }
    // 開局 await 期間所有真人離房會關閉房間：不再建立孤兒對局或通知遊戲伺服器
    if (this.isClosed(r)) throw new LobbyError('no-room');
    if (g.external) return this.startExternal(r, humans.map((s) => s.userId!), names);
    // 開局當下快照每位真人在這款遊戲的玩家資料（REC-06）；之後玩家改設定不影響這一局，電腦座位是空物件
    const attrs = await this.d.attributes.snapshot(humans.map((s) => s.userId!), settings.gameId);
    if (this.isClosed(r)) throw new LobbyError('no-room');
    // 依座位順序組成對局：空位由電腦補上，沒有補位就略過空位
    const seats: Array<{ userId: string | null; bot: BotLevel | null; name: string; attributes: SeatAttributes; meta?: SeatMeta }> = [];
    let botN = 0;
    for (const s of roomSeats) {
      const metaPart = s.meta !== undefined ? { meta: s.meta } : {};
      if (s.userId) seats.push({ userId: s.userId, bot: null, name: s.name ?? '?', attributes: attrs.get(s.userId) ?? {}, ...metaPart });
      else if (s.bot) seats.push({ userId: null, bot: s.bot, name: `bot-${++botN}`, attributes: {}, ...metaPart });
      else if (settings.botFill) seats.push({ userId: null, bot: settings.botFill, name: `bot-${++botN}`, attributes: {} });
    }
    if (seats.length < ruleset.seats.min) throw new LobbyError('start-not-enough');
    const m = await this.d.matches.create({
      roomId: r.id,
      gameId: settings.gameId,
      rulesetId: settings.rulesetId,
      gameOptions: settings.gameOptions,
      seats: seats.map((x, seat) => ({ seat, ...x })),
      settings: { timing: settings.timing, windowMode: settings.windowMode, ranked: settings.ranked, spectators: settings.spectators },
    });
    // 建立對局期間房間已關閉：不復活房間，真人全部改由電腦代打讓這場對局自行結束
    if (this.isClosed(r)) {
      for (const s of roomSeats) if (s.userId) await m.leave(s.userId);
      throw new LobbyError('no-room');
    }
    r.state = 'playing';
    r.matchId = m.id;
    // 開局 await 期間離開過房間的真人（含離開後立刻以觀戰身分重進）：join 在開局中不會自動入座，
    // 所以座位上找不到他代表他離開過，對局需同步改由電腦代打，避免殘留幽靈座位
    for (const s of roomSeats) if (s.userId && r.seatOf(s.userId) !== s.seatIndex) await m.leave(s.userId);
    await this.changed(r);
    // 房間裡的人自動訂閱對局
    for (const mem of r.members.values()) for (const sub of mem.subs) await m.subscribe(sub);
    return m.id;
  }

  /**
   * 開始續玩（MATCH-36a、MATCH-37）：所有需要在場的真人都不在其他進行中的對局，載入暫存的對局之後房間進入對局。
   * 規則版本不可用時 `matches.resume` 在動資料庫之前就拒絕，對局維持暫存。
   */
  private async startResume(r: Room): Promise<string> {
    const info = r.resume!;
    const humans = info.reserved.map((x) => x.userId);
    if (this.starting.has(r.id)) throw new LobbyError('start-in-progress');
    for (const u of humans) if (this.inMatch(u, r.id)) throw new LobbyError('already-in-match');
    this.starting.set(r.id, humans);
    try {
      let m;
      try {
        m = await this.d.matches.resume(info.matchId, r.id);
      } catch (e) {
        if (e instanceof ResumeError) throw new LobbyError(e.code);
        throw e;
      }
      // 續玩載入期間房間已關閉：不復活房間，真人全部改由電腦代打
      if (this.isClosed(r)) {
        for (const u of humans) await m.leave(u);
        throw new LobbyError('no-room');
      }
      this.resumeRooms.delete(info.matchId);
      r.resume = null;
      r.state = 'playing';
      r.matchId = m.id;
      // 續玩載入期間離開的真人（含離房後立刻觀戰重進）：對局同步交給電腦代打；仍在原座且離線者標為離線
      for (const x of info.reserved) {
        if (r.seatOf(x.userId) !== x.seat) await m.leave(x.userId);
        else if (!this.d.isOnline(x.userId)) await this.d.matches.setConnected(x.userId, false);
      }
      await this.changed(r);
      for (const mem of r.members.values()) for (const sub of mem.subs) await m.subscribe(sub);
      return m.id;
    } finally {
      this.starting.delete(r.id);
    }
  }

  /**
   * 發起續玩（MATCH-36）：座位上沒有離開房間的真人，為暫存的對局取得或建立唯一的續玩房。
   * 房間的設定與原對局相同；真人座位保留給原使用者，已離開房間的座位與電腦座位續玩後由電腦代打。
   */
  async openResume(user: UserPublic, matchId: string): Promise<Room> {
    const row = await this.d.db.selectFrom('matches').selectAll().where('id', '=', matchId).executeTakeFirst();
    if (!row || row.status !== 'suspended') throw new LobbyError('not-suspended');
    const sus = await this.d.db.selectFrom('match_suspensions').selectAll().where('match_id', '=', matchId).where('resumed_at', 'is', null).orderBy('suspended_at', 'desc').executeTakeFirstOrThrow();
    const left = JSON.parse(sus.left_seats) as number[];
    const seatRows = await this.d.db.selectFrom('match_seats').selectAll().where('match_id', '=', matchId).orderBy('seat').execute();
    const mine = seatRows.find((s) => s.user_id === user.id);
    if (!mine) throw new LobbyError('resume-not-seated');
    if (left.includes(mine.seat)) throw new LobbyError('resume-left');

    // 讀資料庫期間續玩可能已經開始（續玩的 actor 在房間清掉登記之前就已經登記）：這時對局已不是暫存
    if (this.d.matches.get(matchId)) throw new LobbyError('not-suspended');
    // 檢查與登記之間沒有 await：同時按續玩的人會進同一間
    const found = this.resumeRooms.get(matchId);
    const existing = found ? this.rooms.get(found) : undefined;
    if (existing && existing.state !== 'closed') {
      existing.members.set(user.id, existing.members.get(user.id) ?? { user, subs: new Set() });
      return existing;
    }
    const opts = JSON.parse(row.options) as { settings: MatchSettings; gameOptions: Record<string, unknown> };
    const settings: RoomSettings = {
      gameId: row.game_id,
      rulesetId: row.ruleset_id,
      seats: seatRows.length,
      visibility: 'private',
      ranked: false,
      timing: opts.settings.timing,
      windowMode: opts.settings.windowMode,
      botFill: null,
      spectators: opts.settings.spectators,
      gameOptions: opts.gameOptions,
    };
    const r = new Room(user.id, settings, false);
    while (this.byCode.has(r.code)) r.code = inviteCode();
    r.resume = { matchId, reserved: seatRows.filter((s) => s.user_id && !left.includes(s.seat)).map((s) => ({ seat: s.seat, userId: s.user_id!, name: s.name })) };
    // 電腦座位維持；已離開房間的座位續玩後由電腦代打，在房間裡也顯示成電腦
    r.seats = seatRows.map((s) => ({
      userId: null,
      bot: s.bot_level ? (s.bot_level as BotLevel) : left.includes(s.seat) ? 'normal' : null,
      ready: false,
      seatedAt: 0,
      ...(s.meta != null ? { meta: JSON.parse(s.meta) as SeatMeta } : {}),
    }));
    this.rooms.set(r.id, r);
    this.byCode.set(r.code, r.id);
    this.resumeRooms.set(matchId, r.id);
    r.members.set(user.id, { user, subs: new Set() });
    r.idleSince = this.d.clock.now();
    await this.persist(r);
    this.scheduleIdle(r);
    return r;
  }

  /** 對局暫存：原房間關閉（MATCH-30） */
  private async matchSuspended(roomId: string, matchId: string) {
    const r = this.rooms.get(roomId);
    if (!r || r.matchId !== matchId) return;
    r.matchId = null;
    await this.close(r, 'suspended');
  }

  /** 外接遊戲的開局（EXT-04）：對局由遊戲伺服器執行，平台只記錄並通知；通知失敗時房間維持等待（EXT-04a） */
  private async startExternal(r: Room, userIds: string[], names?: ReadonlyMap<string, string>): Promise<string> {
    const settings = { ...r.settings };
    if (userIds.length < this.d.registry.ruleset(settings.gameId, settings.rulesetId)!.seats.min) throw new LobbyError('start-not-enough');
    let matchId: string;
    try {
      matchId = await this.d.external.start({
        roomId: r.id,
        gameId: settings.gameId,
        rulesetId: settings.rulesetId,
        gameOptions: settings.gameOptions,
        seats: userIds.map((userId) => ({ userId, name: names?.get(userId) ?? r.members.get(userId)?.user.name ?? '?' })),
        canCommit: () => !this.isClosed(r),
      });
    } catch (e) {
      if (e instanceof ExternalError && e.code === 'room-closed') throw new LobbyError('no-room');
      if (e instanceof ExternalError && e.code === 'external-start-failed') throw new LobbyError('external-start-failed');
      throw e;
    }
    if (this.isClosed(r)) {
      await this.d.external.cancelPendingStart(matchId);
      throw new LobbyError('no-room');
    }
    r.state = 'playing';
    r.matchId = matchId;
    await this.changed(r);
    return matchId;
  }

  private async matchEnded(roomId: string, matchId: string, _status: 'finished' | 'aborted') {
    const r = this.rooms.get(roomId);
    if (!r || r.matchId !== matchId) return;
    r.state = 'finished';
    r.lastMatchId = matchId;
    r.matchId = null;
    // 對局中離開的人移出座位
    r.seats.forEach((s, i) => {
      if (s.userId && !r.members.has(s.userId)) r.seats[i] = { userId: null, bot: null, ready: false, seatedAt: 0 };
    });
    if (!r.members.size) {
      await this.close(r, 'empty');
      return;
    }
    if (!r.members.has(r.hostId)) this.transferHost(r);
    await this.changed(r);
  }

  /** 再來一局：finished → waiting（SPEC §4 狀態機） */
  async rematch(roomId: string, userId: string): Promise<void> {
    const r = this.mustGet(roomId);
    if (r.state !== 'finished') throw new LobbyError('not-finished');
    this.mustHost(r, userId);
    r.state = 'waiting';
    r.unreadyAll();
    await this.changed(r);
  }

  async close(r: Room, reason: string): Promise<void> {
    if (r.state === 'closed') return;
    r.state = 'closed';
    this.rooms.delete(r.id);
    this.byCode.delete(r.code);
    if (r.resume && this.resumeRooms.get(r.resume.matchId) === r.id) this.resumeRooms.delete(r.resume.matchId);
    this.broadcast(r, { type: 'room.closed', roomId: r.id, reason });
    await this.persist(r);
  }

  private scheduleIdle(r: Room) {
    const check = () => {
      if (r.state === 'closed') return;
      if (r.state !== 'playing' && r.idleSince !== null && this.d.clock.now() - r.idleSince >= IDLE_CLOSE_MS) {
        void this.close(r, 'idle');
        return;
      }
      this.d.clock.setTimeout(check, 60_000);
    };
    this.d.clock.setTimeout(check, 60_000);
  }

  // ─── 聊天（P-CHAT-01、P-CHAT-02） ───

  async chat(roomId: string, user: UserPublic, text: string | undefined, phrase: string | undefined): Promise<void> {
    const r = this.mustGet(roomId);
    if (!r.members.has(user.id)) throw new LobbyError('not-in-room');
    if (!text && !phrase) throw new LobbyError('empty-chat');
    const allowedPhrases = this.d.registry.current(r.settings.gameId)?.module.quickPhrases ?? QUICK_PHRASES;
    if (phrase && !(allowedPhrases as readonly string[]).includes(phrase)) throw new LobbyError('bad-phrase');
    if (!this.chatLimit.allow(user.id)) throw new LobbyError('chat-rate');
    const clean = text ? text.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200) : null;
    if (text && !clean) throw new LobbyError('empty-chat');
    const msg = { id: uuid(), userId: user.id, name: user.name, text: clean, phrase: phrase ?? null, at: this.d.clock.now() };
    await this.d.db
      .insertInto('chat_messages')
      .values({ id: msg.id, room_id: r.id, match_id: r.matchId, user_id: user.id, text: msg.text, phrase: msg.phrase, created_at: msg.at })
      .execute();
    this.broadcast(r, { type: 'chat', roomId: r.id, message: msg });
  }

  // ─── 內部 ───

  /**
   * 房間是否已關閉。開局途中的 await 期間，別的呼叫（例如最後一位真人離房）可能把 `r.state` 改成 `closed`，
   * TypeScript 看不到這種並發改寫，直接比較 `r.state` 會被窄化；跨 await 的檢查統一走這裡
   */
  private isClosed(r: Room): boolean {
    return r.state === 'closed';
  }

  private mustGet(roomId: string): Room {
    const r = this.rooms.get(roomId);
    if (!r) throw new LobbyError('no-room');
    return r;
  }

  private mustWaiting(roomId: string): Room {
    const r = this.mustGet(roomId);
    if (r.state !== 'waiting') throw new LobbyError('room-not-waiting');
    return r;
  }

  private mustHost(r: Room, userId: string) {
    if (r.hostId !== userId) throw new LobbyError('not-host');
  }

  private async persist(r: Room) {
    const now = this.d.clock.now();
    const row = {
      id: r.id,
      invite_code: r.code,
      host_user_id: r.hostId,
      game_id: r.settings.gameId,
      ruleset_id: r.settings.rulesetId,
      options: JSON.stringify(r.settings),
      visibility: r.settings.visibility,
      ranked: r.settings.ranked ? 1 : 0,
      state: r.state,
      created_at: now,
      updated_at: now,
    };
    await this.d.db.transaction().execute(async (tx) => {
      const exists = await tx.selectFrom('rooms').select('id').where('id', '=', r.id).executeTakeFirst();
      if (exists) {
        const { created_at: _c, id: _i, ...rest } = row;
        await tx.updateTable('rooms').set(rest).where('id', '=', r.id).execute();
      } else {
        await tx.insertInto('rooms').values(row).execute();
      }
      await tx.deleteFrom('room_seats').where('room_id', '=', r.id).execute();
      const seats = r.seats.map((s, seat) => ({
        room_id: r.id,
        seat,
        user_id: s.userId,
        bot_level: s.bot,
        ready: s.ready ? 1 : 0,
        meta: s.meta !== undefined ? JSON.stringify(s.meta) : null,
      }));
      if (seats.length) await tx.insertInto('room_seats').values(seats).execute();
    });
  }

  /** 重啟後：把進行中對局的房間重建回記憶體；其餘等待中的房間關閉（D-PLAT-10） */
  async recover(users: (id: string) => Promise<UserPublic | null>): Promise<void> {
    const rows = await this.d.db.selectFrom('rooms').selectAll().where('state', '!=', 'closed').execute();
    for (const row of rows) {
      const actor = this.d.matches.all().find((m) => m.roomId === row.id && m.status === 'playing');
      const ext = actor ? undefined : (await this.d.external.playing()).find((m) => m.roomId === row.id);
      const match = actor ? { id: actor.id, humans: actor.humanSeats.map((s) => s.userId!) } : ext ? { id: ext.id, humans: ext.seats.map((x) => x.userId) } : null;
      if (!match) {
        await this.d.db.updateTable('rooms').set({ state: 'closed', updated_at: this.d.clock.now() }).where('id', '=', row.id).execute();
        continue;
      }
      const settings = JSON.parse(row.options) as RoomSettings;
      const r = new Room(row.host_user_id, settings, false);
      r.id = row.id;
      r.code = row.invite_code;
      r.state = 'playing';
      r.matchId = match.id;
      const seats = await this.d.db.selectFrom('room_seats').selectAll().where('room_id', '=', row.id).orderBy('seat').execute();
      r.seats = seats.map((s) => ({
        userId: s.user_id,
        bot: s.bot_level as BotLevel | null,
        ready: !!s.ready,
        seatedAt: s.seat,
        ...(s.meta != null ? { meta: JSON.parse(s.meta) as SeatMeta } : {}),
      }));
      for (const userId of match.humans) {
        const u = await users(userId);
        if (u) r.members.set(u.id, { user: u, subs: new Set() });
      }
      this.rooms.set(r.id, r);
      this.byCode.set(r.code, r.id);
      this.scheduleIdle(r);
    }
  }

  /** 快速配對成桌後建立房間並直接開始 */
  async createQuick(users: Array<{ user: UserPublic; sub: Subscriber | null }>, settings: RoomSettings): Promise<string> {
    const r = await this.create(users[0]!.user, settings, { quick: true });
    users.forEach((u, i) => {
      r.members.set(u.user.id, { user: u.user, subs: new Set(u.sub ? [u.sub] : []) });
      r.seats[i] = { userId: u.user.id, bot: null, ready: true, seatedAt: this.d.clock.now() + i };
    });
    this.broadcast(r);
    await this.start(r.id, r.hostId, { force: true });
    return r.id;
  }
}

interface QueueEntry {
  user: UserPublic;
  sub: Subscriber;
  gameId: string;
  rulesetId: string;
  ranked: boolean;
  since: number;
  score: number;
}

/**
 * 快速配對（P-ROOM-08）：依（遊戲、規則組、積分或休閒）分佇列。
 * 休閒：湊滿上限立刻成桌；有人等超過 T 秒，就用電腦補到人數下限（PS-Q2：T = 45 秒）。
 * 積分：從等最久的人開始，在積分區間內湊到下限就成桌；每等 30 秒區間放寬一級。
 */
export class QuickMatch {
  private entries = new Map<string, QueueEntry>();
  static CASUAL_WAIT_MS = 45_000;
  static BAND_BASE = 150;
  static BAND_STEP = 100;
  static BAND_EVERY_MS = 30_000;
  private ticking = false;

  constructor(
    private lobby: Lobby,
    private d: LobbyDeps,
  ) {}

  async join(user: UserPublic, sub: Subscriber, gameId: string, rulesetId: string, ranked: boolean, score: number): Promise<void> {
    const ruleset = this.d.registry.ruleset(gameId, rulesetId);
    if (!ruleset) throw new LobbyError('unknown-ruleset');
    // 快速配對會用電腦補位，外接遊戲沒有電腦（EXT-03a）
    if (this.d.registry.current(gameId)?.external) throw new LobbyError('external-no-quick');
    if (ruleset.quickMatchEligible === false) throw new LobbyError('quick-match-disabled');
    if (ranked && !ruleset.rankedEligible) throw new LobbyError('ranked-ruleset');
    if (this.d.matches.activeMatchOf(user.id) || this.d.external.activeOf(user.id)) throw new LobbyError('already-in-match');
    if (ranked && !(await this.d.identity.isVerifiedMember(user.id))) throw new LobbyError('ranked-requires-member');
    if (ranked) await this.lobby.ensureRankedApproved(gameId, rulesetId);
    this.entries.set(user.id, { user, sub, gameId, rulesetId, ranked, since: this.d.clock.now(), score });
    sub.send({ type: 'queue.state', queued: true, gameId, rulesetId, ranked, since: this.d.clock.now() });
    this.ensureTick();
    await this.tick();
  }

  leave(userId: string): void {
    const e = this.entries.get(userId);
    if (!e) return;
    this.entries.delete(userId);
    e.sub.send({ type: 'queue.state', queued: false });
  }

  size(): number {
    return this.entries.size;
  }

  private ensureTick() {
    if (this.ticking) return;
    this.ticking = true;
    const loop = () => {
      if (!this.entries.size) {
        this.ticking = false;
        return;
      }
      void this.tick().finally(() => this.d.clock.setTimeout(loop, 1_000));
    };
    this.d.clock.setTimeout(loop, 1_000);
  }

  async tick(): Promise<void> {
    const now = this.d.clock.now();
    const groups = new Map<string, QueueEntry[]>();
    for (const e of this.entries.values()) {
      const k = `${e.gameId}|${e.rulesetId}|${e.ranked}`;
      groups.set(k, [...(groups.get(k) ?? []), e]);
    }
    for (const list of groups.values()) {
      list.sort((a, b) => a.since - b.since);
      const ruleset = this.d.registry.ruleset(list[0]!.gameId, list[0]!.rulesetId)!;
      const { min, max } = ruleset.seats;
      if (!list[0]!.ranked) {
        if (list.length >= max) await this.form(list.slice(0, max), max, null);
        else if (now - list[0]!.since >= QuickMatch.CASUAL_WAIT_MS) {
          const botFill = ruleset.botLevels ? resolveBotLevel('normal', ruleset.botLevels) : 'normal';
          await this.form(list.slice(0, max), Math.max(min, list.length), botFill);
        }
        continue;
      }
      const head = list[0]!;
      const band = QuickMatch.BAND_BASE + QuickMatch.BAND_STEP * Math.floor((now - head.since) / QuickMatch.BAND_EVERY_MS);
      const near = list.filter((e) => Math.abs(e.score - head.score) <= band).slice(0, max);
      if (near.length >= min) await this.form(near, near.length, null);
    }
  }

  private async form(entries: QueueEntry[], seats: number, botFill: BotLevel | null) {
    for (const e of entries) this.entries.delete(e.user.id);
    const first = entries[0]!;
    const ruleset = this.d.registry.ruleset(first.gameId, first.rulesetId);
    const timing = first.ranked && ruleset?.defaultTiming === 'untimed' ? 'standard' : (ruleset?.defaultTiming ?? 'standard');
    try {
      await this.lobby.createQuick(
        entries.map((e) => ({ user: e.user, sub: e.sub })),
        {
          gameId: first.gameId,
          rulesetId: first.rulesetId,
          seats,
          visibility: 'private',
          ranked: first.ranked,
          timing,
          windowMode: 'standard',
          botFill,
          spectators: true,
          gameOptions: {},
        },
      );
      for (const e of entries) e.sub.send({ type: 'queue.state', queued: false });
    } catch (err) {
      this.d.log.warn('quick match failed', { error: String(err) });
      for (const e of entries) e.sub.send({ type: 'queue.state', queued: false });
    }
  }
}
