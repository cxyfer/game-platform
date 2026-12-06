import {
  cardRankOf,
  collectZoneHiddenFacts,
  createStandardDeck,
  createTrick,
  dealHands,
  isTrickComplete,
  legalFollowSuitCards,
  nextSeat,
  playToTrick,
  projectTableView,
  rankOutcomeByScore,
  resolveTrickWinner,
  shuffleDeck,
  sortCards,
  type CardId,
} from '@platform/card-game-kit';
import {
  makeRng,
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
import { commandSchema, optionsSchema } from './schema';
import {
  CONTRACT_LEVELS,
  TRUMP_SUITS,
  type BridgeScoreResult,
  type BridgeTeam,
  type ContractLevel,
  type MiniBridgeCmd,
  type MiniBridgeEvent,
  type MiniBridgeState,
  type MiniBridgeView,
  type TrumpSuit,
} from './types';

export const RULES_VERSION = '1';
export const RULESET_SINGLE = 'mini-bridge/single@1';

export const RULESETS: RulesetDef[] = [
  {
    id: RULESET_SINGLE,
    family: 'mini-bridge/single',
    nameKey: 'mini-bridge.ruleset.single',
    seats: { min: 4, max: 4 },
    options: optionsSchema,
    rankedEligible: true,
  },
];

const HCP_BY_RANK: Readonly<Record<string, number>> = {
  A: 4,
  K: 3,
  Q: 2,
  J: 1,
};

/** 依座位編號取得所屬隊伍（0&2 為 NS，1&3 為 EW） */
export function teamOf(seat: SeatId): BridgeTeam {
  return seat % 2 === 0 ? 'ns' : 'ew';
}

/** 計算單張牌的大牌點（A=4, K=3, Q=2, J=1） */
export function cardHcp(card: CardId): number {
  const rank = cardRankOf(card);
  return rank ? (HCP_BY_RANK[rank] ?? 0) : 0;
}

/** 計算整副手牌的大牌點總和 */
export function handHcp(hand: readonly CardId[]): number {
  let sum = 0;
  for (const card of hand) sum += cardHcp(card);
  return sum;
}

/** 依王牌花色與合約層級計算目標贏墩數 */
export function computeTargetTricks(trump: TrumpSuit, level: ContractLevel): number {
  if (level === 'part') return 7;
  if (trump === 'NT') return 9;
  if (trump === 'S' || trump === 'H') return 10;
  return 11;
}

/** 依 design.md §5.2 計算零和合約隊伍得分 */
export function computeBridgeScore(
  trump: TrumpSuit,
  level: ContractLevel,
  declaringTeam: BridgeTeam,
  declaringTricks: number,
): BridgeScoreResult {
  const targetTricks = computeTargetTricks(trump, level);
  const made = declaringTricks >= targetTricks;
  const defendingTeam: BridgeTeam = declaringTeam === 'ns' ? 'ew' : 'ns';

  if (made) {
    const odd = declaringTricks - 6;
    const trickPts =
      trump === 'NT'
        ? 40 + (odd - 1) * 30
        : trump === 'H' || trump === 'S'
          ? odd * 30
          : odd * 20;
    const bonus = level === 'part' ? 50 : 300;
    const total = trickPts + bonus;
    return {
      made: true,
      targetTricks,
      declaringTricks,
      trickPts,
      bonus,
      penalty: 0,
      teamScores: {
        ns: declaringTeam === 'ns' ? total : -total,
        ew: declaringTeam === 'ew' ? total : -total,
      },
    };
  }

  const penalty = (targetTricks - declaringTricks) * 50;
  return {
    made: false,
    targetTricks,
    declaringTricks,
    trickPts: 0,
    bonus: 0,
    penalty,
    teamScores: {
      ns: defendingTeam === 'ns' ? penalty : -penalty,
      ew: defendingTeam === 'ew' ? penalty : -penalty,
    },
  };
}

const err = (code: string): ApplyResult<MiniBridgeState, MiniBridgeEvent> => ({
  ok: false,
  code,
  messageKey: `mini-bridge.err.${code}`,
});

function setup(
  rulesetId: string,
  options: unknown,
  seatCount: number,
  seed: Uint8Array,
  _seats?: SeatInit[],
): MiniBridgeState {
  if (rulesetId !== RULESET_SINGLE) {
    throw new Error(`unknown ruleset ${rulesetId}`);
  }
  if (seatCount !== 4) {
    throw new Error(`bad seat count ${seatCount} for ${rulesetId}`);
  }
  optionsSchema.parse(options ?? {});

  const rng = makeRng(rngStateFromSeed(seed));
  const { deck } = shuffleDeck(createStandardDeck(), rng);
  const { hands: dealt } = dealHands(deck, 4, 13);
  const hands = dealt.map((h) => sortCards(h, { primary: 'suit', suitOrder: 'taiwan', rankOrder: 'aceHigh' }));

  const hcp: [number, number, number, number] = [
    handHcp(hands[0]!),
    handHcp(hands[1]!),
    handHcp(hands[2]!),
    handHcp(hands[3]!),
  ];
  const teamHcp = {
    ns: hcp[0] + hcp[2],
    ew: hcp[1] + hcp[3],
  };

  // 同隊總點平手由 NS 方任莊家方；隊內同點由較小座位任莊家
  const declaringTeam: BridgeTeam = teamHcp.ns >= teamHcp.ew ? 'ns' : 'ew';
  const [seatA, seatB] = declaringTeam === 'ns' ? [0, 2] : [1, 3];
  const declarer = hcp[seatA]! >= hcp[seatB]! ? seatA : seatB;
  const dummy = declarer === seatA ? seatB : seatA;

  return {
    hands,
    hcp,
    teamHcp,
    declaringTeam,
    declarer,
    dummy,
    phase: 'contract',
    contract: null,
    dummyRevealed: false,
    turnSeat: declarer,
    trickNumber: 0,
    currentTrick: null,
    lastTrick: null,
    tricksWon: { ns: 0, ew: 0 },
    done: false,
  };
}

function pending(s: MiniBridgeState): Pending[] {
  if (s.done) return [];
  if (s.phase === 'contract') {
    return [{ seat: s.declarer, kind: 'contract', timeoutClass: 'decision' }];
  }
  // 輪到明手時由莊家代打明手牌張
  const isDummyTurn = s.turnSeat === s.dummy;
  return [
    {
      seat: isDummyTurn ? s.declarer : s.turnSeat,
      kind: isDummyTurn ? 'play-dummy' : 'play',
      timeoutClass: 'turn',
    },
  ];
}

function apply(
  prev: MiniBridgeState,
  seat: SeatId,
  cmd: MiniBridgeCmd,
): ApplyResult<MiniBridgeState, MiniBridgeEvent> {
  if (prev.done) return err('game-over');
  if (!commandSchema.safeParse(cmd).success) return err('bad-command');

  const s = structuredClone(prev);
  const events: MiniBridgeEvent[] = [];

  if (s.phase === 'contract') {
    if (seat !== s.declarer) return err('not-pending');
    if (cmd.t !== 'declare') return err('illegal');

    const targetTricks = computeTargetTricks(cmd.trump, cmd.level);
    const openingLeader = nextSeat(s.declarer, 4, 'cw');
    s.contract = { trump: cmd.trump, level: cmd.level, targetTricks };
    s.phase = 'play';
    s.turnSeat = openingLeader;
    s.currentTrick = createTrick(openingLeader);
    events.push({
      t: 'declared',
      seat: s.declarer,
      trump: cmd.trump,
      level: cmd.level,
      targetTricks,
      openingLeader,
    });
    return { ok: true, state: s, events };
  }

  const activeSeat = s.turnSeat;
  const expectedActor = activeSeat === s.dummy ? s.declarer : activeSeat;
  if (seat !== expectedActor) return err('not-pending');
  if (cmd.t !== 'play') return err('illegal');

  const hand = s.hands[activeSeat]!;
  if (!hand.includes(cmd.card)) return err('illegal');
  const legalCards = legalFollowSuitCards(hand, s.currentTrick!.leadSuit);
  if (!legalCards.includes(cmd.card)) return err('illegal');

  hand.splice(hand.indexOf(cmd.card), 1);
  s.currentTrick = playToTrick(s.currentTrick!, activeSeat, cmd.card);
  events.push({
    t: 'played',
    seat: activeSeat,
    actor: seat,
    card: cmd.card,
    trickNumber: s.trickNumber,
  });

  // 首攻落地後立即公開明手手牌
  if (!s.dummyRevealed) {
    s.dummyRevealed = true;
    events.push({ t: 'dummy-revealed', dummy: s.dummy });
  }

  if (isTrickComplete(s.currentTrick, 4)) {
    const trumpSuit = s.contract!.trump === 'NT' ? null : s.contract!.trump;
    const winnerPlay = resolveTrickWinner(s.currentTrick.plays, { trumpSuit, rankOrder: 'aceHigh' });
    const winnerTeam = teamOf(winnerPlay.seat);
    s.tricksWon[winnerTeam] += 1;
    s.lastTrick = {
      trickNumber: s.trickNumber,
      plays: [...s.currentTrick.plays],
      winner: winnerPlay.seat,
      winnerTeam,
    };
    events.push({
      t: 'trick-won',
      trickNumber: s.trickNumber,
      winner: winnerPlay.seat,
      winnerTeam,
      plays: [...s.currentTrick.plays],
    });

    if (s.trickNumber + 1 >= 13) {
      s.done = true;
      s.phase = 'done';
      s.currentTrick = null;
      const scoreRes = computeBridgeScore(
        s.contract!.trump,
        s.contract!.level,
        s.declaringTeam,
        s.tricksWon[s.declaringTeam],
      );
      events.push({
        t: 'ended',
        declaringTeam: s.declaringTeam,
        tricksWon: { ...s.tricksWon },
        targetTricks: scoreRes.targetTricks,
        made: scoreRes.made,
        teamScores: scoreRes.teamScores,
      });
    } else {
      s.trickNumber += 1;
      s.turnSeat = winnerPlay.seat;
      s.currentTrick = createTrick(winnerPlay.seat);
    }
  } else {
    s.turnSeat = nextSeat(s.turnSeat, 4, 'cw');
  }

  return { ok: true, state: s, events };
}

function view(s: MiniBridgeState, viewer: Viewer): MiniBridgeView {
  const seat = viewer.kind === 'seat' ? viewer.seat : null;
  const publicHandSeats = s.dummyRevealed ? [s.dummy] : [];
  const zones = projectTableView({ hands: s.hands }, viewer, { publicHandSeats });
  const pendingSeat = s.done
    ? null
    : s.phase === 'contract'
      ? s.declarer
      : s.turnSeat === s.dummy
        ? s.declarer
        : s.turnSeat;

  return {
    seat,
    hcp: [...s.hcp] as [number, number, number, number],
    teamHcp: { ...s.teamHcp },
    declaringTeam: s.declaringTeam,
    declarer: s.declarer,
    dummy: s.dummy,
    phase: s.phase,
    contract: s.contract ? { ...s.contract } : null,
    dummyRevealed: s.dummyRevealed,
    turnSeat: s.turnSeat,
    pendingSeat,
    trickNumber: s.trickNumber,
    currentTrick: s.currentTrick
      ? { leadSeat: s.currentTrick.leadSeat, leadSuit: s.currentTrick.leadSuit, plays: s.currentTrick.plays.map((p) => ({ ...p })) }
      : null,
    lastTrick: s.lastTrick
      ? { ...s.lastTrick, plays: s.lastTrick.plays.map((p) => ({ ...p })) }
      : null,
    tricksWon: { ...s.tricksWon },
    hand: zones.hand,
    hands: zones.hands,
    handCounts: zones.handCounts,
    revealedHands: zones.revealedHands,
    done: s.done,
  };
}

function redact(e: MiniBridgeEvent, _viewer: Viewer): MiniBridgeEvent {
  return e;
}

function legal(v: MiniBridgeView, seat: SeatId): MiniBridgeCmd[] {
  if (v.done || v.seat !== seat) return [];
  if (v.phase === 'contract') {
    if (seat !== v.declarer) return [];
    const cmds: MiniBridgeCmd[] = [];
    for (const level of CONTRACT_LEVELS) {
      for (const trump of TRUMP_SUITS) {
        cmds.push({ t: 'declare', trump, level });
      }
    }
    return cmds;
  }

  const expectedActor = v.turnSeat === v.dummy ? v.declarer : v.turnSeat;
  if (seat !== expectedActor) return [];

  // 輪到明手時從已公開的明手手牌計算合法牌張
  const activeHand =
    v.turnSeat === v.dummy
      ? (v.revealedHands[v.dummy] ?? [])
      : (v.hand ?? []);
  const cards = legalFollowSuitCards(activeHand, v.currentTrick?.leadSuit ?? null);
  return cards.map((card) => ({ t: 'play', card }));
}

function onTimeout(s: MiniBridgeState, _p: Pending): MiniBridgeCmd {
  if (s.phase === 'contract') {
    return { t: 'declare', trump: 'NT', level: 'part' };
  }
  const activeHand = s.hands[s.turnSeat]!;
  const cards = legalFollowSuitCards(activeHand, s.currentTrick?.leadSuit ?? null);
  return { t: 'play', card: cards[0]! };
}

function outcome(s: MiniBridgeState): Outcome | null {
  if (!s.done || !s.contract) return null;
  const scoreRes = computeBridgeScore(
    s.contract.trump,
    s.contract.level,
    s.declaringTeam,
    s.tricksWon[s.declaringTeam],
  );
  const stats: Record<SeatId, Record<string, string | number>> = {};
  for (let seat = 0; seat < 4; seat++) {
    const team = teamOf(seat);
    stats[seat] = {
      tricks: s.tricksWon[team],
      score: scoreRes.teamScores[team],
    };
  }
  return rankOutcomeByScore({
    scores: [scoreRes.teamScores.ns, scoreRes.teamScores.ew, scoreRes.teamScores.ns, scoreRes.teamScores.ew],
    teams: ['ns', 'ew', 'ns', 'ew'],
    teamAggregation: 'first',
    mode: 'high',
    summaryKey: scoreRes.made ? 'mini-bridge.end.made' : 'mini-bridge.end.defeated',
    stats,
  }).outcome;
}

function hiddenFacts(s: MiniBridgeState): HiddenFact[] {
  const publicHandSeats = s.dummyRevealed ? [s.dummy] : [];
  return collectZoneHiddenFacts({ hands: s.hands }, { publicHandSeats });
}

export const miniBridge: GameModule<MiniBridgeState, MiniBridgeCmd, MiniBridgeView, MiniBridgeEvent> & {
  legal(v: MiniBridgeView, seat: SeatId): MiniBridgeCmd[];
} = {
  id: 'mini-bridge',
  rulesVersion: RULES_VERSION,
  rulesets: RULESETS,
  statKeys: [
    { key: 'tricks', kind: 'number', labelKey: 'mini-bridge.stat.tricks' },
    { key: 'score', kind: 'number', labelKey: 'mini-bridge.stat.score' },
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
