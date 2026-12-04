import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { canonical, stateHash } from '../canonical';
import { SDK_VERSION } from '../package';
import { makeRng, rngFromInt, rngStateFromSeed } from '../rng';
import { resolveBotLevel, rulesetProblems, unpackBotDecision } from '../rulesets';
import type { BotDecision, BotInput, BotPolicy, BotProvider, GameModule, Viewer } from '../types';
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

  it('[SDK-10][SDK-10b] 省略 legal 並使用 sampleCommand 的模組通過 fuzz，並抓到 sampleCommand 回 null 與 onTimeout 失敗', () => {
    const { legal: _legal, ...rest } = makeToy(false);
    const nonEnum: GameModule<ToyState, ToyCmd, ToyView, ToyEvent> = {
      ...rest,
      sampleCommand: (v, seat, rng) => (v.done || v.turn !== seat ? null : { t: 'guess', high: rng.int(2) === 0 }),
    };
    const ok = fuzz(nonEnum, { games: 20, rulesetIds: ['toy@1'], seatCounts: [2, 3], redactionEvery: 1 });
    expect(ok.failures).toEqual([]);

    const nullSampler: GameModule<ToyState, ToyCmd, ToyView, ToyEvent> = {
      ...nonEnum,
      sampleCommand: () => null,
    };
    const rNull = fuzz(nullSampler, { games: 1, rulesetIds: ['toy@1'], seatCounts: [2] });
    expect(rNull.failures.some((f) => f.invariant === 'SDK-INV-07')).toBe(true);

    const badTimeout: GameModule<ToyState, ToyCmd, ToyView, ToyEvent> = {
      ...nonEnum,
      onTimeout: () => ({ t: 'guess', high: 'bad' as unknown as boolean }),
    };
    const rTimeout = fuzz(badTimeout, { games: 1, rulesetIds: ['toy@1'], seatCounts: [2] });
    expect(rTimeout.failures.some((f) => f.invariant === 'SDK-INV-05')).toBe(true);
  });

  it('[SDK-11][SDK-11a] optional 選答待決行動放寬非空與 onTimeout 檢查；只有 optional 且未終局時回報 SDK-INV-07', () => {
    const base = makeToy(false);
    // 座位 0..n-1 輪流必答，同時其餘座位為 optional: true（而且沒有合法選答動作，onTimeout 刻意會回傳非回合座位）
    const withOptional: GameModule<ToyState, ToyCmd, ToyView, ToyEvent> = {
      ...base,
      pending: (s) =>
        s.round >= 4
          ? []
          : [
              { seat: s.turn, kind: 'guess', timeoutClass: 'decision' },
              { seat: (s.turn + 1) % s.n, kind: 'trade', timeoutClass: 'decision', optional: true },
            ],
      legal: (v, seat) => (v.done || v.turn !== seat ? [] : [{ t: 'guess', high: true }, { t: 'guess', high: false }]),
    };
    const ok = fuzz(withOptional, { games: 10, rulesetIds: ['toy@1'], seatCounts: [2, 3], seed: 12 });
    expect(ok.failures).toEqual([]);

    const onlyOptional: GameModule<ToyState, ToyCmd, ToyView, ToyEvent> = {
      ...base,
      pending: (s) => (s.round >= 4 ? [] : [{ seat: s.turn, kind: 'trade', timeoutClass: 'decision', optional: true }]),
    };
    const bad = fuzz(onlyOptional, { games: 1, rulesetIds: ['toy@1'], seatCounts: [2] });
    expect(bad.failures.some((f) => f.invariant === 'SDK-INV-07')).toBe(true);
  });
});

