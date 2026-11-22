import { stateHash, type GameModule, type SeatInit } from '@platform/game-sdk';
import { replay } from '@platform/game-sdk/testing';
import type { RoomSettings, UserPublic } from '@platform/protocol';
import { sample } from '@sample/rules';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { replayOf } from '../records';
import { guest, Recorder, world, type World } from '../testkit';
import { MatchActor, type MatchSeat, type MatchSettings } from './actor';
import { MatchManager } from './manager';

// 玩具遊戲：宣告一個欄位 gender（SDK-06），setup 把收到的座位快照原樣放進 state，並讓 gender＝female 的座位開局先得 1 分，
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
  playerFields: [{ key: 'gender', options: ['male', 'female'], labelKey: 'toy.gender', hintKey: 'toy.gender.hint' }],
  commandSchema: z.object({ t: z.literal('pass') }),
  setup: (_r, _o, n, _seed, seats) => ({ n, received: seats ?? null, score: Array.from({ length: n }, (_, i) => (seats?.[i]?.attributes.gender === 'female' ? 1 : 0)), turn: 0 }),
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

/** 設定玩家在玩具遊戲的性別欄位；null 清除 */
const setGender = (w: World, userId: string, gender: 'male' | 'female' | null) => w.attributes.set(userId, { 'toy-gender': { gender } });

const seatAttributes = async (w: World, matchId: string) =>
  (await w.db.selectFrom('match_seats').select(['seat', 'attributes']).where('match_id', '=', matchId).orderBy('seat').execute()).map((r) => JSON.parse(r.attributes));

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

/** 三位訪客入房並開局，回傳房間與各人的訂閱者 */
async function startRoom(w: World, users: UserPublic[], over: Partial<RoomSettings> = {}) {
  const r = await w.lobby.create(users[0]!, settings({ seats: users.length, ...over }));
  const recs: Record<string, Recorder> = {};
  for (const u of users) {
    recs[u.id] = new Recorder(u.id);
    w.lobby.join(r.id, u, recs[u.id]!);
  }
  for (const u of users.slice(1)) await w.lobby.ready(r.id, u.id, true);
  const matchId = await w.lobby.start(r.id, users[0]!.id);
  return { r, recs, matchId, m: w.matches.get(matchId)! };
}

