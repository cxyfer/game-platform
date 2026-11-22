import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { canonical, stateHash } from '../canonical';
import { makeRng, rngFromInt, rngStateFromSeed } from '../rng';
import type { GameModule, Viewer } from '../types';
import { checkRedaction } from './redaction';
import { fuzz, seedBytes } from './fuzz';
import { replay } from './replay';
import { runScenario } from './scenario';

// 玩具遊戲：每人拿一張秘密牌，輪流猜下一位的牌是否大於 5，猜 4 輪結束
interface ToyState {
  n: number;
  secret: string[];
  turn: number;
  round: number;
  score: number[];
  rng: { s: [number, number, number, number] };
}
type ToyCmd = { t: 'guess'; high: boolean };
type ToyView = { me: string | null; turn: number; score: number[]; done: boolean };
type ToyEvent = { t: 'guessed'; seat: number; ok: boolean; reveal: string };

function makeToy(leaky: boolean): GameModule<ToyState, ToyCmd, ToyView, ToyEvent> {
  const val = (tok: string) => Number(tok.slice(1));
  return {
    id: 'toy',
    rulesVersion: '1',
    rulesets: [{ id: 'toy@1', family: 'toy', nameKey: 'toy', seats: { min: 2, max: 4 }, options: z.object({}), rankedEligible: false }],
    commandSchema: z.object({ t: z.literal('guess'), high: z.boolean() }),
    setup(_r, _o, n, seed) {
      const rng = rngStateFromSeed(seed);
      const r = makeRng(rng);
      const secret = Array.from({ length: n }, (_, i) => `s${r.int(10)}x${i}`);
      return { n, secret, turn: 0, round: 0, score: Array(n).fill(0), rng };
    },
    pending: (s) => (s.round >= 4 ? [] : [{ seat: s.turn, kind: 'guess', timeoutClass: 'decision' }]),
    apply(s, seat, cmd) {
      if (s.round >= 4 || seat !== s.turn || cmd.t !== 'guess' || typeof cmd.high !== 'boolean')
        return { ok: false, code: 'illegal', messageKey: 'err.illegal' };
      const next = structuredClone(s);
      const target = (seat + 1) % s.n;
      const ok = val(s.secret[target]!) > 5 === cmd.high;
      if (ok) next.score[seat]!++;
      next.turn = target;
      if (target === 0) next.round++;
      return { ok: true, state: next, events: [{ t: 'guessed', seat, ok, reveal: s.secret[target]! }] };
    },
    view(s, v: Viewer) {
      const me = v.kind === 'seat' ? s.secret[v.seat]! : null;
      return { me: leaky ? s.secret[(s.turn + 1) % s.n]! : me, turn: s.turn, score: s.score, done: s.round >= 4 };
    },
    redact(e, v) {
      if (v.kind === 'omniscient') return e;
      if (v.kind === 'seat' && (e.seat + 1) % 100 === -1) return e;
      return { ...e, reveal: '' };
    },
    legal: (v, seat) => (v.done || v.turn !== seat ? [] : [{ t: 'guess', high: true }, { t: 'guess', high: false }]),
    onTimeout: () => ({ t: 'guess', high: false }),
    outcome(s) {
      if (s.round < 4) return null;
      const best = Math.max(...s.score);
      return {
        seats: s.score.map((sc, seat) => ({ seat, result: sc === best ? 'win' : 'loss', team: `p${seat}` })),
        summaryKey: 'toy.done',
      };
    },
    hiddenFacts: (s) => s.secret.map((token, i) => ({ id: `secret:${i}`, token, visibleTo: s.round >= 4 ? [...s.secret.keys()] : [i] })),
  };
}

describe('rng', () => {
  it('同一個 seed 產生相同序列，狀態可 JSON 往返', () => {
    const a = makeRng(rngStateFromSeed(seedBytes(7)));
    const b = makeRng(JSON.parse(JSON.stringify(rngStateFromSeed(seedBytes(7)))));
    const xs = Array.from({ length: 20 }, () => a.u32());
    const ys = Array.from({ length: 20 }, () => b.u32());
    expect(xs).toEqual(ys);
  });
  it('int 分佈大致均勻、shuffle 不改輸入', () => {
    const r = rngFromInt(3);
    const buckets = Array(6).fill(0);
    for (let i = 0; i < 6000; i++) buckets[r.int(6)]++;
    for (const b of buckets) expect(b).toBeGreaterThan(850);
    const input = [1, 2, 3, 4, 5];
    const out = r.shuffle(input);
    expect(input).toEqual([1, 2, 3, 4, 5]);
    expect([...out].sort()).toEqual(input);
  });
});

describe('canonical', () => {
  it('鍵順序不影響結果', () => {
    expect(canonical({ b: 1, a: [1, { d: 2, c: 3 }] })).toBe(canonical({ a: [1, { c: 3, d: 2 }], b: 1 }));
    expect(stateHash({ x: 1 })).not.toBe(stateHash({ x: 2 }));
  });
});

describe('testing tools', () => {
  it('[SDK-02] fuzz：正確實作沒有失敗，而且可重播', () => {
    const toy = makeToy(false);
    const rep = fuzz(toy, { games: 40, rulesetIds: ['toy@1'], seatCounts: [2, 3, 4], redactionEvery: 1 });
    expect(rep.failures).toEqual([]);
    expect(rep.games).toBe(40);
  });

  it('[SDK-02a] checkRedaction 抓得到洩漏', () => {
    const toy = makeToy(true);
    const s = toy.setup('toy@1', {}, 3, seedBytes(1));
    const leaks = checkRedaction(toy, s, { seatCount: 3 });
    expect(leaks.length).toBeGreaterThan(0);
    const rep = fuzz(toy, { games: 5, rulesetIds: ['toy@1'], seatCounts: [3], redactionEvery: 1 });
    expect(rep.failures.some((f) => f.invariant === 'SDK-INV-06')).toBe(true);
  });

  it('[SDK-02b] runScenario 與 replay', () => {
    const toy = makeToy(false);
    const spec = { rulesetId: 'toy@1', seatCount: 2, seed: seedBytes(9) };
    const res = runScenario(toy, {
      ...spec,
      steps: [
        { seat: 0, cmd: { t: 'guess', high: true } },
        { seat: 0, cmd: { t: 'guess', high: true }, expect: { code: 'illegal' } },
        { seat: 1, cmd: { t: 'guess', high: false } },
      ],
    });
    const again = replay(toy, spec, [
      { seat: 0, cmd: { t: 'guess', high: true } },
      { seat: 1, cmd: { t: 'guess', high: false } },
    ]);
    expect(stateHash(again)).toBe(stateHash(res.state));
    expect(() => runScenario(toy, { ...spec, steps: [{ seat: 1, cmd: { t: 'guess', high: true } }] })).toThrow(/expected ok/);
  });

  it('[SDK-02a] fuzz 抓得到非純函式', () => {
    const toy = makeToy(false);
    const impure: typeof toy = { ...toy, pending: (s) => (Math.random() > 2 ? [] : toy.pending(s)) };
    const rep = fuzz(impure, { games: 1, rulesetIds: ['toy@1'], seatCounts: [2] });
    expect(rep.failures.some((f) => f.invariant === 'SDK-INV-01')).toBe(true);
  });
});
