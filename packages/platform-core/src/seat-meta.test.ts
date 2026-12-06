import { stateHash, type GameModule, type SeatInit } from '@platform/game-sdk';
import { replay } from '@platform/game-sdk/testing';
import type { RoomSettings, UserPublic } from '@platform/protocol';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Hub, type Connection } from './hub';
import { LobbyError } from './lobby';
import { MatchActor } from './match/actor';
import { ensureSeason } from './rating';
import { replayOf } from './records';
import { guest, member, Recorder, world } from './testkit';

interface ColorState {
  n: number;
  received: SeatInit[] | null;
  colors: Array<string | null>;
  turn: number;
}
type ColorView = { n: number; turn: number; done: boolean; colors: Array<string | null> };

const baseColorSchema = z.strictObject({ color: z.enum(['red', 'blue', 'white', 'orange']) });
const expandedColorSchema = z.strictObject({ color: z.enum(['red', 'blue', 'white', 'orange', 'green', 'brown']) });

const toyColor: GameModule<ColorState, { t: 'pass' }, ColorView, never> = {
  id: 'toy-color',
  rulesVersion: '1',
  rulesets: [
    {
      id: 'toy-color/4p@1',
      family: 'toy-color/4p',
      nameKey: 'toy.4p',
      seats: { min: 2, max: 4 },
      options: z.object({}),
      rankedEligible: true,
    },
    {
      id: 'toy-color/6p@1',
      family: 'toy-color/6p',
      nameKey: 'toy.6p',
      seats: { min: 2, max: 6 },
      options: z.object({}),
      rankedEligible: false,
      seatMetaSchema: expandedColorSchema,
    },
    {
      id: 'toy-color/nobot@1',
      family: 'toy-color/nobot',
      nameKey: 'toy.nobot',
      seats: { min: 2, max: 4 },
      options: z.object({}),
      rankedEligible: false,
      botLevels: ['easy'],
    },
  ],
  resume: 'suspend',
  seatMetaSchema: baseColorSchema,
  validateSeatMeta(seats) {
    const seen = new Set<string>();
    for (const s of seats) {
      if (!s.occupied) continue;
      const c = typeof s.meta?.color === 'string' ? s.meta.color : null;
      if (!c) continue;
      if (seen.has(c)) return 'toy.err.color-taken';
      seen.add(c);
    }
    return null;
  },
  commandSchema: z.object({ t: z.literal('pass') }),
  setup: (_r, _o, n, _seed, seats) => ({
    n,
    received: seats ?? null,
    colors: Array.from({ length: n }, (_, i) => (typeof seats?.[i]?.meta?.color === 'string' ? seats[i]!.meta!.color : null)),
    turn: 0,
  }),
  pending: (s) => (s.turn >= s.n ? [] : [{ seat: s.turn % s.n, kind: 'pass', timeoutClass: 'turn' }]),
  apply: (s, seat, cmd) =>
    s.turn >= s.n || seat !== s.turn % s.n || cmd.t !== 'pass'
      ? { ok: false, code: 'illegal', messageKey: 'err.illegal' }
      : { ok: true, state: { ...s, turn: s.turn + 1 }, events: [] },
  view: (s) => ({ n: s.n, turn: s.turn, done: s.turn >= s.n, colors: s.colors }),
  redact: () => null,
  legal: (v, seat) => (v.done || v.turn % v.n !== seat ? [] : [{ t: 'pass' }]),
  onTimeout: () => ({ t: 'pass' }),
  outcome: (s) => (s.turn < s.n ? null : { seats: s.colors.map((_, seat) => ({ seat, result: 'draw' as const, team: `p${seat}` })), summaryKey: 'toy.done' }),
  hiddenFacts: () => [],
};

const toyLegacy: GameModule<ColorState, { t: 'pass' }, ColorView, never> = {
  ...toyColor,
  id: 'toy-legacy',
  rulesets: [{ id: 'toy-legacy@1', family: 'toy-legacy', nameKey: 'toy.legacy', seats: { min: 2, max: 4 }, options: z.object({}), rankedEligible: false }],
  seatMetaSchema: undefined,
  validateSeatMeta: undefined,
};

