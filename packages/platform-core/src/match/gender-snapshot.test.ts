import { stateHash, type GameModule, type SeatInit } from '@platform/game-sdk';
import { replay } from '@platform/game-sdk/testing';
import type { RoomSettings } from '@platform/protocol';
import { sample } from '@sample/rules';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { replayOf } from '../records';
import { guest, Recorder, world, type World } from '../testkit';
import { MatchActor, type MatchSeat, type MatchSettings } from './actor';
import { MatchManager } from './manager';

// 玩具遊戲：setup 把收到的座位快照原樣放進 state，並讓女性座位開局先得 1 分，
// 所以只要重播／重建用了不同的快照，state hash 就會不同。
interface State {
  n: number;
  received: SeatInit[] | null;
  score: number[];
  turn: number;
}
type View = { n: number; turn: number; done: boolean; score: number[] };

const toy: GameModule<State, { t: 'pass' }, View, never> = {
  id: 'toy-gender',
  rulesVersion: '1',
  rulesets: [{ id: 'toy-gender@1', family: 'toy-gender', nameKey: 'toy', seats: { min: 2, max: 4 }, options: z.object({}), rankedEligible: false }],
  commandSchema: z.object({ t: z.literal('pass') }),
  setup: (_r, _o, n, _seed, seats) => ({ n, received: seats ?? null, score: Array.from({ length: n }, (_, i) => (seats?.[i]?.gender === 'female' ? 1 : 0)), turn: 0 }),
  pending: (s) => (s.turn >= s.n * 2 ? [] : [{ seat: s.turn % s.n, kind: 'pass', timeoutClass: 'turn' }]),
  apply: (s, seat, cmd) =>
    s.turn >= s.n * 2 || seat !== s.turn % s.n || cmd.t !== 'pass'
      ? { ok: false, code: 'illegal', messageKey: 'err.illegal' }
      : { ok: true, state: { ...s, turn: s.turn + 1 }, events: [] },
  view: (s) => ({ n: s.n, turn: s.turn, done: s.turn >= s.n * 2, score: s.score }),
  redact: () => null,
  legal: (v, seat) => (v.done || v.turn % v.n !== seat ? [] : [{ t: 'pass' }]),
  onTimeout: () => ({ t: 'pass' }),
  outcome: (s) => (s.turn < s.n * 2 ? null : { seats: s.score.map((_, seat) => ({ seat, result: 'draw' as const, team: `p${seat}` })), summaryKey: 'toy.done' }),
  hiddenFacts: () => [],
};

const settings = (over: Partial<RoomSettings> = {}): RoomSettings => ({
  gameId: 'toy-gender',
  rulesetId: 'toy-gender@1',
  seats: 3,
  visibility: 'public',
  ranked: false,
  timing: 'standard',
  windowMode: 'standard',
  botFill: null,
  spectators: true,
  gameOptions: {},
  ...over,
});

async function toyWorld() {
  const w = await world();
  w.registry.register(toy, { gameId: 'toy-gender', policies: {} });
  return w;
}

const seatGenders = async (w: World, matchId: string) =>
  (await w.db.selectFrom('match_seats').select(['seat', 'gender']).where('match_id', '=', matchId).orderBy('seat').execute()).map((r) => r.gender);

/** 依座位輪流 pass，直到對局結束 */
async function playOut(m: MatchActor, recs: Record<string, Recorder>) {
  for (let i = 0; i < 40 && m.status === 'playing'; i++) {
    const seat = m.version % m.seats.length;
    const rec = recs[m.seats[seat]!.userId!]!;
    await m.submit(rec, { commandId: crypto.randomUUID(), expectedVersion: m.version, payload: { t: 'pass' } });
    await m.idle();
  }
  expect(m.status).toBe('finished');
}

