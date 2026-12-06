import { createHash } from 'node:crypto';
import {
  canonical,
  resolveBotLevel,
  resumeLevelOf,
  seatViewer,
  SPECTATOR,
  unpackBotDecision,
  type BotDecision,
  type BotLevel,
  type SeatAttributes,
  type SeatMeta,
  type Outcome,
  type Pending,
  type SeatId,
  type SeatInit,
  type Viewer,
} from '@platform/game-sdk';
import type { AchievementNotice, MatchSeatPublic, PendingPublic, PresenceSeat, RatingChange, ServerMsg } from '@platform/protocol';
import { BOT_BUDGET_MS, type BotRunner } from '../bots';
import type { Db, MatchRow } from '../db/schema';
import { ladderRef, startLadder, type LadderRef } from '../rating';
import { catalogOf, type Unlock } from '../achievements';
import { buildReport } from '../report';
import { settleReport } from '../settlement';
import type { AnyModule, GameRegistry, RegisteredGame } from '../registry';
import { flush, uuid, type Clock, type Logger, type SeedCipher, type TimerHandle } from '../util';
import { DEFAULT_PACING, TIME_BANK_MS, TIMING, isTimed, minWindowMs, type PacingSpec, type TimingPreset } from './timing';

export interface MatchSeat {
  seat: SeatId;
  userId: string | null;
  bot: BotLevel | null;
  name: string;
  /**
   * 開局時的玩家資料快照（REC-06）：真人座位在開局當下、遊戲宣告過的欄位；電腦座位一律是空物件，省略視為空物件。
   * 存進 match_seats.attributes，setup、重播與重建都用這份，不會再讀使用者目前的設定。
   */
  attributes?: SeatAttributes;
  /** 開局時的座位自訂資料快照（SDK 6.1）；未設定時省略 */
  meta?: SeatMeta;
}

export interface MatchSettings {
  timing: TimingPreset;
  windowMode: 'standard' | 'turbo';
  ranked: boolean;
  spectators: boolean;
}

export interface Subscriber {
  id: string;
  userId: string | null;
  send(msg: ServerMsg): void;
}

export type CommandSource = 'player' | 'bot' | 'timeout' | 'autopilot' | 'auto';

export interface MatchDeps {
  /** 暫存的對局保存多久（毫秒，MATCH-35）；沒有設定就是 30 天 */
  suspendTtlMs?: number;
  db: Db;
  registry: GameRegistry;
  bots: BotRunner;
  clock: Clock;
  log: Logger;
  cipher: SeedCipher;
  pacing?: Partial<PacingSpec>;
  /** 每次決定電腦反應時間用的亂數；預設 Math.random（反應時間不影響規則，不需要可重播） */
  random?: () => number;
}

export interface MatchHooks {
  /** commit 之後呼叫：通知房間更新狀態 */
  onEnded?(match: MatchActor, status: 'finished' | 'aborted'): void;
  /** 暫存完成（資料庫已提交）之後呼叫：管理者放掉這場對局，房間結束（MATCH-34） */
  onSuspended?(match: MatchActor): void;
}

/** 暫存提案（MATCH-32）：所有沒離開房間的真人都同意才暫存；60 秒內沒有全數同意就取消 */
export const SUSPEND_PROPOSAL_MS = 60_000;
interface Proposal {
  proposedBy: string;
  agreed: Set<string>;
  required: string[];
  expiresAt: number;
  timer: TimerHandle;
}

/** 續玩時要還原的狀態（MATCH-37）：各座位剩餘的時間銀行，與暫存時已離開房間的座位 */
export interface RestoreState {
  banks: number[];
  left: number[];
}

export interface MatchInit {
  id: string;
  roomId: string;
  gameId: string;
  rulesetId: string;
  gameOptions: unknown;
  seats: MatchSeat[];
  settings: Omit<MatchSettings, 'timing'> & { timing?: TimingPreset };
  seed: Uint8Array;
}

interface SeatClock {
  start: number;
  baseMs: number;
  charged: number;
  handle: TimerHandle | null;
  /** 這個計時器屬於哪個 pending：turn 類別跨多次出牌延續（D-PLAT-05） */
  key: string;
  /** 回應窗口期間暫停回合計時；窗口不是行動者的時間 */
  pausedAt: number | null;
}

interface WindowSub {
  cmd: unknown;
  source: CommandSource;
  commandId: string | null;
  sub: Subscriber | null;
}

interface OpenWindow {
  id: string;
  seats: SeatId[];
  openedAt: number;
  minCloseAt: number;
  /** 不計時的對局沒有截止時間（MATCH-17c） */
  deadline: number | null;
  subs: Map<SeatId, WindowSub>;
  closeHandle: TimerHandle | null;
  deadlineHandle: TimerHandle | null;
}

interface Presence {
  connected: boolean;
  autopilot: boolean;
  left: boolean;
  grace: TimerHandle | null;
}

type Result = { kind: 'ack'; version: number } | { kind: 'queued' } | { kind: 'reject'; code: string; messageKey: string; resync: boolean };

const ERR = (code: string, resync = false): Result => ({ kind: 'reject', code, messageKey: `platform.err.${code}`, resync });

/**
 * 對局 actor（SPEC §5.1）：持有 state，所有輸入排進同一個佇列依序處理。
 * 隱藏資訊的出口只有 module.view 與 module.redact（P-RT-02）。
 */
export class MatchActor {
  readonly id: string;
  readonly roomId: string;
  readonly gameId: string;
  readonly rulesetId: string;
  readonly rulesVersion: string;
  readonly settings: MatchSettings;
  readonly seats: MatchSeat[];
  readonly gameOptions: unknown;
  status: 'playing' | 'finished' | 'aborted' | 'paused' | 'suspended' = 'playing';
  version = 0;
  startedAt: number;
  /** 積分局開局時決定的天梯（REPORT-02a）；休閒局為 null。結算只看這個，不查詢結算當下的賽季 */
  ladder: LadderRef | null = null;

  private game: RegisteredGame | null;
  private m!: AnyModule;
  private s: unknown;
  private seed: Uint8Array;
  private deps: MatchDeps;
  private pacing: PacingSpec;
  private hooks: MatchHooks;
  private chain: Promise<unknown> = Promise.resolve();
  private subs = new Map<string, { sub: Subscriber; viewer: Viewer }>();
  private readonly timeBankMs: number;
  private readonly graceMs: number;
  private banks: number[];
  private clocks = new Map<SeatId, SeatClock>();
  private window: OpenWindow | null = null;
  private botJobs = new Map<SeatId, string>();
  private rechecks = new Map<SeatId, { gen: string; handle: TimerHandle }>();
  private recheckCounts = new Map<SeatId, { gen: string; count: number }>();
  private presence: Presence[];
  private autopass = new Set<SeatId>();
  private dedupe = new Map<string, Result>();
  private recent: Array<{ version: number; events: unknown[] }> = [];
  private botHistory: unknown[] = [];
  private abandon: TimerHandle | null = null;
  private proposal: Proposal | null = null;
  private closed = false;

