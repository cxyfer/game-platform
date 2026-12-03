import { catalogOf } from '../achievements';
import { buildReport } from '../report';
import { lockSettlement } from '../sequence';
import { settleReport } from '../settlement';
import { randomSeed, uuid } from '../util';
import { MatchActor, type MatchDeps, type MatchInit, type MatchSeat, type MatchSettings, type Subscriber } from './actor';
import type { TimingPreset } from './timing';

/** 暫存的對局預設保存 30 天（MATCH-35）；`MatchDeps.suspendTtlMs` 可以覆寫 */
export const DEFAULT_SUSPEND_TTL_MS = 30 * 24 * 3600_000;

/** 續玩被拒絕：對局不是暫存中，或對局開局時的規則版本已不可用（MATCH-36a、MATCH-37） */
export class ResumeError extends Error {
  constructor(readonly code: 'not-suspended' | 'rules-unavailable') {
    super(code);
  }
}

/** 持有所有進行中的對局 actor；伺服器重啟時從資料庫恢復 */
export class MatchManager {
  private actors = new Map<string, MatchActor>();
  private byUser = new Map<string, string>();
  onEnded: (m: MatchActor, status: 'finished' | 'aborted') => void = () => {};
  /** 對局暫存完成（MATCH-34）：房間要結束 */
  onSuspended: (m: MatchActor) => void = () => {};

  constructor(private deps: MatchDeps) {}

  private hooks() {
    return {
      onEnded: (m: MatchActor, status: 'finished' | 'aborted') => {
        for (const s of m.humanSeats) if (this.byUser.get(s.userId!) === m.id) this.byUser.delete(s.userId!);
        // 結束後保留一段時間，讓晚到的訂閱者還拿得到最終畫面
        this.deps.clock.setTimeout(() => {
          if (this.actors.get(m.id) === m && m.status !== 'playing') this.actors.delete(m.id);
        }, 10 * 60_000);
        this.onEnded(m, status);
      },
      onSuspended: (m: MatchActor) => {
        // 暫存的對局不算進行中（MATCH-34）：放掉座位與 actor，之後只在資料庫裡
        for (const s of m.humanSeats) if (this.byUser.get(s.userId!) === m.id) this.byUser.delete(s.userId!);
        this.actors.delete(m.id);
        this.onSuspended(m);
      },
    };
  }

  async create(init: { roomId: string; gameId: string; rulesetId: string; gameOptions: unknown; seats: MatchSeat[]; settings: Omit<MatchSettings, 'timing'> & { timing?: TimingPreset } }): Promise<MatchActor> {
    // 外接遊戲的規則不在平台上執行（EXT-02），平台不能替它開託管對局
    if (this.deps.registry.current(init.gameId)?.external) throw new Error(`external game cannot be hosted: ${init.gameId}`);
    const full: MatchInit = { id: uuid(), seed: randomSeed(), ...init };
    const m = await MatchActor.create(this.deps, this.hooks(), full);
    this.track(m);
    await m.start();
    return m;
  }

  private track(m: MatchActor) {
    this.actors.set(m.id, m);
    if (m.status === 'playing') for (const s of m.humanSeats) this.byUser.set(s.userId!, m.id);
  }

  /** 啟動時恢復所有進行中的對局 */
  async recover(): Promise<MatchActor[]> {
    const rows = await this.deps.db.selectFrom('matches').selectAll().where('status', 'in', ['playing', 'paused']).execute();
    const out: MatchActor[] = [];
    for (const row of rows) {
      try {
        const m = await MatchActor.load(this.deps, this.hooks(), row);
        this.track(m);
        // 重啟後真人都還沒連線：先標記離線，讓寬限期與代打照常運作
        for (const s of m.humanSeats) await m.setConnected(s.userId!, false);
        await m.start();
        out.push(m);
      } catch (e) {
        this.deps.log.error('match recovery failed', { matchId: row.id, error: String(e) });
      }
    }
    return out;
  }

