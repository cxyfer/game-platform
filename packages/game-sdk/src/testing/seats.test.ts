import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { stateHash } from '../canonical';
import { makeRng, rngStateFromSeed } from '../rng';
import type { GameModule, SeatInit } from '../types';
import { fuzz, seedBytes } from './fuzz';
import { replay, setupMatch } from './replay';
import { runScenario } from './scenario';

// 玩具遊戲：setup 會讀座位快照（SeatInit）——女性座位開局就先得 1 分，所以快照不同，state 就不同
interface State {
  n: number;
  /** setup 收到的第 5 個參數（沒傳就是 null），用來驗證平台確實傳入 */
  received: SeatInit[] | null;
  score: number[];
  turn: number;
  rng: { s: [number, number, number, number] };
}
type Cmd = { t: 'pass' };

type View = { n: number; turn: number; done: boolean; score: number[] };

const toy: GameModule<State, Cmd, View, never> = {
  id: 'toy-seats',
  rulesVersion: '1',
  rulesets: [{ id: 'toy@1', family: 'toy', nameKey: 'toy', seats: { min: 2, max: 4 }, options: z.object({}), rankedEligible: false }],
  commandSchema: z.object({ t: z.literal('pass') }),
  setup(_r, _o, n, seed, seats) {
    const rng = rngStateFromSeed(seed);
    makeRng(rng).int(10);
    return { n, received: seats ?? null, score: Array.from({ length: n }, (_, i) => (seats?.[i]?.attributes.gender === 'female' ? 1 : 0)), turn: 0, rng };
  },
  pending: (s) => (s.turn >= s.n * 2 ? [] : [{ seat: s.turn % s.n, kind: 'pass', timeoutClass: 'decision' }]),
  apply(s, seat, cmd) {
    if (s.turn >= s.n * 2 || seat !== s.turn % s.n || cmd.t !== 'pass') return { ok: false, code: 'illegal', messageKey: 'err.illegal' };
    return { ok: true, state: { ...s, turn: s.turn + 1 }, events: [] };
  },
  view: (s) => ({ n: s.n, turn: s.turn, done: s.turn >= s.n * 2, score: s.score }),
  redact: () => null,
  legal: (v, seat) => (v.done || v.turn % v.n !== seat ? [] : [{ t: 'pass' }]),
  onTimeout: () => ({ t: 'pass' }),
  outcome: (s) => (s.turn < s.n * 2 ? null : { seats: s.score.map((_, seat) => ({ seat, result: 'draw' as const, team: `p${seat}` })), summaryKey: 'toy.done' }),
  hiddenFacts: () => [],
};

const SEATS: SeatInit[] = [{ attributes: { gender: 'male' } }, { attributes: { gender: 'female' } }, { attributes: {} }];

describe('SeatInit（setup 的第 5 個選用參數）', () => {
  it('[SDK-01a][SDK-06a] setupMatch／runScenario／replay 都把 spec.seats 傳給 setup', () => {
    const spec = { rulesetId: 'toy@1', seatCount: 3, seed: seedBytes(4), seats: SEATS };
    expect(setupMatch(toy, spec).received).toEqual(SEATS);
    const run = runScenario(toy, { ...spec, steps: [{ seat: 0, cmd: { t: 'pass' } }] });
    expect(run.state.received).toEqual(SEATS);
    expect(replay(toy, spec, [{ seat: 0, cmd: { t: 'pass' } }]).received).toEqual(SEATS);
  });

  it('[SDK-01a] 省略 seats 時行為與舊版相同：setup 收到 undefined', () => {
    const s = setupMatch(toy, { rulesetId: 'toy@1', seatCount: 3, seed: seedBytes(4) });
    expect(s.received).toBeNull();
    expect(s.score).toEqual([0, 0, 0]);
  });

  it('[SDK-01a] 同一份快照重播得到相同 state，不同快照就不同（證明重播必須用開局快照）', () => {
    const cmds = Array.from({ length: 6 }, (_, i) => ({ seat: i % 3, cmd: { t: 'pass' } as Cmd }));
    const base = { rulesetId: 'toy@1', seatCount: 3, seed: seedBytes(4) };
    const live = replay(toy, { ...base, seats: SEATS }, cmds);
    expect(stateHash(replay(toy, { ...base, seats: structuredClone(SEATS) }, cmds))).toBe(stateHash(live));
    expect(stateHash(replay(toy, { ...base, seats: SEATS.map(() => ({ attributes: {} })) }, cmds))).not.toBe(stateHash(live));
    expect(stateHash(replay(toy, base, cmds))).not.toBe(stateHash(live));
  });

  it('fuzz 提供 seats 時，每局 setup 與重播（SDK-INV-02）都用同一份快照', () => {
    const seen: number[] = [];
    const wrapped: typeof toy = {
      ...toy,
      setup(r, o, n, seed, seats) {
        // 每次呼叫都要拿到長度等於座位數的快照（隨機局與重播各一次）
        expect(seats).toHaveLength(n);
        seen.push(n);
        return toy.setup(r, o, n, seed, seats);
      },
    };
    const rep = fuzz(wrapped, {
      games: 12,
      rulesetIds: ['toy@1'],
      seatCounts: [2, 3, 4],
      seats: ({ seatCount, rng }) => Array.from({ length: seatCount }, () => ({ attributes: ((g): Record<string, string> => (g ? { gender: g } : {}))(rng.pick(['male', 'female', null] as const)) })),
    });
    expect(rep.failures).toEqual([]);
    expect(rep.games).toBe(12);
    // 12 局各 setup 一次，重播再各一次
    expect(seen).toHaveLength(24);
  });

  it('fuzz 沒給 seats 時不影響原有隨機序列，也不傳第 5 個參數', () => {
    const calls: Array<SeatInit[] | undefined> = [];
    const wrapped: typeof toy = {
      ...toy,
      setup(r, o, n, seed, seats) {
        calls.push(seats);
        return toy.setup(r, o, n, seed, seats);
      },
    };
    const a = fuzz(wrapped, { games: 5, seed: 3, rulesetIds: ['toy@1'], seatCounts: [2, 3] });
    const b = fuzz(toy, { games: 5, seed: 3, rulesetIds: ['toy@1'], seatCounts: [2, 3] });
    expect(a.failures).toEqual([]);
    expect(calls.every((x) => x === undefined)).toBe(true);
    expect(a.stepCounts).toEqual(b.stepCounts);
  });
});
