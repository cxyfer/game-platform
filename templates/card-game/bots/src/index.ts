import {
  cardRankOf,
  collectSeenIds,
  compareCards,
  createBotProvider,
  fallbackLegal,
  rankValue,
  scoreAndPick,
} from '@platform/card-game-kit';
import type { CardGameCmd, CardGameEvent, CardGameView } from '{{GAME_PKG}}/rules';

function rankScore(card: string): number {
  const r = cardRankOf(card);
  return typeof r === 'string' && r !== 'JK1' && r !== 'JK2' ? rankValue(r, 'aceHigh') : 0;
}

export const cardGameBots = createBotProvider<CardGameView, CardGameCmd, CardGameEvent>('{{GAME_ID}}', {
  easy: ({ legal, rng }) => fallbackLegal(legal, legal[0]!, legal.length > 0 ? rng.pick(legal) : null),

  normal: ({ view, legal, rng }) => {
    if (legal.length === 0) return { t: 'play', card: 'C2' };
    const currentBest = view.tablePlays.reduce<string | null>(
      (best, p) => (best === null || compareCards(p.card, best) > 0 ? p.card : best),
      null,
    );
    const chosen = scoreAndPick(
      legal,
      (cmd) => {
        if (!currentBest) return -rankScore(cmd.card);
        const beats = compareCards(cmd.card, currentBest) > 0;
        return beats ? 100 - rankScore(cmd.card) : -rankScore(cmd.card);
      },
      rng,
    );
    return fallbackLegal(legal, legal[0]!, chosen);
  },

  hard: ({ view, legal, rng, events }) => {
    if (legal.length === 0) return { t: 'play', card: 'C2' };
    const seen = collectSeenIds(events, (ev) => (ev.t === 'played' ? ev.card : null));
    const currentBest = view.tablePlays.reduce<string | null>(
      (best, p) => (best === null || compareCards(p.card, best) > 0 ? p.card : best),
      null,
    );
    const chosen = scoreAndPick(
      legal,
      (cmd) => {
        const s = rankScore(cmd.card);
        if (!currentBest) {
          // 首家保留次高牌，若大牌多數已出則直接出最大牌搶勝
          return seen.size >= 8 ? s : -s;
        }
        const beats = compareCards(cmd.card, currentBest) > 0;
        return beats ? 200 - s : -s;
      },
      rng,
    );
    return fallbackLegal(legal, legal[0]!, chosen);
  },
});