  /**
   * 續玩（MATCH-37）：從暫存時的狀態載入 actor，不套用 `recover()` 的流程（`recover()` 先把所有真人設為離線，
   * 而續玩時玩家已經在房間裡連線）。規則版本要在載入之前檢查：`MatchActor.load` 找不到引擎時會自己把資料庫狀態
   * 寫成 paused，之後重啟會被當成進行中載入。狀態轉移在鎖住結算序號的交易內條件式進行，與到期作廢互斥（MATCH-35a）：
   * 只有一邊成功，另一邊看到狀態已變就放棄，載入好的 actor 沒有啟動也沒有登記，直接丟掉。
   * `roomId` 是續玩房：對局之後歸這間房管理（結束通知與重啟恢復都依它），沒有給就沿用原本的房間。
   */
  async resume(matchId: string, roomId?: string): Promise<MatchActor> {
    const row = await this.deps.db.selectFrom('matches').selectAll().where('id', '=', matchId).executeTakeFirst();
    if (!row || row.status !== 'suspended') throw new ResumeError('not-suspended');
    if (!this.deps.registry.get(row.game_id, row.rules_version)) throw new ResumeError('rules-unavailable');
    const sus = await this.deps.db
      .selectFrom('match_suspensions')
      .selectAll()
      .where('match_id', '=', matchId)
      .where('resumed_at', 'is', null)
      .orderBy('suspended_at', 'desc')
      .executeTakeFirstOrThrow();
    const actor = await MatchActor.load(this.deps, this.hooks(), roomId ? { ...row, room_id: roomId } : row, { banks: JSON.parse(sus.banks) as number[], left: JSON.parse(sus.left_seats) as number[] });
    const now = this.deps.clock.now();
    await this.deps.db.transaction().execute(async (tx) => {
      await lockSettlement(tx);
      const res = await tx.updateTable('matches').set({ status: 'playing', suspended_at: null, ...(roomId ? { room_id: roomId } : {}) }).where('id', '=', matchId).where('status', '=', 'suspended').executeTakeFirst();
      if (Number(res.numUpdatedRows) !== 1) throw new ResumeError('not-suspended');
      await tx.updateTable('match_suspensions').set({ resumed_at: now }).where('id', '=', sus.id).execute();
    });
    this.track(actor);
    await actor.start();
    return actor;
  }

  /** 暫存超過保存期限的對局全部作廢（MATCH-35）；回傳作廢的數量。由伺服器的定時器呼叫 */
  async reapSuspended(): Promise<number> {
    const ttl = this.deps.suspendTtlMs ?? DEFAULT_SUSPEND_TTL_MS;
    const due = await this.deps.db
      .selectFrom('matches')
      .select('id')
      .where('status', '=', 'suspended')
      .where('suspended_at', '<=', this.deps.clock.now() - ttl)
      .execute();
    let n = 0;
    for (const { id } of due) {
      try {
        if (await this.abortSuspended(id)) n++;
      } catch (e) {
        this.deps.log.error('suspended match abort failed', { matchId: id, error: String((e as Error)?.stack ?? e) });
      }
    }
    return n;
  }

  /** 在鎖住結算序號的交易內重新檢查狀態：續玩先成功就略過（MATCH-35a）；結算作廢報告（REPORT-08）並標記已中止 */
  private async abortSuspended(matchId: string): Promise<boolean> {
    const { db, registry, clock, log } = this.deps;
    return db.transaction().execute(async (tx) => {
      await lockSettlement(tx);
      const row = await tx.selectFrom('matches').selectAll().where('id', '=', matchId).executeTakeFirst();
      if (!row || row.status !== 'suspended') return false;
      const now = clock.now();
      const seats = await tx.selectFrom('match_seats').selectAll().where('match_id', '=', matchId).orderBy('seat').execute();
      const report = buildReport({
        matchId,
        gameId: row.game_id,
        rulesVersion: row.rules_version,
        rulesetId: row.ruleset_id,
        gameOptions: (JSON.parse(row.options) as { gameOptions: unknown }).gameOptions,
        startedAt: Number(row.started_at),
        endedAt: now,
        ladder: null,
        seats: seats.map((x) => ({ seat: x.seat, userId: x.user_id, bot: x.bot_level as 'easy' | 'normal' | 'hard' | null })),
        outcome: null,
        statKeys: undefined,
        log,
      });
      await settleReport(tx, report, { now, statKeys: (g, v) => registry.get(g, v)?.module.statKeys, catalog: catalogOf(registry) });
      await tx.updateTable('matches').set({ status: 'aborted', ended_at: now, suspended_at: null }).where('id', '=', matchId).execute();
      log.info('suspended match expired', { matchId });
      return true;
    });
  }

  get(id: string): MatchActor | null {
    return this.actors.get(id) ?? null;
  }

  /** 同一個使用者同時只能在一場進行中的對局佔有座位（P-ROOM-10） */
  activeMatchOf(userId: string): MatchActor | null {
    const id = this.byUser.get(userId);
    const m = id ? this.actors.get(id) : null;
    return m && m.status === 'playing' ? m : null;
  }

  async setConnected(userId: string, connected: boolean): Promise<void> {
    const m = this.activeMatchOf(userId);
    if (m) await m.setConnected(userId, connected);
  }

  unsubscribeAll(sub: Subscriber): void {
    for (const m of this.actors.values()) m.unsubscribe(sub.id);
  }

  all(): MatchActor[] {
    return [...this.actors.values()];
  }

  async shutdown(): Promise<void> {
    await Promise.all([...this.actors.values()].map((m) => m.shutdown()));
  }
}