const settings = (over: Partial<RoomSettings> = {}): RoomSettings => ({
  gameId: 'toy-color',
  rulesetId: 'toy-color/4p@1',
  seats: 4,
  visibility: 'public',
  ranked: false,
  timing: 'standard',
  windowMode: 'standard',
  botFill: null,
  spectators: true,
  gameOptions: {},
  ...over,
});

async function makeWorld() {
  const w = await world();
  w.registry.register(toyColor, { gameId: 'toy-color', policies: { easy: { level: 'easy', decide: () => ({ t: 'pass' }) }, normal: { level: 'normal', decide: () => ({ t: 'pass' }) } } });
  w.registry.register(toyLegacy, { gameId: 'toy-legacy', policies: {} });
  return w;
}

function makeConn(user: UserPublic): { conn: Connection; msgs: unknown[] } {
  const msgs: unknown[] = [];
  const conn: Connection = {
    id: `c-${user.id}`,
    userId: user.id,
    user,
    send(m) {
      msgs.push(m);
    },
    close() {},
  };
  return { conn, msgs };
}

describe('seatMeta (SDK 6.1)', () => {
  it('enforces permissions: human edits own seat, host edits bot seat, rejects unauthorized or empty seats', async () => {
    const w = await makeWorld();
    const host = await guest(w);
    const p2 = await guest(w);
    const r = await w.lobby.create(host, settings());
    w.lobby.join(r.id, host, new Recorder(host.id));
    w.lobby.join(r.id, p2, new Recorder(p2.id));
    await w.lobby.setBot(r.id, host.id, 2, 'normal');

    // Human edits own seat
    await w.lobby.setSeatMeta(r.id, host.id, 0, { color: 'red' });
    await w.lobby.setSeatMeta(r.id, p2.id, 1, { color: 'blue' });
    // Host edits bot seat
    await w.lobby.setSeatMeta(r.id, host.id, 2, { color: 'white' });

    const st = w.lobby.stateOf(r);
    expect(st.seats[0]!.meta).toEqual({ color: 'red' });
    expect(st.seats[1]!.meta).toEqual({ color: 'blue' });
    expect(st.seats[2]!.meta).toEqual({ color: 'white' });
    expect('meta' in st.seats[3]!).toBe(false);

    // Non-host cannot edit bot seat
    await expect(w.lobby.setSeatMeta(r.id, p2.id, 2, { color: 'orange' })).rejects.toThrow(LobbyError);
    await expect(w.lobby.setSeatMeta(r.id, p2.id, 2, { color: 'orange' })).rejects.toMatchObject({ code: 'not-host' });

    // Host cannot edit another human's seat
    await expect(w.lobby.setSeatMeta(r.id, host.id, 1, { color: 'orange' })).rejects.toMatchObject({ code: 'not-seat-owner' });

    // Empty seat rejected
    await expect(w.lobby.setSeatMeta(r.id, host.id, 3, { color: 'orange' })).rejects.toMatchObject({ code: 'seat-empty' });

    // Clearing via null works
    await w.lobby.setSeatMeta(r.id, p2.id, 1, null);
    expect('meta' in w.lobby.stateOf(r).seats[1]!).toBe(false);
  });

  it('validates schema, supports ruleset override, and rejects unsupported games', async () => {
    const w = await makeWorld();
    const host = await guest(w);

    // Unsupported legacy game
    const rLegacy = await w.lobby.create(host, settings({ gameId: 'toy-legacy', rulesetId: 'toy-legacy@1', seats: 2 }));
    w.lobby.join(rLegacy.id, host, new Recorder(host.id));
    await expect(w.lobby.setSeatMeta(rLegacy.id, host.id, 0, { color: 'red' })).rejects.toMatchObject({ code: 'seat-meta-unsupported' });

    // Module schema rejects 'green' on 4p ruleset
    const r = await w.lobby.create(host, settings({ rulesetId: 'toy-color/4p@1', seats: 4 }));
    w.lobby.join(r.id, host, new Recorder(host.id));
    await expect(w.lobby.setSeatMeta(r.id, host.id, 0, { color: 'green' })).rejects.toMatchObject({ code: 'bad-seat-meta' });
    await expect(w.lobby.setSeatMeta(r.id, host.id, 0, { color: 'red', extra: 1 })).rejects.toMatchObject({ code: 'bad-seat-meta' });

    // Ruleset-level seatMetaSchema overrides module schema on 6p ruleset
    await w.lobby.updateSettings(r.id, host.id, { rulesetId: 'toy-color/6p@1', seats: 6 });
    await w.lobby.setSeatMeta(r.id, host.id, 0, { color: 'green' });
    expect(w.lobby.stateOf(r).seats[0]!.meta).toEqual({ color: 'green' });

    // Switching back to 4p clears incompatible 'green' meta automatically
    await w.lobby.updateSettings(r.id, host.id, { rulesetId: 'toy-color/4p@1', seats: 4 });
    expect('meta' in w.lobby.stateOf(r).seats[0]!).toBe(false);
  });

  it('rejects cross-seat collisions via Hub WS with custom messageKey', async () => {
    const w = await makeWorld();
    const hub = new Hub({ db: w.db, registry: w.registry, lobby: w.lobby, matches: w.matches, external: w.external, clock: w.clock, log: w.deps.log });
    const host = await guest(w);
    const p2 = await guest(w);
    const r = await w.lobby.create(host, settings({ seats: 2 }));
    const c1 = makeConn(host);
    const c2 = makeConn(p2);
    await hub.open(c1.conn);
    await hub.open(c2.conn);
    await hub.message(c1.conn, JSON.stringify({ type: 'room.join', roomId: r.id }));
    await hub.message(c2.conn, JSON.stringify({ type: 'room.join', roomId: r.id }));

    await hub.message(c1.conn, JSON.stringify({ type: 'room.seatMeta', roomId: r.id, seat: 0, meta: { color: 'red' } }));
    expect(w.lobby.stateOf(r).seats[0]!.meta).toEqual({ color: 'red' });

    c2.msgs.length = 0;
    await hub.message(c2.conn, JSON.stringify({ type: 'room.seatMeta', roomId: r.id, seat: 1, meta: { color: 'red' } }));
    expect(c2.msgs).toContainEqual({ type: 'error', code: 'invalid-seat-meta', messageKey: 'toy.err.color-taken' });
    expect('meta' in w.lobby.stateOf(r).seats[1]!).toBe(false);
  });

  it('clears meta on stand/kick/leave/removeBot/resize/ranked-bot-clear and preserves on rematch & bot level change', async () => {
    const w = await makeWorld();
    const host = await guest(w);
    const p2 = await guest(w);
    const p3 = await guest(w);
    const r = await w.lobby.create(host, settings({ seats: 4 }));
    const rec1 = new Recorder(host.id);
    const rec2 = new Recorder(p2.id);
    const rec3 = new Recorder(p3.id);
    w.lobby.join(r.id, host, rec1);
    w.lobby.join(r.id, p2, rec2);
    w.lobby.join(r.id, p3, rec3);
    await w.lobby.setBot(r.id, host.id, 3, 'easy');

    await w.lobby.setSeatMeta(r.id, host.id, 0, { color: 'red' });
    await w.lobby.setSeatMeta(r.id, p2.id, 1, { color: 'blue' });
    await w.lobby.setSeatMeta(r.id, p3.id, 2, { color: 'white' });
    await w.lobby.setSeatMeta(r.id, host.id, 3, { color: 'orange' });

    // Changing bot level preserves meta
    await w.lobby.setBot(r.id, host.id, 3, 'normal');
    expect(w.lobby.stateOf(r).seats[3]!.meta).toEqual({ color: 'orange' });

    // removeBot clears meta
    await w.lobby.setBot(r.id, host.id, 3, null);
    expect('meta' in w.lobby.stateOf(r).seats[3]!).toBe(false);

    // stand clears meta
    await w.lobby.stand(r.id, p2.id);
    expect('meta' in w.lobby.stateOf(r).seats[1]!).toBe(false);

    // kick clears meta
    await w.lobby.kick(r.id, host.id, p3.id);
    expect('meta' in w.lobby.stateOf(r).seats[2]!).toBe(false);

    // re-seat p2 and test leave clears meta
    await w.lobby.sit(r.id, p2.id, 1);
    await w.lobby.setSeatMeta(r.id, p2.id, 1, { color: 'blue' });
    await w.lobby.leave(r.id, p2.id);
    expect('meta' in w.lobby.stateOf(r).seats[1]!).toBe(false);

    // Test rematch preserves meta
    const p4 = await guest(w);
    const rec4 = new Recorder(p4.id);
    w.lobby.join(r.id, p4, rec4);
    await w.lobby.setSeatMeta(r.id, p4.id, 1, { color: 'blue' });
    await w.lobby.ready(r.id, p4.id, true);
    await w.lobby.updateSettings(r.id, host.id, { seats: 2 });
    await w.lobby.ready(r.id, p4.id, true);
    const matchId = await w.lobby.start(r.id, host.id);

    // Cannot change seatMeta while playing
    await expect(w.lobby.setSeatMeta(r.id, host.id, 0, { color: 'white' })).rejects.toMatchObject({ code: 'room-not-waiting' });

    const m = w.matches.get(matchId)!;
    await m.submit(rec1, { commandId: crypto.randomUUID(), expectedVersion: 0, payload: { t: 'pass' } });
    await m.idle();
    await m.submit(rec4, { commandId: crypto.randomUUID(), expectedVersion: 1, payload: { t: 'pass' } });
    await m.idle();
    expect(m.status).toBe('finished');

    await w.lobby.rematch(r.id, host.id);
    expect(w.lobby.stateOf(r).seats[0]!.meta).toEqual({ color: 'red' });
    expect(w.lobby.stateOf(r).seats[1]!.meta).toEqual({ color: 'blue' });
  });

  it('allows seatMeta in ranked rooms and clears bot seatMeta when switching to ranked', async () => {
    const w = await makeWorld();
    await ensureSeason(w.db, 'toy-color', ['toy-color/4p'], w.clock.now());
    const mUser = await member(w, 'm1@example.com');
    const r = await w.lobby.create(mUser, settings({ seats: 2 }));
    w.lobby.join(r.id, mUser, new Recorder(mUser.id));
    await w.lobby.setBot(r.id, mUser.id, 1, 'normal');
    await w.lobby.setSeatMeta(r.id, mUser.id, 0, { color: 'red' });
    await w.lobby.setSeatMeta(r.id, mUser.id, 1, { color: 'blue' });

    await w.lobby.updateSettings(r.id, mUser.id, { ranked: true });
    expect(w.lobby.stateOf(r).seats[0]!.meta).toEqual({ color: 'red' });
    expect('meta' in w.lobby.stateOf(r).seats[1]!).toBe(false);

    // Human can still change seatMeta in ranked room
    await w.lobby.setSeatMeta(r.id, mUser.id, 0, { color: 'orange' });
    expect(w.lobby.stateOf(r).seats[0]!.meta).toEqual({ color: 'orange' });
  });

  it('snapshots seatMeta into MatchActor, persists across load, and replays deterministically (plus legacy null DB compat)', async () => {
    const w = await makeWorld();
    const host = await guest(w);
    const p2 = await guest(w);
    const r = await w.lobby.create(host, settings({ seats: 3 }));
    const rec1 = new Recorder(host.id);
    const rec2 = new Recorder(p2.id);
    w.lobby.join(r.id, host, rec1);
    w.lobby.join(r.id, p2, rec2);
    await w.lobby.setBot(r.id, host.id, 2, 'normal');
    await w.lobby.setSeatMeta(r.id, host.id, 0, { color: 'red' });
    await w.lobby.setSeatMeta(r.id, p2.id, 1, { color: 'blue' });
    await w.lobby.setSeatMeta(r.id, host.id, 2, { color: 'orange' });
    await w.lobby.ready(r.id, p2.id, true);

    const matchId = await w.lobby.start(r.id, host.id);
    const m = w.matches.get(matchId)!;

    // Verify setup received seatMeta
    const liveState = m.stateForTest() as ColorState;
    expect(liveState.colors).toEqual(['red', 'blue', 'orange']);
    expect(liveState.received).toEqual([
      { attributes: {}, meta: { color: 'red' } },
      { attributes: {}, meta: { color: 'blue' } },
      { attributes: {}, meta: { color: 'orange' } },
    ]);

    // Verify MatchActor.load restores seatMeta from DB
    const row = await w.db.selectFrom('matches').selectAll().where('id', '=', matchId).executeTakeFirstOrThrow();
    const reloaded = await MatchActor.load(w.deps, {}, row);
    expect(reloaded.seatInit()).toEqual([
      { attributes: {}, meta: { color: 'red' } },
      { attributes: {}, meta: { color: 'blue' } },
      { attributes: {}, meta: { color: 'orange' } },
    ]);

    // Play out the match (seat 0, seat 1, then bot seat 2)
    await m.submit(rec1, { commandId: crypto.randomUUID(), expectedVersion: 0, payload: { t: 'pass' } });
    await m.idle();
    await m.submit(rec2, { commandId: crypto.randomUUID(), expectedVersion: 1, payload: { t: 'pass' } });
    await m.idle();
    await w.clock.advance(5_000);
    await m.idle();
    expect(m.status).toBe('finished');

    const rep = await replayOf(w.db, w.deps.cipher, matchId);
    expect(rep).not.toBeNull();
    expect(rep!.seats.map((s) => s.meta)).toEqual([{ color: 'red' }, { color: 'blue' }, { color: 'orange' }]);
    expect(rep!.seatInit).toEqual([
      { attributes: {}, meta: { color: 'red' } },
      { attributes: {}, meta: { color: 'blue' } },
      { attributes: {}, meta: { color: 'orange' } },
    ]);

    const seed = new Uint8Array(Buffer.from(rep!.seed, 'base64'));
    const replayed = replay(
      toyColor,
      { rulesetId: rep!.rulesetId, options: rep!.options, seatCount: rep!.seatCount, seed, seats: rep!.seatInit },
      rep!.commands.map((c) => ({ seat: c.seat, cmd: c.payload as { t: 'pass' } })),
    );
    expect(stateHash(replayed)).toBe(stateHash(m.stateForTest()));

    // Legacy null DB compatibility: null match_seats.meta omits meta key completely
    await w.db.updateTable('match_seats').set({ meta: null }).where('match_id', '=', matchId).execute();
    const legacyRep = await replayOf(w.db, w.deps.cipher, matchId);
    expect(legacyRep!.seatInit).toEqual([{ attributes: {} }, { attributes: {} }, { attributes: {} }]);
    for (const s of legacyRep!.seatInit) expect('meta' in s).toBe(false);
    for (const s of legacyRep!.seats) expect('meta' in s).toBe(false);
  });

  it('preserves meta when re-sitting own seat and when bot level is downgraded on ruleset switch', async () => {
    const w = await makeWorld();
    const host = await guest(w);
    const r = await w.lobby.create(host, settings({ seats: 2 }));
    w.lobby.join(r.id, host, new Recorder(host.id));
    await w.lobby.setBot(r.id, host.id, 1, 'normal');
    await w.lobby.setSeatMeta(r.id, host.id, 0, { color: 'red' });
    await w.lobby.setSeatMeta(r.id, host.id, 1, { color: 'blue' });

    // Re-sitting on own seat preserves meta
    await w.lobby.sit(r.id, host.id, 0);
    expect(w.lobby.stateOf(r).seats[0]!.meta).toEqual({ color: 'red' });

    // Switching to ruleset with restricted botLevels downgrades bot and preserves valid meta
    await w.lobby.updateSettings(r.id, host.id, { rulesetId: 'toy-color/nobot@1' });
    expect(w.lobby.stateOf(r).seats[1]!.bot).toBe('easy');
    expect(w.lobby.stateOf(r).seats[1]!.meta).toEqual({ color: 'blue' });
    expect(w.lobby.stateOf(r).seats[0]!.meta).toEqual({ color: 'red' });
  });

  it('preserves restored seatMeta across join/stand/sit/leave in a resume room', async () => {
    const w = await makeWorld();
    const host = await guest(w);
    const p2 = await guest(w);
    const r = await w.lobby.create(host, settings({ seats: 2 }));
    const rec1 = new Recorder(host.id);
    const rec2 = new Recorder(p2.id);
    w.lobby.join(r.id, host, rec1);
    w.lobby.join(r.id, p2, rec2);
    await w.lobby.setSeatMeta(r.id, host.id, 0, { color: 'red' });
    await w.lobby.setSeatMeta(r.id, p2.id, 1, { color: 'blue' });
    await w.lobby.ready(r.id, p2.id, true);

    const matchId = await w.lobby.start(r.id, host.id);
    const m = w.matches.get(matchId)!;
    await m.suspendAction(rec1, 'propose');
    await m.suspendAction(rec2, 'agree');
    await m.idle();
    expect(m.status).toBe('suspended');

    const rr = await w.lobby.openResume(host, matchId);
    w.lobby.join(rr.id, host, new Recorder(host.id));
    w.lobby.join(rr.id, p2, new Recorder(p2.id));
    expect(w.lobby.stateOf(rr).seats[0]!.meta).toEqual({ color: 'red' });
    expect(w.lobby.stateOf(rr).seats[1]!.meta).toEqual({ color: 'blue' });

    // Stand + re-sit in resume room preserves meta
    await w.lobby.stand(rr.id, p2.id);
    expect(w.lobby.stateOf(rr).seats[1]!.meta).toEqual({ color: 'blue' });
    await w.lobby.sit(rr.id, p2.id, 1);
    expect(w.lobby.stateOf(rr).seats[1]!.meta).toEqual({ color: 'blue' });

    // Leave + re-join in resume room preserves meta
    await w.lobby.leave(rr.id, p2.id);
    expect(w.lobby.stateOf(rr).seats[1]!.meta).toEqual({ color: 'blue' });
    w.lobby.join(rr.id, p2, new Recorder(p2.id));
    expect(w.lobby.stateOf(rr).seats[1]!.meta).toEqual({ color: 'blue' });
  });

  it('distinguishes edit vs start phase in validateSeatMeta and includes auto-filled botFill seats at start', async () => {
    const w = await world();
    const seenStartOccupied: number[] = [];
    const strictMetaGame: GameModule<ColorState, { t: 'pass' }, ColorView, never> = {
      ...toyColor,
      id: 'toy-strict-meta',
      rulesets: [{ id: 'toy-strict-meta@1', family: 'toy-strict-meta', nameKey: 'toy.strict', seats: { min: 2, max: 3 }, options: z.object({}), rankedEligible: false }],
      validateSeatMeta(seats, _rulesetId, phase) {
        const occupied = seats.filter((s) => s.occupied);
        const colors = new Set<string>();
        for (const s of occupied) {
          const c = typeof s.meta?.color === 'string' ? s.meta.color : null;
          if (c) {
            if (colors.has(c)) return 'toy.err.color-taken';
            colors.add(c);
          }
        }
        if (phase === 'start') {
          seenStartOccupied.push(occupied.length);
          if (occupied.some((s) => !s.meta?.color)) return 'toy.err.color-required';
        }
        return null;
      },
    };
    w.registry.register(strictMetaGame, { gameId: 'toy-strict-meta', policies: { normal: { level: 'normal', decide: () => ({ t: 'pass' }) } } });
    const host = await guest(w);
    const p2 = await guest(w);
    const r = await w.lobby.create(host, settings({ gameId: 'toy-strict-meta', rulesetId: 'toy-strict-meta@1', seats: 3, botFill: 'normal' }));
    w.lobby.join(r.id, host, new Recorder(host.id));
    w.lobby.join(r.id, p2, new Recorder(p2.id));

    // Both players can configure sequentially without deadlocking edit-time validation
    await w.lobby.setSeatMeta(r.id, host.id, 0, { color: 'red' });
    await expect(w.lobby.setSeatMeta(r.id, p2.id, 1, { color: 'red' })).rejects.toMatchObject({ code: 'invalid-seat-meta', messageKey: 'toy.err.color-taken' });
    await w.lobby.setSeatMeta(r.id, p2.id, 1, { color: 'blue' });
    await w.lobby.ready(r.id, p2.id, true);

    // Empty seat 2 will be auto-filled by botFill with undefined meta, so start-time validation blocks
    expect(w.lobby.stateOf(r).blockedKey).toBe('toy.err.color-required');
    expect(seenStartOccupied[seenStartOccupied.length - 1]).toBe(3);
    await expect(w.lobby.start(r.id, host.id)).rejects.toMatchObject({ code: 'invalid-seat-meta', messageKey: 'toy.err.color-required' });

    // Disabling botFill lets the 2 configured players start cleanly
    await w.lobby.updateSettings(r.id, host.id, { botFill: null });
    await w.lobby.ready(r.id, p2.id, true);
    expect(w.lobby.stateOf(r).blockedKey).toBeNull();
    const matchId = await w.lobby.start(r.id, host.id);
    expect(matchId).toBeTruthy();
  });
});
