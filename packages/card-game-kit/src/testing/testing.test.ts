import { rngStateFromSeed, type GameModule, type RngState, type SeatId, type Viewer } from '@platform/game-sdk';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  compareCards,
  createBotProvider,
  createStandardDeck,
  dealHands,
  fallbackLegal,
  projectTableView,
  rankOutcomeByScore,
  redactPrivateEvent,
  scoreAndPick,
  shuffleDeck,
  collectZoneHiddenFacts,
  type CardId,
  type TableZonesView,
} from '../index';
import { verifyCardGameModule } from './index';

interface MiniState {
  hands: CardId[][];
  discard: CardId[];
  turn: SeatId;
  scores: number[];
  rng: RngState;
}

type MiniCmd = { t: 'play'; card: CardId };
type MiniEvent = { t: 'played'; seat: SeatId; card: CardId } | { t: 'dealt'; seat: SeatId; cards: CardId[] | null; count?: number };

interface MiniView extends TableZonesView<CardId> {
  turn: SeatId;
  scores: number[];
  done: boolean;
}

function makeMiniCardGame(opts?: { leakHandOnSetup?: boolean }): GameModule<MiniState, MiniCmd, MiniView, MiniEvent> {
  return {
    id: 'mini-high-card',
    rulesVersion: '1',
    rulesets: [
      {
        id: 'mini-high-card/std@1',
        family: 'mini-high-card/std',
        nameKey: 'mini.rs.std',
        seats: { min: 2, max: 2 },
        options: z.object({}).default({}),
        rankedEligible: false,
      },
    ],
    statKeys: [{ key: 'score', kind: 'number', labelKey: 'mini.stat.score' }],
    commandSchema: z.object({ t: z.literal('play'), card: z.string() }).strict(),
    setup: (_rulesetId, _options, seatCount, seed) => {
      const { deck, rng } = shuffleDeck(createStandardDeck(), rngStateFromSeed(seed));
      const { hands } = dealHands(deck, seatCount, 3);
      return {
        hands,
        discard: [],
        turn: 0,
        scores: Array.from({ length: seatCount }, () => 0),
        rng,
      };
    },
    pending: (s) => (s.hands.every((h) => h.length === 0) ? [] : [{ seat: s.turn, kind: 'play', timeoutClass: 'turn' }]),
    apply: (s, seat, cmd) => {
      if (s.hands.every((h) => h.length === 0)) return { ok: false, code: 'done', messageKey: 'done' };
      if (seat !== s.turn) return { ok: false, code: 'not-turn', messageKey: 'not-turn' };
      const hand = s.hands[seat]!;
      if (!hand.includes(cmd.card)) return { ok: false, code: 'no-card', messageKey: 'no-card' };

      const nextHands = s.hands.map((h, i) => (i === seat ? h.filter((c) => c !== cmd.card) : [...h]));
      const nextDiscard = [...s.discard, cmd.card];
      const nextScores = [...s.scores];
      if (nextDiscard.length % 2 === 0) {
        const c0 = nextDiscard[nextDiscard.length - 2]!;
        const c1 = nextDiscard[nextDiscard.length - 1]!;
        const cmp = compareCards(c0, c1, { rankOrder: 'aceHigh', suitOrder: 'taiwan' });
        if (cmp > 0) nextScores[0]! += 1;
        else nextScores[1]! += 1;
      }
      const nextTurn = (seat + 1) % s.hands.length;
      return {
        ok: true,
        state: {
          hands: nextHands,
          discard: nextDiscard,
          turn: nextTurn,
          scores: nextScores,
          rng: s.rng,
        },
        events: [{ t: 'played', seat, card: cmd.card }],
      };
    },
    view: (s, viewer: Viewer) => {
      const base = projectTableView({ hands: s.hands, discard: s.discard }, viewer);
      if (opts?.leakHandOnSetup && viewer.kind === 'spectator') {
        return {
          ...base,
          hand: [...s.hands[0]!],
          turn: s.turn,
          scores: [...s.scores],
          done: s.hands.every((h) => h.length === 0),
        };
      }
      return {
        ...base,
        turn: s.turn,
        scores: [...s.scores],
        done: s.hands.every((h) => h.length === 0),
      };
    },
    redact: (e, viewer) => (e.t === 'dealt' ? redactPrivateEvent(e, viewer, { visibleTo: e.seat }) : e),
    legal: (v, seat) => {
      if (v.done || v.turn !== seat || !v.hand) return [];
      return v.hand.map((card) => ({ t: 'play', card }));
    },
    onTimeout: (s, p) => ({ t: 'play', card: s.hands[p.seat]![0]! }),
    outcome: (s) => {
      if (!s.hands.every((h) => h.length === 0)) return null;
      return rankOutcomeByScore({
        scores: s.scores,
        summaryKey: 'mini.end',
        stats: Object.fromEntries(s.scores.map((score, seat) => [seat, { score }])),
      }).outcome;
    },
    hiddenFacts: (s) => collectZoneHiddenFacts({ hands: s.hands, discard: s.discard }),
  };
}

describe('testing（verifyCardGameModule 整合驗證工具）', () => {
  it('[CARDKIT-02][CARDKIT-06] verifyCardGameModule 整合 fuzz、開局 checkRedaction 與三級電腦完賽驗證', () => {
    const mod = makeMiniCardGame();
    const bots = createBotProvider<MiniView, MiniCmd, MiniEvent>(mod.id, {
      easy: ({ legal, rng }) => fallbackLegal(legal, () => ({ t: 'play', card: 'C2' }), legal.length ? rng.pick(legal) : null),
      normal: ({ legal, rng }) =>
        fallbackLegal(
          legal,
          () => ({ t: 'play', card: 'C2' }),
          scoreAndPick(legal, (cmd) => compareCards(cmd.card, 'C2'), rng),
        ),
      hard: ({ legal, rng, events }) => {
        const seenCount = events?.length ?? 0;
        return fallbackLegal(
          legal,
          () => ({ t: 'play', card: 'C2' }),
          scoreAndPick(legal, (cmd) => compareCards(cmd.card, 'C2') + seenCount * 0, rng),
        );
      },
    });

    const report = verifyCardGameModule(mod, {
      rulesetIds: ['mini-high-card/std@1'],
      seatCounts: [2],
      fuzzGames: 8,
      redactionEvery: 1,
      initialRedactionSeeds: 3,
      bots,
      botGamesPerLevel: 2,
    });

    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.fuzz.games).toBe(8);
    expect(report.initialRedactionLeaks).toEqual([]);
    expect(report.botRuns).toHaveLength(6);
    expect(report.botRuns.every((r) => r.ok && r.steps > 0)).toBe(true);
  });

  it('[CARDKIT-02] verifyCardGameModule 能抓出開局隱藏資訊洩漏與缺少電腦策略等級', () => {
    const leaky = makeMiniCardGame({ leakHandOnSetup: true });
    const incompleteBots = createBotProvider<MiniView, MiniCmd, MiniEvent>(leaky.id, {
      easy: ({ legal }) => legal[0]!,
    });

    const report = verifyCardGameModule(leaky, {
      rulesetIds: ['mini-high-card/std@1'],
      seatCounts: [2],
      fuzzGames: 2,
      initialRedactionSeeds: 1,
      bots: incompleteBots,
      botGamesPerLevel: 1,
    });

    expect(report.ok).toBe(false);
    expect(report.initialRedactionLeaks.length).toBeGreaterThan(0);
    expect(report.failures.some((f) => f.includes('initial redaction'))).toBe(true);
    expect(report.failures.some((f) => f.includes('missing bot policy'))).toBe(true);
  });
});