  private constructor(deps: MatchDeps, hooks: MatchHooks, init: Omit<MatchInit, 'seed'> & { rulesVersion: string; startedAt: number }, seed: Uint8Array) {
    this.deps = deps;
    this.hooks = hooks;
    this.pacing = { ...DEFAULT_PACING, ...deps.pacing };
    this.id = init.id;
    this.roomId = init.roomId;
    this.gameId = init.gameId;
    this.rulesetId = init.rulesetId;
    this.rulesVersion = init.rulesVersion;
    // 正規化玩家資料快照：電腦座位固定為空物件，省略視為沒有設定
    this.seats = init.seats.map((x) => ({
      ...x,
      attributes: x.bot ? {} : { ...(x.attributes ?? {}) },
      ...(x.meta !== undefined ? { meta: structuredClone(x.meta) } : {}),
    }));
    this.gameOptions = init.gameOptions;
    this.seed = seed;
    this.startedAt = init.startedAt;
    this.game = deps.registry.get(init.gameId, init.rulesVersion);
    if (this.game) this.m = this.game.module;
    const ruleset = this.game?.module.rulesets.find((r) => r.id === init.rulesetId);
    this.timeBankMs = ruleset?.timeBankMs ?? TIME_BANK_MS;
    this.graceMs = ruleset?.graceMs ?? this.pacing.graceMs;
    this.settings = { ...init.settings, timing: init.settings.timing ?? ruleset?.defaultTiming ?? 'standard' };
    this.banks = init.seats.map(() => this.timeBankMs);
    // 開局時所有真人都視為已連線；實際連線狀態由 hub 回報
    this.presence = init.seats.map(() => ({ connected: true, autopilot: false, left: false, grace: null }));
  }

  // ─── 建立與恢復 ───

  static async create(deps: MatchDeps, hooks: MatchHooks, init: MatchInit): Promise<MatchActor> {
    const g = deps.registry.current(init.gameId);
    if (!g) throw new Error(`unknown game ${init.gameId}`);
    const now = deps.clock.now();
    const a = new MatchActor(deps, hooks, { ...init, rulesVersion: g.module.rulesVersion, startedAt: now }, init.seed);
    a.s = g.module.setup(init.rulesetId, init.gameOptions, a.seats.length, init.seed, a.seatInit());
    await deps.db.transaction().execute(async (tx) => {
      // 積分局開局時決定天梯與賽季（REPORT-02a）
      if (init.settings.ranked) a.ladder = await startLadder(tx, a.gameId, g.module.rulesets, init.rulesetId, now);
      await tx
        .insertInto('matches')
        .values({
          id: a.id,
          room_id: a.roomId,
          game_id: a.gameId,
          rules_version: a.rulesVersion,
          ruleset_id: a.rulesetId,
          options: JSON.stringify({ settings: a.settings, gameOptions: a.gameOptions }),
          seed: deps.cipher.encrypt(init.seed),
          status: 'playing',
          ranked: a.settings.ranked ? 1 : 0,
          ladder_id: a.ladder?.id ?? null,
          version: 0,
          outcome: null,
          started_at: now,
          ended_at: null,
        })
        .execute();
      await tx
        .insertInto('match_seats')
        .values(a.seats.map((x) => ({ match_id: a.id, seat: x.seat, user_id: x.userId, bot_level: x.bot, name: x.name, result: null, team: null, stats: null, attributes: JSON.stringify(x.attributes ?? {}), meta: x.meta !== undefined ? JSON.stringify(x.meta) : null })))
        .execute();
      await tx.insertInto('match_snapshots').values({ match_id: a.id, version: 0, state: JSON.stringify(a.s) }).execute();
    });
    return a;
  }

  /** 伺服器重啟後恢復：最新快照＋之後的指令（P-MATCH-05）；沒有對應版本的引擎就暫停（P-MATCH-06） */
  static async load(deps: MatchDeps, hooks: MatchHooks, row: MatchRow, restore?: RestoreState): Promise<MatchActor> {
    const opts = JSON.parse(row.options) as { settings: MatchSettings; gameOptions: unknown };
    const seatRows = await deps.db.selectFrom('match_seats').selectAll().where('match_id', '=', row.id).orderBy('seat').execute();
    const seats: MatchSeat[] = seatRows.map((r) => ({
      seat: r.seat,
      userId: r.user_id,
      bot: r.bot_level as BotLevel | null,
      name: r.name,
      attributes: JSON.parse(r.attributes) as SeatAttributes,
      ...(r.meta != null ? { meta: JSON.parse(r.meta) as SeatMeta } : {}),
    }));
    const a = new MatchActor(
      deps,
      hooks,
      {
        id: row.id,
        roomId: row.room_id,
        gameId: row.game_id,
        rulesetId: row.ruleset_id,
        gameOptions: opts.gameOptions,
        seats,
        settings: opts.settings,
        rulesVersion: row.rules_version,
        startedAt: Number(row.started_at),
      },
      deps.cipher.decrypt(row.seed),
    );
    // 天梯在開局時決定（REPORT-02a）；這個欄位出現之前開局的積分局沒有，改用目前的賽季並補寫，之後就固定了
    if (row.ladder_id) a.ladder = await ladderRef(deps.db, row.ladder_id);
    else if (row.ranked && a.game) {
      a.ladder = await startLadder(deps.db, row.game_id, a.game.module.rulesets, row.ruleset_id, deps.clock.now());
      await deps.db.updateTable('matches').set({ ladder_id: a.ladder.id }).where('id', '=', row.id).execute();
    }
    if (!a.game) {
      a.status = 'paused';
      await deps.db.updateTable('matches').set({ status: 'paused' }).where('id', '=', row.id).execute();
      deps.log.warn('match paused: missing rules version', { matchId: row.id, rulesVersion: row.rules_version });
      return a;
    }
    const snap = await deps.db
      .selectFrom('match_snapshots')
      .selectAll()
      .where('match_id', '=', row.id)
      .where('version', '<=', row.version)
      .orderBy('version', 'desc')
      .limit(1)
      .executeTakeFirstOrThrow();
    let s = JSON.parse(snap.state);
    const cmds = await deps.db
      .selectFrom('match_commands')
      .selectAll()
      .where('match_id', '=', row.id)
      .where('version', '>', snap.version)
      .orderBy('version')
      .execute();
    for (const c of cmds) {
      const r = a.m.apply(s, c.seat, JSON.parse(c.payload));
      if (!r.ok) throw new Error(`recovery: command v${c.version} rejected (${r.code})`);
      s = r.state;
      a.botHistory.push(...r.events);
      if (c.command_id) a.dedupe.set(c.command_id, { kind: 'ack', version: c.version });
    }
    a.s = s;
    a.version = snap.version + cmds.length;
    if (a.version !== row.version) throw new Error(`recovery: version ${a.version} != ${row.version}`);
    if (restore) {
      // 續玩（MATCH-37）：時間銀行延續暫存時的剩餘；暫存時已離開的座位仍由電腦代打，其餘座位保持連線
      restore.banks.forEach((b, seat) => {
        if (seat < a.banks.length) a.banks[seat] = b;
      });
      for (const seat of restore.left) {
        const p = a.presence[seat];
        if (p) Object.assign(p, { left: true, autopilot: true });
      }
    }
    return a;
  }