describe('開局時的玩家資料快照（REC-06 系列、SDK-06a）', () => {
  it('[REC-06][SDK-06a] 開局時讀取每位真人當下的設定，快照進 match_seats，setup 收到同一份；未設定的座位沒有欄位', async () => {
    const w = await toyWorld();
    const [a, b, c] = [await guest(w), await guest(w), await guest(w)];
    await setGender(w, a.id, 'male');
    await setGender(w, b.id, 'female');
    // c 沒設定
    const { m, matchId } = await startRoom(w, [a, b, c]);

    const expected: SeatInit[] = [{ attributes: { gender: 'male' } }, { attributes: { gender: 'female' } }, { attributes: {} }];
    expect((m.stateForTest() as State).received).toEqual(expected);
    expect(m.seatInit()).toEqual(expected);
    expect(await seatAttributes(w, matchId)).toEqual([{ gender: 'male' }, { gender: 'female' }, {}]);
  });

  it('[REC-06][SDK-06a] 電腦座位是空物件，就算呼叫端誤給也會被正規化；沒有 attributes 的呼叫端照常運作', async () => {
    const w = await world();
    const settingsFull: MatchSettings = { timing: 'standard', windowMode: 'standard', ranked: false, spectators: true };
    const seats: MatchSeat[] = [
      { seat: 0, userId: 'u0', bot: null, name: 'Ann', attributes: { gender: 'female' } },
      { seat: 1, userId: 'u1', bot: null, name: 'Ben' },
      { seat: 2, userId: null, bot: 'easy', name: 'bot-1', attributes: { gender: 'male' } },
      { seat: 3, userId: null, bot: 'easy', name: 'bot-2' },
    ];
    const m = await w.matches.create({ roomId: 'room-1', gameId: 'sample', rulesetId: 'sample/solo@1', gameOptions: {}, seats, settings: settingsFull });
    expect(m.seatInit()).toEqual([{ attributes: { gender: 'female' } }, { attributes: {} }, { attributes: {} }, { attributes: {} }]);
    expect(await seatAttributes(w, m.id)).toEqual([{ gender: 'female' }, {}, {}, {}]);
    // 遊戲會把欄位存進 state，重播必須帶同一份快照才會得到相同的 state
    const seed = w.deps.cipher.decrypt((await w.db.selectFrom('matches').select('seed').where('id', '=', m.id).executeTakeFirstOrThrow()).seed);
    const plain = replay(sample, { rulesetId: 'sample/solo@1', seatCount: 4, seed, seats: m.seatInit() }, []);
    expect(stateHash(plain)).toBe(stateHash(m.stateForTest()));
    // 沒有 seats 的舊式呼叫端仍然可以開局；欄位一律沒有值
    const legacy = replay(sample, { rulesetId: 'sample/solo@1', seatCount: 4, seed }, []);
    expect(legacy.genders.every((g) => g === null)).toBe(true);
  });

  it('[REC-06a] 開局後修改設定：不影響這一局的快照與重播；再來一局才用新的設定', async () => {
    const w = await toyWorld();
    const [a, b, c] = [await guest(w), await guest(w), await guest(w)];
    await setGender(w, a.id, 'male');
    await setGender(w, b.id, 'female');
    const { r, recs, m, matchId } = await startRoom(w, [a, b, c]);
    const expected: SeatInit[] = [{ attributes: { gender: 'male' } }, { attributes: { gender: 'female' } }, { attributes: {} }];

    // 開局後改設定：不影響這一局的快照、state 與之後的重播
    await setGender(w, a.id, 'female');
    await setGender(w, c.id, 'male');
    expect(m.seatInit()).toEqual(expected);
    expect(await seatAttributes(w, matchId)).toEqual([{ gender: 'male' }, { gender: 'female' }, {}]);

    await playOut(m, recs);
    const rep = (await replayOf(w.db, w.deps.cipher, matchId))!;
    expect(rep.seatInit).toEqual(expected);
    // 公開座位資訊沒有玩家資料
    expect(JSON.stringify(rep.seats)).not.toMatch(/gender|attributes/);

    const row = await w.db.selectFrom('matches').selectAll().where('id', '=', matchId).executeTakeFirstOrThrow();
    const cmds = (await w.db.selectFrom('match_commands').selectAll().where('match_id', '=', matchId).orderBy('version').execute()).map((x) => ({ seat: x.seat, cmd: JSON.parse(x.payload) }));
    const spec = { rulesetId: row.ruleset_id, seatCount: 3, seed: w.deps.cipher.decrypt(row.seed) };
    // 用重播資料裡的快照重算，結果與即時對局完全一致
    expect(stateHash(replay(toy, { ...spec, seats: rep.seatInit }, cmds))).toBe(stateHash(m.stateForTest()));
    // 沒用快照（或用了開局後的新設定）就會不一樣
    expect(stateHash(replay(toy, spec, cmds))).not.toBe(stateHash(m.stateForTest()));
    expect(stateHash(replay(toy, { ...spec, seats: [{ attributes: { gender: 'female' } }, { attributes: { gender: 'female' } }, { attributes: { gender: 'male' } }] }, cmds))).not.toBe(stateHash(m.stateForTest()));

    // 再來一局：重新快照，這次用的是改過之後的設定
    await w.lobby.rematch(r.id, a.id);
    await w.lobby.ready(r.id, b.id, true);
    await w.lobby.ready(r.id, c.id, true);
    const second = await w.lobby.start(r.id, a.id);
    expect(await seatAttributes(w, second)).toEqual([{ gender: 'female' }, { gender: 'female' }, { gender: 'male' }]);
    // 第一局的紀錄沒有被改動
    expect(await seatAttributes(w, matchId)).toEqual([{ gender: 'male' }, { gender: 'female' }, {}]);
  });

  it('[REC-06a] 伺服器重啟恢復：座位快照與 state 都從資料庫還原，不受使用者後來的設定影響', async () => {
    const w = await toyWorld();
    const [a, b] = [await guest(w), await guest(w)];
    await setGender(w, a.id, 'female');
    const { recs, m: live, matchId } = await startRoom(w, [a, b]);
    await live.submit(recs[a.id]!, { commandId: crypto.randomUUID(), expectedVersion: 0, payload: { t: 'pass' } });
    await live.idle();
    await setGender(w, a.id, 'male');
    await setGender(w, b.id, 'female');

    const restarted = new MatchManager(w.deps);
    const [loaded] = await restarted.recover();
    expect(loaded!.id).toBe(matchId);
    expect(loaded!.seats.map((s) => s.attributes)).toEqual([{ gender: 'female' }, {}]);
    expect(loaded!.seatInit()).toEqual([{ attributes: { gender: 'female' } }, { attributes: {} }]);
    expect(stateHash(loaded!.stateForTest())).toBe(stateHash(live.stateForTest()));
  });

  it('[REC-06b] 遊戲新版本不再宣告欄位：新對局的快照不含它，玩家已存的值仍保留', async () => {
    const w = await toyWorld();
    const [a, b] = [await guest(w), await guest(w)];
    await setGender(w, a.id, 'female');
    // 新版本移除了欄位宣告
    w.registry.register({ ...toy, rulesVersion: '2', playerFields: [] }, { gameId: 'toy-gender', policies: {} });
    const { m, matchId } = await startRoom(w, [a, b]);
    expect(m.rulesVersion).toBe('2');
    expect(m.seatInit()).toEqual([{ attributes: {} }, { attributes: {} }]);
    expect(await seatAttributes(w, matchId)).toEqual([{}, {}]);
    // 帳號資料不再顯示它，但資料庫裡的值還在，欄位之後回來又會生效
    expect(await w.attributes.get(a.id)).toEqual({});
    expect(await w.db.selectFrom('user_game_attributes').select(['game_id', 'key', 'value']).where('user_id', '=', a.id).execute()).toEqual([{ game_id: 'toy-gender', key: 'gender', value: 'female' }]);
  });

  it('[REC-06b] 值不在目前宣告的選項內時不寫入快照', async () => {
    const w = await toyWorld();
    const [a, b] = [await guest(w), await guest(w)];
    await setGender(w, a.id, 'female');
    // 新版本把選項縮減成只剩 male
    w.registry.register({ ...toy, rulesVersion: '2', playerFields: [{ key: 'gender', options: ['male'], labelKey: 'toy.gender', hintKey: 'toy.gender.hint' }] }, { gameId: 'toy-gender', policies: {} });
    const { m } = await startRoom(w, [a, b]);
    expect(m.seatInit()).toEqual([{ attributes: {} }, { attributes: {} }]);
  });
});
