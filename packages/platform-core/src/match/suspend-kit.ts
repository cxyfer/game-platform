// 暫存與續玩測試共用的小工具（只給測試使用）：`toySuspend` 宣告暫存續玩，`toyTiming` 沒有宣告（不支援）。
import { ensureSeason } from '../rating';
import { Recorder, world, type World } from '../testkit';
import type { MatchSeat, MatchSettings } from './actor';
import type { PacingSpec } from './timing';
import { toyBots, toySuspend, toySuspendBots, toyTiming, TOY_ID, TOY_RULESET, TOY_SUSPEND_ID, TOY_SUSPEND_RULESET } from './toy-game';

const SETTINGS: MatchSettings = { timing: 'relaxed', windowMode: 'standard', ranked: false, spectators: true };

export async function suspendWorld(pacing: Partial<PacingSpec> = {}): Promise<World> {
  const w = await world(pacing);
  w.registry.register(toyTiming, toyBots);
  w.registry.register(toySuspend, toySuspendBots);
  await ensureSeason(w.db, TOY_ID, [TOY_ID], w.clock.now());
  await ensureSeason(w.db, TOY_SUSPEND_ID, [TOY_SUSPEND_ID], w.clock.now());
  return w;
}

export const humanSeats = (n: number): MatchSeat[] => Array.from({ length: n }, (_, i) => ({ seat: i, userId: `u${i}`, bot: null, name: `P${i}` }));

export async function startToy(w: World, opts: { n?: number; plain?: boolean; limit?: number; settings?: Partial<MatchSettings>; seats?: MatchSeat[] } = {}) {
  const seats = opts.seats ?? humanSeats(opts.n ?? 2);
  const m = await w.matches.create({
    roomId: 'room-1',
    gameId: opts.plain ? TOY_ID : TOY_SUSPEND_ID,
    rulesetId: opts.plain ? TOY_RULESET : TOY_SUSPEND_RULESET,
    gameOptions: { limit: opts.limit ?? 1000 },
    seats,
    settings: { ...SETTINGS, ...opts.settings },
  });
  const r = seats.filter((s) => s.userId).map((s) => new Recorder(s.userId));
  for (const rec of r) await m.subscribe(rec);
  return { m, r };
}