  /** 開始處理：啟動計時、排程電腦 */
  start(): Promise<void> {
    return this.run(async () => {
      if (this.status !== 'playing') return;
      this.reconcile();
    });
  }

  // ─── 公開介面 ───

  /** 傳給 `GameModule.setup` 的座位快照（與 match_seats.attributes / meta 一致） */
  seatInit(): SeatInit[] {
    return this.seats.map((x) => ({
      attributes: { ...(x.attributes ?? {}) },
      ...(x.meta !== undefined ? { meta: structuredClone(x.meta) } : {}),
    }));
  }

  get humanSeats(): MatchSeat[] {
    return this.seats.filter((x) => x.userId !== null);
  }

  seatOf(userId: string): SeatId | null {
    return this.seats.find((x) => x.userId === userId)?.seat ?? null;
  }

  /** 只給測試與賽後使用 */
  stateForTest(): unknown {
    return this.s;
  }

  subscribe(sub: Subscriber, opts: { resumeFrom?: number } = {}): Promise<void> {
    return this.run(async () => {
      const seat = sub.userId ? this.seatOf(sub.userId) : null;
      if (seat === null && !this.settings.spectators && this.status === 'playing') {
        sub.send({ type: 'error', code: 'spectators-disabled', messageKey: 'platform.err.spectators-disabled' });
        return;
      }
      const viewer: Viewer = seat !== null ? seatViewer(seat) : SPECTATOR;
      this.subs.set(sub.id, { sub, viewer });
      if (!this.game) {
        sub.send({ type: 'error', code: 'match-paused', messageKey: 'platform.err.match-paused' });
        return;
      }
      const from = opts.resumeFrom;
      if (from !== undefined && from < this.version) {
        const missed = this.recent.filter((r) => r.version > from);
        // 只有記憶體裡還留著全部漏掉的版本時才補送事件，否則直接送完整的 view（P-MATCH-23）
        if (missed.length === this.version - from) this.sendEvents(sub, viewer, missed, from + 1, this.version);
      }
      sub.send(this.viewMsg(viewer));
    });
  }

  unsubscribe(subId: string): void {
    this.subs.delete(subId);
  }

  /** 玩家送來的指令（P-MATCH-01～03） */
  submit(sub: Subscriber, msg: { commandId: string; expectedVersion: number; payload: unknown }): Promise<void> {
    return this.run(async () => {
      const res = await this.handleSubmit(sub, msg);
      this.reply(sub, msg.commandId, res);
    });
  }

  setConnected(userId: string, connected: boolean): Promise<void> {
    return this.run(async () => {
      const seat = this.seatOf(userId);
      if (seat === null || this.status !== 'playing') return;
      const p = this.presence[seat]!;
      if (p.connected === connected) return;
      p.connected = connected;
      p.grace?.cancel();
      p.grace = null;
      if (!connected) this.cancelProposalIf(userId, 'absent');
      if (connected) {
        // 重連後從下一個決策開始恢復控制（P-MATCH-22）：已排程的代打決策照常送出
        if (!p.left) p.autopilot = false;
      } else if (!p.left) {
        p.grace = this.deps.clock.setTimeout(() => void this.run(async () => this.graceExpired(seat)), this.graceMs);
      }
      this.broadcastPresence();
      this.checkAbandon();
    });
  }

  /** 玩家在對局中離開房間：由電腦代打到結束（P-ROOM-09） */
  leave(userId: string): Promise<void> {
    return this.run(async () => {
      const seat = this.seatOf(userId);
      if (seat === null || this.status !== 'playing') return;
      const p = this.presence[seat]!;
      p.left = true;
      p.autopilot = true;
      p.grace?.cancel();
      this.cancelProposalIf(userId, 'absent');
      this.broadcastPresence();
      this.checkAbandon();
      this.scheduleIfPending(seat);
    });
  }

  setAutopass(userId: string, on: boolean): Promise<void> {
    return this.run(async () => {
      const seat = this.seatOf(userId);
      if (seat === null) return;
      if (on) this.autopass.add(seat);
      else this.autopass.delete(seat);
      for (const x of this.subs.values()) if (x.sub.userId === userId) x.sub.send(this.viewMsg(x.viewer));
    });
  }

  /** 優雅關機：停止計時，寫入快照（SPEC §13） */
  shutdown(): Promise<void> {
    return this.run(async () => {
      this.closed = true;
      this.stopTimers();
      if (this.status === 'playing' && this.game) {
        await this.deps.db
          .insertInto('match_snapshots')
          .values({ match_id: this.id, version: this.version, state: JSON.stringify(this.s) })
          .onConflict((oc) => oc.columns(['match_id', 'version']).doNothing())
          .execute();
      }
    });
  }