describe('SDK v6 型別與輔助函式', () => {
  it('[SDK-12][SDK-12a] BotInput.events 與 BotPolicy 延遲重查決策型別及解包一致', () => {
    const policy: BotPolicy<ToyView, ToyCmd, ToyEvent, BotDecision<ToyCmd>> = {
      level: 'hard',
      decide: (input: BotInput<ToyView, ToyCmd, ToyEvent>): BotDecision<ToyCmd> => {
        if ((input.events?.length ?? 0) === 0) return { cmd: null, recheckAfterMs: 6000 };
        return { t: 'guess', high: true };
      },
    };
    const provider: BotProvider<ToyView, ToyCmd, ToyEvent> = { gameId: 'toy', policies: { hard: policy } };
    const d1 = provider.policies.hard!.decide({
      view: { me: null, turn: 0, score: [0, 0], done: false },
      seat: 0,
      legal: [],
      budgetMs: 1500,
      rng: rngFromInt(1),
      events: [],
    });
    expect(unpackBotDecision(d1)).toEqual({ cmd: null, recheckAfterMs: 6000 });
    expect(unpackBotDecision({ t: 'guess', high: false })).toEqual({ cmd: { t: 'guess', high: false } });
    expect(unpackBotDecision(null)).toEqual({ cmd: null });
    // 指令本身就是 { cmd: 'pass' } 形狀時，配合 commandSchema 不得誤拆包
    const cmdKeySchema = z.object({ cmd: z.enum(['pass', 'end']) });
    expect(unpackBotDecision({ cmd: 'pass' }, cmdKeySchema)).toEqual({ cmd: { cmd: 'pass' } });
    expect(unpackBotDecision({ cmd: null, recheckAfterMs: 6000 }, cmdKeySchema)).toEqual({ cmd: null, recheckAfterMs: 6000 });
    expect(unpackBotDecision({ cmd: { cmd: 'pass' }, recheckAfterMs: 3000 }, cmdKeySchema)).toEqual({ cmd: { cmd: 'pass' }, recheckAfterMs: 3000 });
  });

  it('[SDK-13][SDK-13a][SDK-13b][SDK-14] RulesetDef 擴充檢查、電腦等級限制與格式版本 6', () => {
    expect(SDK_VERSION).toBe(6);
    expect(
      rulesetProblems({
        id: 'catan/base@1',
        family: 'catan/base',
        nameKey: 'catan.base',
        seats: { min: 3, max: 4 },
        options: z.object({}),
        rankedEligible: false,
        groupKey: 'catan.group.base',
        quickMatchEligible: true,
        botLevels: ['easy', 'normal', 'hard'],
        defaultTiming: 'untimed',
        timeBankMs: 300_000,
        graceMs: 120_000,
      }),
    ).toEqual([]);
    expect(rulesetProblems({ id: 'bad', botLevels: [] }).length).toBeGreaterThan(0);
    expect(rulesetProblems({ id: 'bad', botLevels: ['easy', 'easy'] }).length).toBeGreaterThan(0);
    expect(rulesetProblems({ id: 'bad', botLevels: ['godlike'] }).length).toBeGreaterThan(0);
    expect(rulesetProblems({ id: 'bad', groupKey: '' }).length).toBeGreaterThan(0);
    expect(rulesetProblems({ id: 'bad', groupKey: 'x'.repeat(65) }).length).toBeGreaterThan(0);
    expect(rulesetProblems({ id: 'bad', quickMatchEligible: 'yes' }).length).toBeGreaterThan(0);
    expect(rulesetProblems({ id: 'bad', defaultTiming: 'turbo' }).length).toBeGreaterThan(0);
    expect(rulesetProblems({ id: 'bad', timeBankMs: 0 }).length).toBeGreaterThan(0);
    expect(rulesetProblems({ id: 'bad', timeBankMs: Number.POSITIVE_INFINITY }).length).toBeGreaterThan(0);
    expect(rulesetProblems({ id: 'bad', graceMs: -10 }).length).toBeGreaterThan(0);
    expect(resolveBotLevel('hard', ['easy', 'normal'])).toBe('normal');
    expect(resolveBotLevel('hard', ['easy'])).toBe('easy');
    expect(resolveBotLevel('normal', ['easy', 'normal', 'hard'])).toBe('normal');
  });
});
