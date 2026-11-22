import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { GameModule, Outcome, StatKeyDef } from '../types';
import { fuzz } from './fuzz';

// 玩具遊戲：每人輪流 pass 一次就結束，結果的統計由參數決定
type State = { n: number; turn: number };
type View = { n: number; turn: number; done: boolean };

function makeToy(statKeys: readonly StatKeyDef[] | undefined, stats: (seat: number) => Record<string, string | number>): GameModule<State, { t: 'pass' }, View, never> {
  return {
    id: 'toy-stats',
    rulesVersion: '1',
    rulesets: [{ id: 'toy@1', family: 'toy', nameKey: 'toy', seats: { min: 2, max: 3 }, options: z.object({}), rankedEligible: false }],
    statKeys,
    commandSchema: z.object({ t: z.literal('pass') }),
    setup: (_r, _o, n) => ({ n, turn: 0 }),
    pending: (s) => (s.turn >= s.n ? [] : [{ seat: s.turn, kind: 'pass', timeoutClass: 'decision' }]),
    apply(s, seat, cmd) {
      if (s.turn >= s.n || seat !== s.turn || cmd.t !== 'pass') return { ok: false, code: 'illegal', messageKey: 'err.illegal' };
      return { ok: true, state: { ...s, turn: s.turn + 1 }, events: [] };
    },
    view: (s) => ({ n: s.n, turn: s.turn, done: s.turn >= s.n }),
    redact: () => null,
    legal: (v, seat) => (v.done || v.turn !== seat ? [] : [{ t: 'pass' }]),
    onTimeout: () => ({ t: 'pass' }),
    outcome(s): Outcome | null {
      if (s.turn < s.n) return null;
      return {
        seats: Array.from({ length: s.n }, (_, seat) => ({ seat, result: 'draw' as const, team: `p${seat}` })),
        stats: Object.fromEntries(Array.from({ length: s.n }, (_, seat) => [seat, stats(seat)])),
        summaryKey: 'toy.done',
      };
    },
    hiddenFacts: () => [],
  };
}

const run = (m: ReturnType<typeof makeToy>) => fuzz(m, { games: 3, rulesetIds: ['toy@1'], seatCounts: [2, 3], seed: 7 });
const DECLARED: StatKeyDef[] = [
  { key: 'style', kind: 'category', labelKey: 'toy.style' },
  { key: 'score', kind: 'number', labelKey: 'toy.score' },
];

describe('統計鍵檢查（SDK-07a）', () => {
  it('[SDK-07a] 宣告過、種類相符的統計通過檢查', () => {
    expect(run(makeToy(DECLARED, (seat) => ({ style: 'a', score: seat }))).failures).toEqual([]);
  });

  it('[SDK-07a] 沒有任何統計的結果通過檢查（沒有宣告也可以）', () => {
    expect(run(makeToy(undefined, () => ({}))).failures).toEqual([]);
  });

  it('[SDK-07a] 結果含未宣告的鍵：檢查失敗，指出鍵與座位並回報重現用的 seed', () => {
    const rep = run(makeToy(DECLARED, () => ({ score: 1, extra: 2 })));
    const f = rep.failures.find((x) => x.invariant === 'SDK-STAT');
    expect(f).toBeDefined();
    expect(f!.detail).toMatch(/extra/);
    expect(f!.detail).toMatch(/seed/);
  });

  it('[SDK-07a] 沒有宣告統計鍵的遊戲，結果帶統計也算違規', () => {
    const rep = run(makeToy(undefined, () => ({ score: 1 })));
    expect(rep.failures.some((x) => x.invariant === 'SDK-STAT')).toBe(true);
  });

  it('[SDK-07a] 數值鍵填字串、類別鍵填數字、數值不是有限數字：檢查失敗，指出該鍵與期望的種類', () => {
    const asString = run(makeToy(DECLARED, () => ({ score: 'high' })));
    expect(asString.failures.find((x) => x.invariant === 'SDK-STAT')!.detail).toMatch(/score.*number/);
    const asNumber = run(makeToy(DECLARED, () => ({ style: 3 })));
    expect(asNumber.failures.find((x) => x.invariant === 'SDK-STAT')!.detail).toMatch(/style.*category/);
    const infinite = run(makeToy(DECLARED, () => ({ score: Number.POSITIVE_INFINITY })));
    expect(infinite.failures.some((x) => x.invariant === 'SDK-STAT')).toBe(true);
  });
});