describe('開局時的性別快照（P-REC-06）', () => {
  it('lobby 開局時讀取每位真人當下的性別，快照進 match_seats，setup 收到同一份', async () => {
    const w = await toyWorld();
    const [a, b, c] = [await guest(w), await guest(w), await guest(w)];
    await w.identity.setGender(a.id, 'male');
    await w.identity.setGender(b.id, 'female');
    // c 沒設定
    const r = await w.lobby.create(a, settings());
    const recs = { [a.id]: new Recorder(a.id), [b.id]: new Recorder(b.id), [c.id]: new Recorder(c.id) };
    for (const u of [a, b, c]) w.lobby.join(r.id, u, recs[u.id]!);
    await w.lobby.ready(r.id, b.id, true);
    await w.lobby.ready(r.id, c.id, true);
    const matchId = await w.lobby.start(r.id, a.id);
    const m = w.matches.get(matchId)!;

    const expected: SeatInit[] = [{ gender: 'male' }, { gender: 'female' }, { gender: null }];
    expect((m.stateForTest() as State).received).toEqual(expected);
    expect(m.seatInit()).toEqual(expected);
    expect(await seatGenders(w, matchId)).toEqual(['male', 'female', null]);

    // 開局後改設定：不影響這一局的快照、state 與之後的重播
    await w.identity.setGender(a.id, 'female');
    await w.identity.setGender(c.id, 'male');
    expect(m.seatInit()).toEqual(expected);
    expect(await seatGenders(w, matchId)).toEqual(['male', 'female', null]);

    await playOut(m, recs);
    const rep = (await replayOf(w.db, w.deps.cipher, matchId))!;
    expect(rep.seatInit).toEqual(expected);
    // 公開座位資訊沒有性別
    expect(JSON.stringify(rep.seats)).not.toContain('gender');

    const row = await w.db.selectFrom('matches').selectAll().where('id', '=', matchId).executeTakeFirstOrThrow();
    const cmds = (await w.db.selectFrom('match_commands').selectAll().where('match_id', '=', matchId).orderBy('version').execute()).map((x) => ({ seat: x.seat, cmd: JSON.parse(x.payload) }));
    const spec = { rulesetId: row.ruleset_id, seatCount: 3, seed: w.deps.cipher.decrypt(row.seed) };
    // 用重播資料裡的快照重算，結果與即時對局完全一致
    expect(stateHash(replay(toy, { ...spec, seats: rep.seatInit }, cmds))).toBe(stateHash(m.stateForTest()));
    // 沒用快照（或用了開局後的新設定）就會不一樣
    expect(stateHash(replay(toy, spec, cmds))).not.toBe(stateHash(m.stateForTest()));
    expect(stateHash(replay(toy, { ...spec, seats: [{ gender: 'female' }, { gender: 'female' }, { gender: 'male' }] }, cmds))).not.toBe(stateHash(m.stateForTest()));

    // 再來一局：重新快照，這次用的是改過之後的設定
    await w.lobby.rematch(r.id, a.id);
    await w.lobby.ready(r.id, b.id, true);
    await w.lobby.ready(r.id, c.id, true);
    const second = await w.lobby.start(r.id, a.id);
    expect(await seatGenders(w, second)).toEqual(['female', 'female', 'male']);
    expect((w.matches.get(second)!.stateForTest() as State).received).toEqual([{ gender: 'female' }, { gender: 'female' }, { gender: 'male' }]);
    // 第一局的紀錄沒有被改動
    expect(await seatGenders(w, matchId)).toEqual(['male', 'female', null]);
  });

  it('伺服器重啟恢復：座位快照與 state 都從資料庫還原，不受使用者後來的設定影響', async () => {
    const w = await toyWorld();
    const [a, b] = [await guest(w), await guest(w)];
    await w.identity.setGender(a.id, 'female');
    const r = await w.lobby.create(a, settings({ seats: 2 }));
    const recs = { [a.id]: new Recorder(a.id), [b.id]: new Recorder(b.id) };
    for (const u of [a, b]) w.lobby.join(r.id, u, recs[u.id]!);
    await w.lobby.ready(r.id, b.id, true);
    const matchId = await w.lobby.start(r.id, a.id);
    const live = w.matches.get(matchId)!;
    await live.submit(recs[a.id]!, { commandId: crypto.randomUUID(), expectedVersion: 0, payload: { t: 'pass' } });
    await live.idle();
    await w.identity.setGender(a.id, 'male');
    await w.identity.setGender(b.id, 'female');

    const restarted = new MatchManager(w.deps);
    const [loaded] = await restarted.recover();
    expect(loaded!.id).toBe(matchId);
    expect(loaded!.seats.map((s) => s.gender)).toEqual(['female', null]);
    expect(loaded!.seatInit()).toEqual([{ gender: 'female' }, { gender: null }]);
    expect(stateHash(loaded!.stateForTest())).toBe(stateHash(live.stateForTest()));
  });

  it('電腦座位與未填的玩家都是 null；沒有 gender 的舊式呼叫端照常運作', async () => {
    const w = await world();
    const settingsFull: MatchSettings = { timing: 'standard', windowMode: 'standard', ranked: false, spectators: true };
    const seats: MatchSeat[] = [
      { seat: 0, userId: 'u0', bot: null, name: 'Ann', gender: 'female' },
      { seat: 1, userId: 'u1', bot: null, name: 'Ben' },
      // 就算呼叫端誤給電腦座位性別，也會被正規化成 null
      { seat: 2, userId: null, bot: 'easy', name: 'bot-1', gender: 'male' },
      { seat: 3, userId: null, bot: 'easy', name: 'bot-2' },
    ];
    const m = await w.matches.create({ roomId: 'room-1', gameId: 'sample', rulesetId: 'sample/solo@1', gameOptions: {}, seats, settings: settingsFull });
    expect(m.seatInit()).toEqual([{ gender: 'female' }, { gender: null }, { gender: null }, { gender: null }]);
    expect(await seatGenders(w, m.id)).toEqual(['female', null, null, null]);
    // 遊戲會把性別存進 state，重播必須帶同一份快照才會得到相同的 state
    const seed = w.deps.cipher.decrypt((await w.db.selectFrom('matches').select('seed').where('id', '=', m.id).executeTakeFirstOrThrow()).seed);
    const plain = replay(sample, { rulesetId: 'sample/solo@1', seatCount: 4, seed, seats: m.seatInit() }, []);
    expect(stateHash(plain)).toBe(stateHash(m.stateForTest()));
    // 沒有 seats 的舊式呼叫端仍然可以開局；性別一律 null
    const legacy = replay(sample, { rulesetId: 'sample/solo@1', seatCount: 4, seed }, []);
    expect(legacy.genders.every((g) => g === null)).toBe(true);
  });
});
