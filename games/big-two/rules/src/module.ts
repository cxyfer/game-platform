import {
  cardRankOf,
  collectZoneHiddenFacts,
  createClimbingState,
  createStandardDeck,
  dealHands,
  isFreeLead,
  projectTableView,
  rankOutcomeByScore,
  recordClimbingPass,
  recordClimbingPlay,
  shuffleDeck,
  sortCards,
  type CardId,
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
  type SeatInit,
  type Viewer,
} from '@platform/game-sdk';
import { canBeatCombo, classifyCombo, findLegalCombos } from './combos';
import { commandSchema, optionsSchema } from './schema';
import {
  CLASSIC_RULESET_ID,
  CLUB_THREE,
  HAND_SIZE,
  RULES_VERSION,
  SEAT_COUNT,
  type BigTwoCmd,
  type BigTwoEvent,
  type BigTwoState,
  type BigTwoView,
} from './types';

export const RULESETS: RulesetDef[] = [
  {
    id: CLASSIC_RULESET_ID,
    family: 'big-two/classic',
    nameKey: 'big-two.ruleset.classic',
    seats: { min: SEAT_COUNT, max: SEAT_COUNT },
    options: optionsSchema,
    rankedEligible: true,
  },
];

const err = (code: string): ApplyResult<BigTwoState, BigTwoEvent> => ({
  ok: false,
  code,
  messageKey: `big-two.err.${code}`,
});

/**
 * 計算大老二終局零和罰分結算（CARDKIT-09a）：
 * 每位敗者罰分 = cardsLeft * (cardsLeft >= 10 ? 2 : 1) * (2 ** twosLeft)，
 * 敗者得分 = -penalty，勝者得分 = sum(penalties)。
 */
export function calculateSettlement(
  hands: readonly (readonly CardId[])[],
  winnerSeat: SeatId,
): { scores: number[]; penalties: number[]; cardsLeft: number[] } {
  const penalties = hands.map((hand, seat) => {
    if (seat === winnerSeat) return 0;
    const cardsLeft = hand.length;
    const twosLeft = hand.filter((c) => cardRankOf(c) === '2').length;
    const bulkMultiplier = cardsLeft >= 10 ? 2 : 1;
    const twoMultiplier = 2 ** twosLeft;
    return cardsLeft * bulkMultiplier * twoMultiplier;
  });

  const totalPenalty = penalties.reduce((sum, p) => sum + p, 0);
  const scores = penalties.map((p, seat) => (seat === winnerSeat ? totalPenalty : -p));
  const cardsLeft = hands.map((h) => h.length);
  return { scores, penalties, cardsLeft };
}

function setup(
  rulesetId: string,
  rawOptions: unknown,
  seatCount: number,
  seed: Uint8Array,
  _seats?: SeatInit[],
): BigTwoState {
  if (rulesetId !== CLASSIC_RULESET_ID) {
    throw new Error(`unknown ruleset ${rulesetId}`);
  }
  if (seatCount !== SEAT_COUNT) {
    throw new Error(`bad seat count ${seatCount} for ${rulesetId}`);
  }

  const options = optionsSchema.parse(rawOptions ?? {});
  const { deck: shuffled } = shuffleDeck(createStandardDeck(), rngStateFromSeed(seed));
  const { hands: rawHands } = dealHands(shuffled, SEAT_COUNT, HAND_SIZE);
  const hands = rawHands.map((h) =>
    sortCards(h, { rankOrder: 'bigTwo', suitOrder: options.suitOrder }),
  );

  let leadSeat: SeatId = 0;
  let isOpeningPlay = false;
  if (options.mustStartClubThree) {
    const holder = hands.findIndex((h) => h.includes(CLUB_THREE));
    leadSeat = holder >= 0 ? holder : 0;
    isOpeningPlay = true;
  }

  return {
    rulesetId,
    options,
    hands,
    discard: [],
    climbing: createClimbingState(leadSeat),
    isOpeningPlay,
    scores: Array<number>(SEAT_COUNT).fill(0),
    winnerSeat: null,
    done: false,
  };
}

function pending(state: BigTwoState): Pending[] {
  if (state.done) return [];
  return [{ seat: state.climbing.turnSeat, kind: 'main', timeoutClass: 'turn' }];
}

