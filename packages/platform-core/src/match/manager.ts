import type { Outcome } from '@platform/game-sdk';
import type { RatingChange } from '@platform/protocol';
import type { Tx } from '../db/schema';
import { rateMatch } from '../rating';
import { randomSeed, uuid } from '../util';
import { MatchActor, type MatchDeps, type MatchInit, type MatchSeat, type MatchSettings, type Subscriber } from './actor';

/** 持有所有進行中的對局 actor；伺服器重啟時從資料庫恢復 */
export class MatchManager {
  private actors = new Map<string, MatchActor>();
  private byUser = new Map<string, string>();
  onEnded: (m: MatchActor, status: 'finished' | 'aborted') => void = () => {};

  constructor(private deps: MatchDeps) {}

  private hooks() {
    return {
      onFinishTx: async (tx: Tx, m: MatchActor, outcome: Outcome): Promise<RatingChange[] | null> => {
        if (!m.settings.ranked) return null;
        const ruleset = this.deps.registry.get(m.gameId, m.rulesVersion)?.module.rulesets.find((r) => r.id === m.rulesetId);
        if (!ruleset) return null;
        return rateMatch(tx, { matchId: m.id, gameId: m.gameId, family: ruleset.family, outcome, seats: m.seats, now: this.deps.clock.now() });
      },
      onEnded: (m: MatchActor, status: 'finished' | 'aborted') => {
        for (const s of m.humanSeats) if (this.byUser.get(s.userId!) === m.id) this.byUser.delete(s.userId!);
        // 結束後保留一段時間，讓晚到的訂閱者還拿得到最終畫面
        this.deps.clock.setTimeout(() => {
          if (this.actors.get(m.id) === m && m.status !== 'playing') this.actors.delete(m.id);
        }, 10 * 60_000);
        this.onEnded(m, status);
      },
    };
  }

  async create(init: { roomId: string; gameId: string; rulesetId: string; gameOptions: unknown; seats: MatchSeat[]; settings: MatchSettings }): Promise<MatchActor> {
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