  /** 等目前佇列裡的工作都處理完（測試用） */
  async idle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      await this.chain;
      await flush(2);
    }
  }

  // ─── 內部：佇列 ───

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch((e) => this.deps.log.error('match task failed', { matchId: this.id, error: String(e?.stack ?? e) }));
    return next;
  }

  // ─── 內部：指令 ───

  private async handleSubmit(sub: Subscriber, msg: { commandId: string; expectedVersion: number; payload: unknown }): Promise<Result> {
    if (this.status !== 'playing' || !this.game) return ERR('match-not-active');
    const prev = this.dedupe.get(msg.commandId);
    if (prev) return prev;
    const seat = sub.userId ? this.seatOf(sub.userId) : null;
    if (seat === null) return ERR('not-seated');
    if (this.presence[seat]!.left) return ERR('left-match');
    if (msg.expectedVersion !== this.version) return ERR('stale-version', true);
    const res = await this.input(seat, msg.payload, 'player', msg.commandId, sub);
    if (res.kind !== 'reject') this.dedupe.set(msg.commandId, res);
    // 真人自己動手了，就不再替他自動略過
    return res;
  }

  /** 所有來源的指令共用入口：先通過 schema 格式驗證（MATCH-40），回應窗口時先緩衝，其餘直接 commit */
  private async input(seat: SeatId, cmd: unknown, source: CommandSource, commandId: string | null, sub: Subscriber | null): Promise<Result> {
    const pend = this.m.pending(this.s).find((p: Pending) => p.seat === seat);
    if (!pend) return ERR('not-pending');
    const parsed = this.m.commandSchema.safeParse(cmd);
    if (!parsed.success) return { kind: 'reject', code: 'bad-command', messageKey: `${this.gameId}.err.bad-command`, resync: false };
    const w = this.window;
    if (w && pend.window === 'response' && !pend.optional && w.seats.includes(seat)) {
      if (w.subs.has(seat)) return ERR('already-submitted');
      if (this.m.legal) {
        const key = canonical(parsed.data);
        const legal = this.m.legal(this.m.view(this.s, seatViewer(seat)), seat) as unknown[];
        if (!legal.some((c) => canonical(c) === key)) return { kind: 'reject', code: 'illegal', messageKey: `${this.gameId}.err.illegal`, resync: false };
      } else {
        const check = this.m.apply(this.s, seat, parsed.data);
        if (!check.ok) return { kind: 'reject', code: check.code, messageKey: check.messageKey, resync: false };
      }
      w.subs.set(seat, { cmd: parsed.data, source, commandId, sub });
      if (sub) for (const x of this.subs.values()) if (x.sub.userId === sub.userId) x.sub.send(this.viewMsg(x.viewer));
      this.maybeCloseWindow();
      return { kind: 'queued' };
    }
    return this.commit([{ seat, cmd: parsed.data, source, commandId, sub }]);
  }

  private reply(sub: Subscriber | null, commandId: string | null, res: Result): void {
    if (!sub || !commandId) return;
    if (res.kind === 'ack') sub.send({ type: 'ack', commandId, version: res.version });
    else if (res.kind === 'queued') sub.send({ type: 'queued', commandId });
    else {
      sub.send({ type: 'reject', commandId, code: res.code, messageKey: res.messageKey, resync: res.resync });
      if (res.resync) {
        const x = this.subs.get(sub.id);
        if (x) sub.send(this.viewMsg(x.viewer));
      }
    }
  }

  /**
   * 套用一批指令，在同一個 transaction 內寫入指令、版本與快照（必要時含結算），
   * commit 之後才更新記憶體並推播（P-MATCH-04、P-NFR-02）。
   */
  private async commit(
    batch: Array<{ seat: SeatId; cmd: unknown; source: CommandSource; commandId: string | null; sub: Subscriber | null }>,
    fromWindow = false,
  ): Promise<Result> {
    const now = this.deps.clock.now();
    let s = this.s;
    let v = this.version;
    const fromVersion = v + 1;
    const perVersion: Array<{ version: number; events: unknown[] }> = [];
    const rows: Array<{ match_id: string; version: number; seat: number; source: CommandSource; command_id: string | null; payload: string; created_at: number }> = [];
    for (const item of batch) {
      let cmd = item.cmd;
      let r = this.m.apply(s, item.seat, cmd);
      if (!r.ok) {
        if (!fromWindow && batch.length === 1) return { kind: 'reject', code: r.code, messageKey: r.messageKey, resync: false };
        // 緩衝時已驗證過合法性，理論上不會發生；保險起見改用逾時預設動作
        this.deps.log.error('buffered command rejected', { matchId: this.id, seat: item.seat, code: r.code });
        const p = this.m.pending(s).find((x: Pending) => x.seat === item.seat)!;
        cmd = this.m.onTimeout(s, p);
        r = this.m.apply(s, item.seat, cmd);
        if (!r.ok) throw new Error(`timeout command rejected: ${r.code}`);
      }
      s = r.state;
      v++;
      perVersion.push({ version: v, events: r.events });
      rows.push({ match_id: this.id, version: v, seat: item.seat, source: item.source, command_id: item.commandId, payload: JSON.stringify(cmd), created_at: now });
    }
    const outcome: Outcome | null = this.m.outcome(s);
    const every = this.pacing.snapshotEvery;
    const snapshot = outcome || Math.floor(v / every) > Math.floor(this.version / every);
    let ratings: RatingChange[] | null = null;
    let unlocks: Unlock[] = [];
    await this.deps.db.transaction().execute(async (tx) => {
      await tx.insertInto('match_commands').values(rows).execute();
      if (snapshot) await tx.insertInto('match_snapshots').values({ match_id: this.id, version: v, state: JSON.stringify(s) }).execute();
      await tx
        .updateTable('matches')
        .set(outcome ? { version: v, status: 'finished', outcome: JSON.stringify(outcome), ended_at: now } : { version: v })
        .where('id', '=', this.id)
        .execute();
      // 對局結束：報告、戰績與積分在同一個交易內結算（REPORT-06）；任何一項失敗整個交易回滾
      if (outcome) {
        const settled = await settleReport(tx, this.reportFor(outcome, now), this.settleContext(now));
        // 休閒局沒有積分變化（null）；積分局即使全和局也是空陣列
        ratings = this.ladder ? settled.ratings : null;
        unlocks = settled.unlocks;
      }
    });

    // ─── commit 之後 ───
    for (const item of batch) this.charge(item.seat, now);
    this.s = s;
    this.version = v;
    this.recent.push(...perVersion);
    if (this.recent.length > 200) this.recent.splice(0, this.recent.length - 200);
    for (const pv of perVersion) this.botHistory.push(...pv.events);
    for (const [i, item] of batch.entries()) {
      if (item.commandId) {
        this.dedupe.set(item.commandId, { kind: 'ack', version: rows[i]!.version });
        if (fromWindow || batch.length > 1) this.reply(item.sub, item.commandId, { kind: 'ack', version: rows[i]!.version });
      }
    }
    if (outcome) {
      this.broadcast(perVersion, fromVersion, v);
      this.finish(outcome, ratings, unlocks);
      return { kind: 'ack', version: v };
    }
    // 先開窗口、自動略過與重設計時，再推播：玩家收到的 pending 一定是真的需要他決定的
    this.reconcile(new Set(batch.map((b) => b.seat)));
    this.broadcast(perVersion, fromVersion, v);
    return { kind: 'ack', version: v };
  }

  // ─── 內部：計時、窗口、電腦 ───

  private get hasHumans(): boolean {
    return this.seats.some((x) => x.userId !== null);
  }

  private controlledByBot(seat: SeatId): boolean {
    const x = this.seats[seat]!;
    return x.bot !== null || this.presence[seat]!.autopilot;
  }

  /**
   * state 改變後：同步計時器、回應窗口與電腦排程。
   * submitters＝剛送出指令的座位：他們的下一個決策重新計時（回合類別除外，D-PLAT-05）。
   */
  private reconcile(submitters: Set<SeatId> = new Set()): void {
    if (this.closed || this.status !== 'playing') return;
    const now = this.deps.clock.now();
    const pend: Pending[] = this.m.pending(this.s);
    // 僅針對必答座位判斷是否開回應窗口；optional: true 旁聽座位不納入窗口等待、截止時間與逾時（MATCH-39a）
    const mandatory = pend.filter((p) => !p.optional);
    const isWindow = mandatory.length > 0 && mandatory.every((p) => p.window === 'response');
    const wid = isWindow ? (mandatory[0]!.windowId ?? `v${this.version}`) : '';
    const curGen = `${this.version}:${wid}`;
    for (const [seat, rec] of this.rechecks) {
      if (rec.gen !== curGen || !pend.some((x) => x.seat === seat)) {
        rec.handle.cancel();
        this.rechecks.delete(seat);
      }
    }
    for (const [seat, cnt] of this.recheckCounts) {
      if (cnt.gen !== curGen) this.recheckCounts.delete(seat);
    }
    for (const [seat, c] of this.clocks) {
      const p = pend.find((x) => !x.optional && x.seat === seat && this.clockKey(x) === c.key);
      const isTurn = c.key.startsWith('turn:');
      if (isWindow && isTurn) {
        if (c.pausedAt === null) {
          c.handle?.cancel();
          c.handle = null;
          c.pausedAt = now;
        }
        continue;
      }
      const keep = p && !isWindow && (isTurn || !submitters.has(seat));
      if (!keep) {
        c.handle?.cancel();
        this.clocks.delete(seat);
      } else if (c.pausedAt !== null) {
        c.start += now - c.pausedAt;
        c.pausedAt = null;
        this.armClock(seat, c);
      }
    }
    if (isWindow) {
      if (!this.window || this.window.id !== wid) {
        this.openWindow(wid, mandatory);
      } else {
        for (const p of mandatory) {
          if (!this.window.subs.has(p.seat) && this.controlledByBot(p.seat)) this.scheduleBot(p.seat, p);
        }
      }
      for (const p of pend) {
        if (p.optional && this.controlledByBot(p.seat)) this.scheduleBot(p.seat, p);
      }
      return;
    }
    this.window = null;
    for (const p of pend) {
      // 選答型待決行動（MATCH-39a）：不建立計時鐘、不扣時間銀行也不觸發逾時
      if (!p.optional && !this.clocks.has(p.seat)) this.startClock(p);
      if (this.controlledByBot(p.seat)) this.scheduleBot(p.seat, p);
    }
  }

  private clockKey(p: Pending): string {
    return `${p.timeoutClass === 'turn' ? 'turn' : p.kind}:${p.seat}`;
  }

  private startClock(p: Pending): void {
    // 不計時（MATCH-17a）：不建立時鐘，也就不會有逾時指令
    if (!isTimed(this.settings.timing)) return;
    const baseMs = TIMING[this.settings.timing].base[p.timeoutClass];
    const c: SeatClock = { start: this.deps.clock.now(), baseMs, charged: 0, handle: null, key: this.clockKey(p), pausedAt: null };
    this.clocks.set(p.seat, c);
    this.armClock(p.seat, c);
  }

  private armClock(seat: SeatId, c: SeatClock): void {
    c.handle?.cancel();
    // 截止點 ＝ 時鐘開始 ＋ 基本時間 ＋ 這個回合開始時的銀行（MATCH-10b）：目前的銀行已經扣掉 charged，要加回來
    const left = c.start + c.baseMs + (this.banks[seat]! + c.charged) - this.deps.clock.now();
    c.handle = this.deps.clock.setTimeout(() => void this.run(async () => this.clockExpired(seat, c)), Math.max(0, left));
  }

  /**
   * 超過基本時間的部分從時間銀行扣（MATCH-11a）。
   * 時鐘暫停中（回應窗口開啟期間）只計到暫停的那一刻：窗口期間經過的時間不扣銀行（MATCH-10b）。
   */
  private charge(seat: SeatId, now: number): void {
    const c = this.clocks.get(seat);
    if (!c) return;
    const at = c.pausedAt ?? now;
    const over = Math.max(0, at - c.start - c.baseMs) - c.charged;
    if (over > 0) {
      this.banks[seat] = Math.max(0, this.banks[seat]! - over);
      c.charged += over;
    }
  }

  private async clockExpired(seat: SeatId, c: SeatClock): Promise<void> {
    if (this.status !== 'playing' || this.clocks.get(seat) !== c || c.pausedAt !== null) return;
    const p = this.m.pending(this.s).find((x: Pending) => x.seat === seat && !x.optional);
    if (!p) return;
    this.banks[seat] = 0;
    // 時間到：伺服器以系統身分送出逾時指令（P-MATCH-10）
    await this.input(seat, this.m.onTimeout(this.s, p), 'timeout', null, null);
  }

  private openWindow(id: string, pend: Pending[]): void {
    const now = this.deps.clock.now();
    const timing = this.settings.timing;
    const responseMs = isTimed(timing) ? TIMING[timing].base.response : null;
    const minMs = this.hasHumans ? minWindowMs(timing) : 0;
    const w: OpenWindow = {
      id,
      seats: pend.map((p) => p.seat),
      openedAt: now,
      minCloseAt: now + minMs,
      deadline: responseMs === null ? null : now + responseMs,
      subs: new Map(),
      closeHandle: null,
      deadlineHandle: null,
    };
    this.window = w;
    // 不計時：窗口等到所有座位提交（MATCH-17c），不設截止計時器
    if (responseMs !== null) w.deadlineHandle = this.deps.clock.setTimeout(() => void this.run(async () => this.windowDeadline(w)), responseMs);
    let anyResponse = false;
    for (const p of pend) {
      const legal = this.m.legal ? (this.m.legal(this.m.view(this.s, seatViewer(p.seat)), p.seat) as unknown[]) : null;
      const auto = this.m.onTimeout(this.s, p);
      if (legal === null || legal.length > 1) anyResponse = true;
      if (legal !== null && legal.length <= 1) {
        // 沒有合法回應：伺服器自動略過（P-MATCH-12）
        w.subs.set(p.seat, { cmd: auto, source: 'auto', commandId: null, sub: null });
      } else if (this.seats[p.seat]!.userId && this.autopass.has(p.seat) && !this.controlledByBot(p.seat)) {
        // 玩家設定「自動略過所有回應」，處理方式與手動略過相同（P-MATCH-15）
        w.subs.set(p.seat, { cmd: auto, source: 'auto', commandId: null, sub: null });
      } else if (this.controlledByBot(p.seat)) {
        this.scheduleBot(p.seat, p);
      }
    }
    // 極速模式：沒有任何人有合法回應就直接跳過（P-MATCH-16，休閒限定）
    if (!anyResponse && this.settings.windowMode === 'turbo' && !this.settings.ranked) w.minCloseAt = now;
    this.maybeCloseWindow();
  }

  /** 全員都提交、而且過了最短時間，才提前關閉（P-MATCH-13） */
  private maybeCloseWindow(): void {
    const w = this.window;
    if (!w || w.subs.size < w.seats.length) return;
    const wait = w.minCloseAt - this.deps.clock.now();
    if (wait > 0) {
      if (!w.closeHandle) w.closeHandle = this.deps.clock.setTimeout(() => void this.run(async () => this.closeWindow(w)), wait);
      return;
    }
    // 在佇列裡結算，避免與目前的工作交錯
    void this.run(async () => this.closeWindow(w));
  }

  private async windowDeadline(w: OpenWindow): Promise<void> {
    if (this.window !== w) return;
    for (const seat of w.seats) {
      if (w.subs.has(seat)) continue;
      const p = this.m.pending(this.s).find((x: Pending) => x.seat === seat)!;
      w.subs.set(seat, { cmd: this.m.onTimeout(this.s, p), source: 'timeout', commandId: null, sub: null });
    }
    await this.closeWindow(w);
  }

  private async closeWindow(w: OpenWindow): Promise<void> {
    if (this.window !== w || w.subs.size < w.seats.length) return;
    w.closeHandle?.cancel();
    w.deadlineHandle?.cancel();
    this.window = null;
    const batch = [...w.seats].sort((a, b) => a - b).map((seat) => ({ seat, ...w.subs.get(seat)! }));
    await this.commit(batch, true);
  }

  private scheduleIfPending(seat: SeatId): void {
    const p = this.m.pending(this.s).find((x: Pending) => x.seat === seat);
    if (!p) return;
    if (this.window && !p.optional && this.window.subs.has(seat)) return;
    this.scheduleBot(seat, p);
  }

  private botRngSeed(seat: SeatId, attempt = 0): number[] {
    const suffix = attempt > 0 ? `${this.version}:${seat}:${this.window?.id ?? ''}:${attempt}` : `${this.version}:${seat}:${this.window?.id ?? ''}`;
    const h = createHash('sha256').update(this.seed).update(suffix).digest();
    return [...h.subarray(0, 16)];
  }

  private random(): number {
    return (this.deps.random ?? Math.random)();
  }

  private redactedEventsFor(seat: SeatId): unknown[] {
    const viewer = seatViewer(seat);
    const out: unknown[] = [];
    for (const e of this.botHistory) {
      const r = this.m.redact(e, viewer);
      if (r !== null) out.push(r);
    }
    return out;
  }

  private scheduleBot(seat: SeatId, p: Pending): void {
    const gen = `${this.version}:${this.window?.id ?? ''}`;
    if (this.botJobs.get(seat) === gen || this.rechecks.get(seat)?.gen === gen) return;
    this.botJobs.set(seat, gen);
    const prevCount = this.recheckCounts.get(seat);
    const attempt = prevCount?.gen === gen ? prevCount.count : 0;
    const requestedLevel: BotLevel = this.seats[seat]!.bot ?? 'normal';
    const ruleset = this.m.rulesets.find((r) => r.id === this.rulesetId);
    const level = resolveBotLevel(requestedLevel, ruleset?.botLevels);
    const view = this.m.view(this.s, seatViewer(seat));
    const hasLegal = typeof this.m.legal === 'function';
    const legal = hasLegal ? (this.m.legal!(view, seat) as unknown[]) : [];
    const inWindow = p.window === 'response';
    const [lo, hi] = inWindow ? this.pacing.botWindow : this.pacing.botDecision;
    let delay = Math.round(this.hasHumans ? lo + this.random() * (hi - lo) : this.pacing.allBotStep);
    if (inWindow && this.window?.deadline != null) delay = Math.min(delay, Math.max(0, this.window.deadline - this.deps.clock.now() - 300));
    const started = this.deps.clock.now();
    const budgetMs = BOT_BUDGET_MS[level];
    const source: CommandSource = this.seats[seat]!.bot ? 'bot' : 'autopilot';
    const events = this.redactedEventsFor(seat);
    const FALLBACK = Symbol('bot-fallback');
    const SHORTCUT = Symbol('bot-shortcut');

    const decided = (async (): Promise<BotDecision<unknown> | typeof FALLBACK | typeof SHORTCUT> => {
      if (hasLegal && !p.optional && legal.length === 1) return SHORTCUT;
      try {
        // 電腦只拿得到該座位的 view 與遮蔽後歷史事件（BOT-02、MATCH-21、MATCH-41）
        const work = this.deps.bots.decide({
          gameId: this.gameId,
          rulesVersion: this.rulesVersion,
          rulesetId: this.rulesetId,
          level,
          view,
          seat,
          legal,
          budgetMs,
          rngSeed: this.botRngSeed(seat, attempt),
          events,
          recheckAttempt: attempt,
        });
        const timeout = new Promise<'timeout'>((r) => this.deps.clock.setTimeout(() => r('timeout'), budgetMs + 2_000));
        const res = await Promise.race([work, timeout]);
        if (res === 'timeout') {
          this.deps.log.warn('bot over budget', { matchId: this.id, seat, level });
          return FALLBACK;
        }
        return res as BotDecision<unknown>;
      } catch (e) {
        // 拋錯或超時就改用逾時預設動作，並記錄（BOT-03）
        this.deps.log.warn('bot failed', { matchId: this.id, seat, level, error: String(e) });
        return FALLBACK;
      }
    })();

    void decided.then((raw) => {
      const wait = Math.max(0, delay - (this.deps.clock.now() - started));
      const go = () =>
        void this.run(async () => {
          if (this.botJobs.get(seat) !== gen || this.status !== 'playing') return;
          const nowGen = `${this.version}:${this.window?.id ?? ''}`;
          if (nowGen !== gen) return;
          this.botJobs.delete(seat);
          // 真人重連後，已排程的代打決策照常送出；但真人已經自己動手的話就不送
          if (this.window?.subs.has(seat)) return;
          const latestPending = this.m.pending(this.s).find((x: Pending) => x.seat === seat);
          if (!latestPending) return;

          const submitOrFallback = async (c: unknown) => {
            const r = await this.input(seat, c, source, null, null);
            if (r.kind === 'reject' && !latestPending.optional) {
              this.deps.log.warn('bot command rejected', { matchId: this.id, seat, level, code: r.code });
              await this.input(seat, this.m.onTimeout(this.s, latestPending), source, null, null);
            }
          };

          if (raw === FALLBACK) {
            if (!latestPending.optional) await this.input(seat, this.m.onTimeout(this.s, latestPending), source, null, null);
            return;
          }
          if (raw === SHORTCUT) {
            await submitOrFallback(legal[0]);
            return;
          }
          const { cmd, recheckAfterMs } = unpackBotDecision(raw, this.m.commandSchema);
          if (cmd !== null) {
            await submitOrFallback(cmd);
            return;
          }
          // 電腦回傳 null／{ cmd: null }：有正數延遲重查時間則排程重查；選答無重查則略過；必答無重查退回逾時（SDK-12a、BOT-03a）
          if (typeof recheckAfterMs === 'number' && Number.isFinite(recheckAfterMs) && recheckAfterMs > 0) {
            const recheckWait = Math.round(this.hasHumans ? Math.min(recheckAfterMs, 60_000) : Math.min(recheckAfterMs, this.pacing.allBotStep));
            const handle = this.deps.clock.setTimeout(
              () =>
                void this.run(async () => {
                  const rec = this.rechecks.get(seat);
                  if (!rec || rec.gen !== gen || rec.handle !== handle) return;
                  this.rechecks.delete(seat);
                  if (this.closed || this.status !== 'playing') return;
                  if (`${this.version}:${this.window?.id ?? ''}` !== gen) return;
                  const currentPending = this.m.pending(this.s).find((x: Pending) => x.seat === seat);
                  if (currentPending && this.controlledByBot(seat) && !this.window?.subs.has(seat)) {
                    this.recheckCounts.set(seat, { gen, count: attempt + 1 });
                    this.scheduleBot(seat, currentPending);
                  }
                }),
              recheckWait,
            );
            this.rechecks.set(seat, { gen, handle });
            return;
          }
          if (!latestPending.optional) await this.input(seat, this.m.onTimeout(this.s, latestPending), source, null, null);
        });
      if (wait > 0) this.deps.clock.setTimeout(go, wait);
      else go();
    });
  }

  private graceExpired(seat: SeatId): void {
    const p = this.presence[seat]!;
    p.grace = null;
    if (p.connected || this.status !== 'playing') return;
    // 寬限期過後由電腦代打（P-MATCH-20）
    p.autopilot = true;
    this.broadcastPresence();
    this.scheduleIfPending(seat);
  }

  private checkAbandon(): void {
    const humans = this.humanSeats;
    const allGone = humans.length > 0 && humans.every((x) => !this.presence[x.seat]!.connected || this.presence[x.seat]!.left);
    if (allGone && !this.abandon && this.status === 'playing') {
      this.abandon = this.deps.clock.setTimeout(() => void this.run(async () => this.abandonExpired()), this.pacing.abandonMs);
    } else if (!allGone && this.abandon) {
      this.abandon.cancel();
      this.abandon = null;
    }
  }

  // ─── 暫存（MATCH-30～34a） ───

  /** 暫存提案與表決（MATCH-32、MATCH-32a）；被拒絕時只回一則錯誤給送出的連線，對局不受影響 */
  suspendAction(sub: Subscriber, action: 'propose' | 'agree' | 'decline' | 'cancel'): Promise<void> {
    return this.run(async () => {
      const fail = (code: string) => sub.send({ type: 'error', code, messageKey: `platform.err.${code}` });
      if (this.status !== 'playing') return;
      const userId = sub.userId;
      const seat = userId ? this.seatOf(userId) : null;
      if (!userId || seat === null || this.presence[seat]!.left) return fail('not-seated');
      if (action === 'propose') {
        // 前提：遊戲宣告暫存續玩（MATCH-30）、不是積分局（MATCH-31）
        if (resumeLevelOf(this.m) !== 'suspend') return fail('suspend-unsupported');
        if (this.settings.ranked) return fail('suspend-ranked');
        if (this.proposal) return fail('suspend-pending');
        const required = this.requiredHumans();
        // 同意不能由離線的人給：寬限期中也算離線（MATCH-32）
        if (required.some((x) => !this.presence[this.seatOf(x)!]!.connected)) return fail('suspend-offline');
        const timer = this.deps.clock.setTimeout(() => void this.run(async () => this.cancelProposal('expired')), SUSPEND_PROPOSAL_MS);
        this.proposal = { proposedBy: userId, agreed: new Set([userId]), required, expiresAt: this.deps.clock.now() + SUSPEND_PROPOSAL_MS, timer };
        this.broadcastProposal();
        return this.maybeSuspend();
      }
      const p = this.proposal;
      if (!p) return;
      if (action === 'cancel') {
        if (p.proposedBy === userId) this.cancelProposal('withdrawn');
        return;
      }
      if (!p.required.includes(userId)) return fail('not-seated');
      if (action === 'decline') return this.cancelProposal('declined');
      p.agreed.add(userId);
      this.broadcastProposal();
      return this.maybeSuspend();
    });
  }

  /** 需要同意的真人：沒有離開房間的真人 */
  private requiredHumans(): string[] {
    return this.humanSeats.filter((x) => !this.presence[x.seat]!.left).map((x) => x.userId!);
  }

  private async maybeSuspend(): Promise<void> {
    const p = this.proposal;
    if (p && p.required.every((x) => p.agreed.has(x))) await this.suspend('agreed');
  }

  private broadcastProposal(reason?: 'declined' | 'withdrawn' | 'expired' | 'absent'): void {
    const p = this.proposal;
    const proposal = p ? { proposedBy: p.proposedBy, agreed: [...p.agreed], required: p.required, expiresAt: p.expiresAt } : null;
    for (const x of this.subs.values()) x.sub.send({ type: 'match.suspend.state', matchId: this.id, proposal, ...(reason ? { reason } : {}) });
  }

  private cancelProposal(reason: 'declined' | 'withdrawn' | 'expired' | 'absent'): void {
    if (!this.proposal) return;
    this.proposal.timer.cancel();
    this.proposal = null;
    this.broadcastProposal(reason);
  }

  /** 必要的真人斷線或離開時取消提案（MATCH-32a） */
  private cancelProposalIf(userId: string, reason: 'absent'): void {
    if (this.proposal?.required.includes(userId)) this.cancelProposal(reason);
  }

  /**
   * 所有真人離線或離開超過時限（MATCH-24、MATCH-33）：支援暫存的休閒局、而且至少有一位真人沒離開房間時暫存；
   * 其餘作廢。沒有人會回來續玩的對局暫存 30 天沒有意義。
   */
  private async abandonExpired(): Promise<void> {
    if (this.status !== 'playing') return;
    const someoneMayReturn = this.requiredHumans().length > 0;
    if (resumeLevelOf(this.m) === 'suspend' && !this.settings.ranked && someoneMayReturn) await this.suspend('abandoned');
    else await this.abort('abandoned');
  }

  /**
   * 暫存（MATCH-34）：在同一個交易內保存目前版本的快照、把狀態改為 suspended 並記下暫存紀錄；
   * 之後停止計時與電腦，不產生報告，由管理者放掉這場對局。保存失敗時對局維持進行中。
   */
  private async suspend(reason: 'agreed' | 'abandoned'): Promise<void> {
    if (this.status !== 'playing') return;
    const now = this.deps.clock.now();
    const left = this.presence.flatMap((p, seat) => (p.left ? [seat] : []));
    await this.deps.db.transaction().execute(async (tx) => {
      await tx
        .insertInto('match_snapshots')
        .values({ match_id: this.id, version: this.version, state: JSON.stringify(this.s) })
        .onConflict((oc) => oc.columns(['match_id', 'version']).doNothing())
        .execute();
      await tx.updateTable('matches').set({ status: 'suspended', suspended_at: now }).where('id', '=', this.id).where('status', '=', 'playing').execute();
      await tx
        .insertInto('match_suspensions')
        .values({ id: uuid(), match_id: this.id, suspended_at: now, reason, resumed_at: null, left_seats: JSON.stringify(left), banks: JSON.stringify(this.banks) })
        .execute();
    });
    this.status = 'suspended';
    this.stopTimers();
    this.deps.log.info('match suspended', { matchId: this.id, reason });
    for (const x of this.subs.values()) x.sub.send({ type: 'match.suspended', matchId: this.id });
    this.hooks.onSuspended?.(this);
  }

  /**
   * 所有真人都離線太久：休閒局結束、積分局作廢，都不計分（P-MATCH-24）。
   * 兩者都在同一個交易內保存作廢報告（REPORT-08）：每個座位無結果，不計入戰績與積分。
   */
  async abort(reason: string): Promise<void> {
    if (this.status !== 'playing') return;
    this.status = 'aborted';
    this.stopTimers();
    const now = this.deps.clock.now();
    await this.deps.db.transaction().execute(async (tx) => {
      await tx.updateTable('matches').set({ status: 'aborted', ended_at: now }).where('id', '=', this.id).execute();
      await settleReport(tx, this.reportFor(null, now), this.settleContext(now));
    });
    this.deps.log.info('match aborted', { matchId: this.id, reason });
    for (const x of this.subs.values()) x.sub.send({ type: 'match.end', matchId: this.id, status: 'aborted', outcome: null, ratings: null, achievements: [] });
    this.hooks.onEnded?.(this, 'aborted');
  }

  /** 依對局結果（null＝作廢）組結算報告（REPORT-01、REPORT-04a） */
  private reportFor(outcome: Outcome | null, endedAt: number) {
    return buildReport({
      matchId: this.id,
      gameId: this.gameId,
      rulesVersion: this.rulesVersion,
      rulesetId: this.rulesetId,
      gameOptions: this.gameOptions,
      startedAt: this.startedAt,
      endedAt,
      ladder: this.ladder ? { family: this.ladder.family, seasonId: this.ladder.seasonId } : null,
      seats: this.seats,
      outcome,
      statKeys: this.m.statKeys,
      log: this.deps.log,
    });
  }

  private settleContext(now: number) {
    return { now, statKeys: (gameId: string, rulesVersion: string) => this.deps.registry.get(gameId, rulesVersion)?.module.statKeys, catalog: catalogOf(this.deps.registry) };
  }

  private finish(outcome: Outcome, ratings: RatingChange[] | null, unlocks: Unlock[]): void {
    this.status = 'finished';
    this.stopTimers();
    // 成就通知依每個連線的使用者個別組（ACH-10）：只含他自己的解鎖，內容取自解鎖紀錄
    const catalog = new Map(catalogOf(this.deps.registry).map((e) => [e.id, e]));
    const noticesOf = (userId: string | null): AchievementNotice[] =>
      userId === null
        ? []
        : unlocks
            .filter((u) => u.userId === userId)
            .flatMap((u) => {
              const e = catalog.get(u.achievementId);
              return e ? [{ achievementId: e.id, scope: e.scope, gameId: e.gameId, nameKey: e.nameKey, tier: u.tier, tiers: e.tiers.length }] : [];
            });
    for (const x of this.subs.values()) x.sub.send({ type: 'match.end', matchId: this.id, status: 'finished', outcome, ratings, achievements: noticesOf(x.sub.userId) });
    this.hooks.onEnded?.(this, 'finished');
  }

  private stopTimers(): void {
    for (const c of this.clocks.values()) c.handle?.cancel();
    this.clocks.clear();
    if (this.window) {
      this.window.closeHandle?.cancel();
      this.window.deadlineHandle?.cancel();
      this.window = null;
    }
    for (const p of this.presence) p.grace?.cancel();
    this.abandon?.cancel();
    this.proposal?.timer.cancel();
    this.proposal = null;
    for (const rec of this.rechecks.values()) rec.handle.cancel();
    this.rechecks.clear();
    this.recheckCounts.clear();
    this.botJobs.clear();
  }

  // ─── 內部：推播 ───

  private presenceList(): PresenceSeat[] {
    return this.seats.map((x) => ({
      seat: x.seat,
      connected: x.userId ? this.presence[x.seat]!.connected : true,
      autopilot: x.userId ? this.presence[x.seat]!.autopilot : false,
      left: this.presence[x.seat]!.left,
    }));
  }

  private broadcastPresence(): void {
    const seats = this.presenceList();
    for (const x of this.subs.values()) x.sub.send({ type: 'presence', matchId: this.id, seats });
  }

  private seatsPublic(): MatchSeatPublic[] {
    return this.seats.map((x) => ({
      seat: x.seat,
      name: x.name,
      userId: x.userId,
      bot: x.bot,
      ...(x.meta !== undefined ? { meta: x.meta } : {}),
    }));
  }

  private deadlines(): { deadlines: Record<number, number>; banks: Record<number, number> } {
    const deadlines: Record<number, number> = {};
    const banks: Record<number, number> = {};
    // 不計時：沒有截止時間也沒有時間銀行（MATCH-17b）
    if (!isTimed(this.settings.timing)) return { deadlines, banks };
    this.seats.forEach((x) => (banks[x.seat] = this.banks[x.seat]!));
    if (this.window) {
      // 窗口內所有座位的截止時間一樣，不會因為有人略過而改變（P-MATCH-13）
      if (this.window.deadline !== null) for (const seat of this.window.seats) deadlines[seat] = this.window.deadline;
    } else {
      for (const [seat, c] of this.clocks) if (c.pausedAt === null) deadlines[seat] = c.start + c.baseMs;
    }
    return { deadlines, banks };
  }

  private viewMsg(viewer: Viewer): ServerMsg {
    const seat = viewer.kind === 'seat' ? viewer.seat : null;
    const w = this.window;
    const mineQueued = seat !== null && w?.subs.get(seat);
    const pending: PendingPublic[] =
      this.status === 'playing' && seat !== null
        ? this.m.pending(this.s).filter((p: Pending) => p.seat === seat && !(w && !p.optional && w.subs.has(seat)))
        : [];
    const { deadlines, banks } = this.deadlines();
    return {
      type: 'view',
      matchId: this.id,
      roomId: this.roomId,
      gameId: this.gameId,
      rulesVersion: this.rulesVersion,
      rulesetId: this.rulesetId,
      version: this.version,
      viewer: seat !== null ? { kind: 'seat', seat } : { kind: 'spectator' },
      view: this.m.view(this.s, viewer),
      pending,
      deadlines: this.status === 'playing' ? deadlines : {},
      banks,
      timeBankMs: this.timeBankMs,
      // 只回給本人，而且只有自己真的送出的才顯示（自動略過不算）
      queued: mineQueued && mineQueued.source === 'player' ? mineQueued.cmd : null,
      autopass: seat !== null && this.autopass.has(seat),
      presence: this.presenceList(),
      seats: this.seatsPublic(),
      status: this.status,
    };
  }

  private sendEvents(sub: Subscriber, viewer: Viewer, perVersion: Array<{ version: number; events: unknown[] }>, from: number, to: number): void {
    const events: unknown[] = [];
    for (const pv of perVersion) for (const e of pv.events) {
      const r = this.m.redact(e, viewer);
      if (r !== null) events.push(r);
    }
    sub.send({ type: 'events', matchId: this.id, fromVersion: from, toVersion: to, events });
  }

  private broadcast(perVersion: Array<{ version: number; events: unknown[] }>, from: number, to: number): void {
    for (const x of this.subs.values()) {
      this.sendEvents(x.sub, x.viewer, perVersion, from, to);
      x.sub.send(this.viewMsg(x.viewer));
    }
  }
}