function apply(
  prev: BigTwoState,
  seat: SeatId,
  cmd: BigTwoCmd,
): ApplyResult<BigTwoState, BigTwoEvent> {
  if (prev.done) return err('game-over');
  if (seat !== prev.climbing.turnSeat) return err('not-pending');

  if (cmd.t === 'pass') {
    if (isFreeLead(prev.climbing)) return err('cannot-pass-lead');
    const next = structuredClone(prev);
    const { state: nextClimbing, trickCleared } = recordClimbingPass(
      next.climbing,
      seat,
      SEAT_COUNT,
    );
    next.climbing = nextClimbing;
    const events: BigTwoEvent[] = [{ t: 'passed', seat }];
    if (trickCleared) {
      events.push({ t: 'trickCleared', leadSeat: nextClimbing.leadSeat });
    }
    return { ok: true, state: next, events };
  }

  if (cmd.t === 'play') {
    const hand = prev.hands[seat]!;
    // 檢查牌張不可重複且全數在手牌中
    if (new Set(cmd.cards).size !== cmd.cards.length) return err('illegal');
    for (const card of cmd.cards) {
      if (!hand.includes(card)) return err('illegal');
    }

    const combo = classifyCombo(cmd.cards, prev.options.suitOrder);
    if (!combo) return err('illegal');

    if (prev.isOpeningPlay && prev.options.mustStartClubThree && !combo.cards.includes(CLUB_THREE)) {
      return err('must-include-c3');
    }

    if (!canBeatCombo(combo, prev.climbing.currentCombo, prev.options.suitOrder)) {
      return err('weak-combo');
    }

    const next = structuredClone(prev);
    const playedSet = new Set(combo.cards);
    next.hands[seat] = next.hands[seat]!.filter((c) => !playedSet.has(c));
    next.discard.push(...combo.cards);
    next.isOpeningPlay = false;

    const events: BigTwoEvent[] = [
      { t: 'played', seat, cards: [...combo.cards], comboKind: combo.kind },
    ];

    if (next.hands[seat]!.length === 0) {
      const settlement = calculateSettlement(next.hands, seat);
      next.scores = settlement.scores;
      next.winnerSeat = seat;
      next.done = true;
      next.climbing = {
        leadSeat: seat,
        lastPlaySeat: seat,
        currentCombo: combo,
        passedSeats: [],
        turnSeat: seat,
      };
      events.push({
        t: 'ended',
        winner: seat,
        scores: [...settlement.scores],
        cardsLeft: settlement.cardsLeft,
      });
      return { ok: true, state: next, events };
    }

    next.climbing = recordClimbingPlay(next.climbing, seat, combo, SEAT_COUNT);
    return { ok: true, state: next, events };
  }

  return err('illegal');
}

function view(state: BigTwoState, viewer: Viewer): BigTwoView {
  const zones = projectTableView(
    { hands: state.hands, discard: state.discard },
    viewer,
  );
  return {
    rulesetId: state.rulesetId,
    options: { ...state.options },
    seat: viewer.kind === 'seat' ? viewer.seat : null,
    hand: zones.hand,
    hands: zones.hands,
    handCounts: zones.handCounts,
    discard: zones.discard,
    turnSeat: state.climbing.turnSeat,
    leadSeat: state.climbing.leadSeat,
    lastPlaySeat: state.climbing.lastPlaySeat,
    currentCombo: state.climbing.currentCombo
      ? { ...state.climbing.currentCombo, cards: [...state.climbing.currentCombo.cards] }
      : null,
    passedSeats: [...state.climbing.passedSeats],
    isOpeningPlay: state.isOpeningPlay,
    scores: [...state.scores],
    winnerSeat: state.winnerSeat,
    done: state.done,
  };
}

function redact(event: BigTwoEvent, _viewer: Viewer): BigTwoEvent | null {
  return event;
}

function legal(v: BigTwoView, seat: SeatId): BigTwoCmd[] {
  if (v.done || v.seat !== seat || v.turnSeat !== seat || !v.hand) return [];
  const mustInclude =
    v.isOpeningPlay && v.options.mustStartClubThree ? CLUB_THREE : null;
  const combos = findLegalCombos(
    v.hand,
    v.currentCombo,
    v.options.suitOrder,
    mustInclude,
  );
  const out: BigTwoCmd[] = combos.map((c) => ({ t: 'play', cards: [...c.cards] }));
  if (v.currentCombo !== null) {
    out.push({ t: 'pass' });
  }
  return out;
}

function onTimeout(state: BigTwoState, p: Pending): BigTwoCmd {
  if (!isFreeLead(state.climbing)) {
    return { t: 'pass' };
  }
  if (state.isOpeningPlay && state.options.mustStartClubThree) {
    return { t: 'play', cards: [CLUB_THREE] };
  }
  const hand = state.hands[p.seat]!;
  return { t: 'play', cards: [hand[0]!] };
}

function outcome(state: BigTwoState): Outcome | null {
  if (!state.done) return null;
  const stats: Record<SeatId, Record<string, number>> = {};
  for (let seat = 0; seat < SEAT_COUNT; seat++) {
    stats[seat] = {
      score: state.scores[seat]!,
      cardsLeft: state.hands[seat]!.length,
    };
  }
  return rankOutcomeByScore({
    scores: state.scores,
    mode: 'high',
    summaryKey: 'big-two.end.summary',
    stats,
  }).outcome;
}

function hiddenFacts(state: BigTwoState): HiddenFact[] {
  return collectZoneHiddenFacts({ hands: state.hands });
}

export const bigTwo: GameModule<BigTwoState, BigTwoCmd, BigTwoView, BigTwoEvent> & {
  legal(v: BigTwoView, seat: SeatId): BigTwoCmd[];
} = {
  id: 'big-two',
  rulesVersion: RULES_VERSION,
  rulesets: RULESETS,
  statKeys: [
    { key: 'score', kind: 'number', labelKey: 'big-two.stat.score' },
    { key: 'cardsLeft', kind: 'number', labelKey: 'big-two.stat.cardsLeft' },
  ],
  resume: 'suspend',
  commandSchema,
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
