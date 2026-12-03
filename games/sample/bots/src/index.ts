import type { BotInput, BotLevel, BotPolicy, BotProvider } from '@platform/game-sdk';
import { valueOf, type SampleCmd, type SampleView } from '@sample/rules';

type Input = BotInput<SampleView, SampleCmd>;
type SampleBotPolicy = BotPolicy<SampleView, SampleCmd> & { decide(input: Input): SampleCmd };

/** easy：在合法指令中隨機挑 */
const easy: SampleBotPolicy = {
  level: 'easy',
  decide: ({ legal, rng }) => rng.pick(legal),
};

/** 有同點數的牌就擋；否則出點數最大的牌，沒牌可出就結束回合 */
function greedy({ view, legal, rng }: Input, rank: (c: SampleCmd) => number): SampleCmd {
  const blocks = legal.filter((c) => c.t === 'block');
  if (blocks.length) return rng.pick(blocks);
  const plays = legal.filter((c) => c.t === 'play');
  if (plays.length && view.plays < 2) return plays.reduce((best, c) => (rank(c) > rank(best) ? c : best));
  return legal.find((c) => c.t === 'end') ?? legal.find((c) => c.t === 'pass') ?? legal[0]!;
}

const normal: SampleBotPolicy = {
  level: 'normal',
  decide: (input) => greedy(input, (c) => (c.t === 'play' ? valueOf(c.card) : 0)),
};

/** hard：和 normal 一樣貪心，但別人的牌可能被擋下時，優先出手上點數重複少的牌 */
const hard: SampleBotPolicy = {
  level: 'hard',
  decide: (input) => {
    const dup = (card: string) => input.view.hand.filter((x) => valueOf(x) === valueOf(card)).length;
    return greedy(input, (c) => (c.t === 'play' ? valueOf(c.card) * 10 - dup(c.card) : 0));
  },
};

export const POLICIES: Record<BotLevel, SampleBotPolicy> = { easy, normal, hard };

export const sampleBots: BotProvider<SampleView, SampleCmd> = {
  gameId: 'sample',
  policies: POLICIES,
};
