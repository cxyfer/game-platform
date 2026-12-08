import {
  collectZoneHiddenFacts,
  compareCards,
  createStandardDeck,
  dealHands,
  nextSeat,
  projectTableView,
  rankOutcomeByScore,
  shuffleDeck,
} from '@platform/card-game-kit';
import {
  rngStateFromSeed,
  type ApplyResult,
  type GameModule,
  type HiddenFact,
  type Outcome,
  type Pending,
  type RulesetDef,
  type SeatId,
  type Viewer,
} from '@platform/game-sdk';
import { commandSchema, optionsSchema } from './schema';
import type { CardGameCmd, CardGameEvent, CardGameState, CardGameView } from './types';

export const RULES_VERSION = '1';
export const CARDS_PER_SEAT = 5;

export const RULESETS: RulesetDef[] = [
  {
    id: '{{GAME_ID}}/classic@1',
    family: '{{GAME_ID}}/classic',
    nameKey: '{{GAME_ID}}.ruleset.classic',
    seats: { min: 2, max: 4 },
    options: optionsSchema,
    rankedEligible: true,
  },
];

const err = (code: string): ApplyResult<CardGameState, CardGameEvent> => ({
  ok: false,
  code,
  messageKey: `{{GAME_ID}}.err.${code}`,
});

function setup(
  rulesetId: string,
  _options: unknown,
  seatCount: number,
  seed: Uint8Array,
): CardGameState {
  const def = RULESETS.find((r) => r.id === rulesetId);
  if (!def) throw new Error(`unknown ruleset ${rulesetId}`);
  if (seatCount < def.seats.min || seatCount > def.seats.max) {
    throw new Error(`bad seat count ${seatCount} for ${rulesetId}`);
  }

  const rawDeck = createStandardDeck();
  const { deck: shuffled } = shuffleDeck(rawDeck, rngStateFromSeed(seed));
  const { hands, deck: remaining } = dealHands(shuffled, seatCount, CARDS_PER_SEAT);

  return {
    n: seatCount,
    hands,
    deck: remaining,
    discard: [],
    tablePlays: [],
    scores: Array(seatCount).fill(0),
    turn: 0,
    leader: 0,
    round: 1,
    done: false,
  };
}

function pending(s: CardGameState): Pending[] {
  if (s.done) return [];
  return [{ seat: s.turn, kind: 'play', timeoutClass: 'turn' }];
}

function apply(
  s: CardGameState,
  seat: SeatId,
  cmd: CardGameCmd,
): ApplyResult<CardGameState, CardGameEvent> {
  if (s.done) return err('gameEnded');
  if (seat !== s.turn) return err('notYourTurn');
  const hand = s.hands[seat] ?? [];
  const cardIdx = hand.indexOf(cmd.card);
  if (cardIdx < 0) return err('cardNotInHand');

  const nextHands = s.hands.map((h, idx) =>
    idx === seat ? h.filter((_, i) => i !== cardIdx) : [...h],
  );
  const nextTablePlays = [...s.tablePlays, { seat, card: cmd.card }];
  const nextScores = [...s.scores];
  const nextDiscard = [...s.discard];
  const events: CardGameEvent[] = [{ t: 'played', seat, card: cmd.card }];

  if (nextTablePlays.length < s.n) {
    return {
      ok: true,
      state: {
        ...s,
        hands: nextHands,
        tablePlays: nextTablePlays,
        turn: nextSeat(s.turn, s.n, 'cw'),
      },
      events,
    };
  }

  // 本輪全員出完，依比大小選出最高牌贏家
  let best = nextTablePlays[0]!;
  for (let i = 1; i < nextTablePlays.length; i++) {
    const candidate = nextTablePlays[i]!;
    if (compareCards(candidate.card, best.card) > 0) {
      best = candidate;
    }
  }
  nextScores[best.seat] = (nextScores[best.seat] ?? 0) + 1;
  for (const play of nextTablePlays) nextDiscard.push(play.card);
  events.push({ t: 'roundWon', winner: best.seat, round: s.round });

  const done = nextHands.every((h) => h.length === 0);
  if (done) {
    events.push({ t: 'ended' });
  }

  return {
    ok: true,
    state: {
      ...s,
      hands: nextHands,
      discard: nextDiscard,
      tablePlays: [],
      scores: nextScores,
      turn: best.seat,
      leader: best.seat,
      round: done ? s.round : s.round + 1,
      done,
    },
    events,
  };
}

function view(s: CardGameState, viewer: Viewer): CardGameView {
  return {
    n: s.n,
    turn: s.turn,
    leader: s.leader,
    round: s.round,
    done: s.done,
    scores: [...s.scores],
    tablePlays: s.tablePlays.map((p) => ({ ...p })),
    zones: projectTableView(
      { hands: s.hands, deck: s.deck, discard: s.discard },
      viewer,
    ),
  };
}

function redact(ev: CardGameEvent): CardGameEvent {
  return ev;
}

function legal(v: CardGameView, seat: SeatId): CardGameCmd[] {
  if (v.done || v.turn !== seat || !v.zones.hand) return [];
  return v.zones.hand.map((card) => ({ t: 'play', card }));
}

function onTimeout(s: CardGameState, p: Pending): CardGameCmd {
  const card = s.hands[p.seat]?.[0] ?? 'C2';
  return { t: 'play', card };
}

function outcome(s: CardGameState): Outcome | null {
  if (!s.done) return null;
  const stats: Record<SeatId, Record<string, string | number>> = {};
  for (let seat = 0; seat < s.n; seat++) {
    stats[seat] = { score: s.scores[seat] ?? 0 };
  }
  return rankOutcomeByScore({
    scores: s.scores,
    summaryKey: '{{GAME_ID}}.summary.finished',
    stats,
  }).outcome;
}

function hiddenFacts(s: CardGameState): HiddenFact[] {
  return collectZoneHiddenFacts({
    hands: s.hands,
    deck: s.deck,
    discard: s.discard,
  });
}

export const cardGameModule: GameModule<CardGameState, CardGameCmd, CardGameView, CardGameEvent> = {
  id: '{{GAME_ID}}',
  rulesVersion: RULES_VERSION,
  resume: 'suspend',
  statKeys: [{ key: 'score', kind: 'number', labelKey: '{{GAME_ID}}.stat.score' }],
  commandSchema,
  rulesets: RULESETS,
  setup,
  pending,
  apply,
  view,
  redact,
  legal,
  onTimeout,
  outcome,
  hiddenFacts,
};
