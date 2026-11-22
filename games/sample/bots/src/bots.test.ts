import { SPECTATOR, rngFromInt, seatViewer, type BotLevel } from '@platform/game-sdk';
import { seedBytes } from '@platform/game-sdk/testing';
import { sample, type SampleCmd, type SampleState } from '@sample/rules';
import { describe, expect, it } from 'vitest';
import { POLICIES, sampleBots } from './index';

const LEVELS: BotLevel[] = ['easy', 'normal', 'hard'];

/** 電腦對電腦下完一局；回傳指令數與終局 state */
function playOut(level: BotLevel, rulesetId: string, n: number, seed: number): { steps: number; state: SampleState } {
  let s = sample.setup(rulesetId, {}, n, seedBytes(seed));
  const rng = rngFromInt(seed);
  let steps = 0;
  while (!sample.outcome(s)) {
    const p = sample.pending(s)[0]!;
    const view = sample.view(s, seatViewer(p.seat));
    const legal = sample.legal(view, p.seat) as SampleCmd[];
    const cmd = POLICIES[level].decide({ view, seat: p.seat, legal, budgetMs: 50, rng });
    // SDK-INV-07：電腦選出的指令一定是合法指令，所以套用必須成功
    expect(legal.map((c) => JSON.stringify(c))).toContain(JSON.stringify(cmd));
    const r = sample.apply(s, p.seat, cmd);
    if (!r.ok) throw new Error(`bot ${level} produced illegal ${JSON.stringify(cmd)}: ${r.code}`);
    s = r.state;
    if (++steps > 2000) throw new Error('match did not finish');
  }
  return { steps, state: s };
}

describe('驗證遊戲：電腦', () => {
  it('[SDK-INV-07] 每個等級都有策略，provider 的遊戲 id 與規則模組一致', () => {
    expect(sampleBots.gameId).toBe(sample.id);
    expect(Object.keys(sampleBots.policies).sort()).toEqual([...LEVELS].sort());
    for (const level of LEVELS) expect(sampleBots.policies[level]!.level).toBe(level);
  });

  it('[SDK-INV-07] 每個等級的電腦對電腦都能下完一局、不出現非法指令', () => {
    for (const level of LEVELS) {
      for (const [rulesetId, n] of [['sample/solo@1', 3], ['sample/solo@1', 5], ['sample/teams@1', 4]] as const) {
        for (let seed = 1; seed <= 8; seed++) {
          const { steps, state } = playOut(level, rulesetId, n, seed);
          expect(steps, `${level} ${rulesetId} ${n}p seed ${seed}`).toBeGreaterThan(0);
          expect(state.done).toBe(true);
        }
      }
    }
  });

  it('只看自己座位的畫面就能決策：畫面不含別人的手牌', () => {
    const s = sample.setup('sample/solo@1', {}, 3, seedBytes(4));
    const v = sample.view(s, seatViewer(1));
    const others = [...s.hands[0]!, ...s.hands[2]!].filter((c) => !s.hands[1]!.includes(c));
    for (const c of others) expect(JSON.stringify(v)).not.toContain(`"${c}"`);
    expect(sample.view(s, SPECTATOR).hand).toEqual([]);
  });

  it('normal／hard 有同點數的牌時一定擋下，easy 不一定', () => {
    const view = { ...sample.view(sample.setup('sample/solo@1', {}, 3, seedBytes(1)), seatViewer(0)), hand: ['3a', '3b', '5a'], window: { id: 1, actor: 1, card: '3c', waiting: [0] } };
    const legal = sample.legal(view, 0) as SampleCmd[];
    expect(legal.some((c) => c.t === 'block')).toBe(true);
    for (const level of ['normal', 'hard'] as const) {
      for (let i = 1; i <= 10; i++) expect(POLICIES[level].decide({ view, seat: 0, legal, budgetMs: 50, rng: rngFromInt(i) }).t).toBe('block');
    }
  });
});
