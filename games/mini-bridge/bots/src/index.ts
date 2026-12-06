import {
  CARD_RANKS_ACE_HIGH,
  CARD_SUITS,
  cardRankOf,
  cardSuitOf,
  createBotProvider,
  fallbackLegal,
  foldBotEvents,
  rankValue,
  resolveTrickWinner,
  scoreAndPick,
  type CardId,
  type CardSuit,
} from '@platform/card-game-kit';
import type { BotInput, BotLevel, BotPolicy, BotProvider, SeatId } from '@platform/game-sdk';
import {
  cardHcp,
  teamOf,
  type ContractLevel,
  type MiniBridgeCmd,
  type MiniBridgeEvent,
  type MiniBridgeView,
  type TrumpSuit,
} from '@mini-bridge/rules';

type Input = BotInput<MiniBridgeView, MiniBridgeCmd, MiniBridgeEvent>;

interface SuitStats {
  count: number;
  hcp: number;
  cards: CardId[];
}

function analyzeSuits(hand: readonly CardId[]): Record<CardSuit, SuitStats> {
  const stats: Record<CardSuit, SuitStats> = {
    S: { count: 0, hcp: 0, cards: [] },
    H: { count: 0, hcp: 0, cards: [] },
    D: { count: 0, hcp: 0, cards: [] },
    C: { count: 0, hcp: 0, cards: [] },
  };
  for (const card of hand) {
    const suit = cardSuitOf(card);
    if (!suit) continue;
    stats[suit].count += 1;
    stats[suit].hcp += cardHcp(card);
    stats[suit].cards.push(card);
  }
  return stats;
}

function isBalancedHand(stats: Record<CardSuit, SuitStats>): boolean {
  const lengths = CARD_SUITS.map((s) => stats[s].count);
  const minLen = Math.min(...lengths);
  const doubletons = lengths.filter((len) => len === 2).length;
  return minLen >= 2 && doubletons <= 1;
}

function decideContract(
  view: MiniBridgeView,
  legal: readonly MiniBridgeCmd[],
  preferNoTrumpGame: boolean,
): MiniBridgeCmd {
  const hand = view.hand ?? [];
  const stats = analyzeSuits(hand);
  const balanced = isBalancedHand(stats);
  const hasFiveMajor = stats.S.count >= 5 || stats.H.count >= 5;
  const teamHcp = view.teamHcp[view.declaringTeam];

  let trump: TrumpSuit;
  if (balanced && (!hasFiveMajor || (preferNoTrumpGame && teamHcp >= 25 && stats.S.count < 6 && stats.H.count < 6))) {
    trump = 'NT';
  } else {
    const suitPriority: readonly CardSuit[] = ['S', 'H', 'D', 'C'];
    trump = suitPriority.reduce((best, suit) => {
      const score = (s: CardSuit) =>
        stats[s].count * 20 + stats[s].hcp + (s === 'S' || s === 'H' ? 4 : 0);
      return score(suit) > score(best) ? suit : best;
    }, 'S' as CardSuit);
  }

  const gameThreshold = trump === 'D' || trump === 'C' ? 28 : 25;
  const level: ContractLevel = teamHcp >= gameThreshold ? 'game' : 'part';
  const target = legal.find((c) => c.t === 'declare' && c.trump === trump && c.level === level);
  return fallbackLegal(legal, { t: 'declare', trump: 'NT', level: 'part' }, target);
}

function rankVal(card: CardId): number {
  const r = cardRankOf(card);
  return r ? rankValue(r, 'aceHigh') : 0;
}

function activeHandOf(view: MiniBridgeView): readonly CardId[] {
  return view.turnSeat === view.dummy ? (view.revealedHands[view.dummy] ?? []) : (view.hand ?? []);
}

interface FoldedKnowledge {
  seenCards: Set<CardId>;
  voidSuits: Record<SeatId, Set<CardSuit>>;
}

function foldBridgeEvents(events: readonly MiniBridgeEvent[] | undefined): FoldedKnowledge {
  const initial: {
    seenCards: Set<CardId>;
    voidSuits: Record<SeatId, Set<CardSuit>>;
    trickNum: number;
    leadSuit: CardSuit | null;
  } = {
    seenCards: new Set<CardId>(),
    voidSuits: { 0: new Set(), 1: new Set(), 2: new Set(), 3: new Set() },
    trickNum: -1,
    leadSuit: null,
  };

  const folded = foldBotEvents(events, initial, (acc, ev) => {
    if (ev.t === 'played') {
      acc.seenCards.add(ev.card);
      const suit = cardSuitOf(ev.card);
      if (ev.trickNumber !== acc.trickNum) {
        acc.trickNum = ev.trickNumber;
        acc.leadSuit = suit;
      } else if (acc.leadSuit && suit && suit !== acc.leadSuit) {
        acc.voidSuits[ev.seat]?.add(acc.leadSuit);
      }
    } else if (ev.t === 'trick-won') {
      acc.leadSuit = null;
    }
    return acc;
  });

  return { seenCards: folded.seenCards, voidSuits: folded.voidSuits };
}

function isBossCard(card: CardId, knownCards: ReadonlySet<CardId>): boolean {
  const suit = cardSuitOf(card);
  if (!suit) return false;
  const rv = rankVal(card);
  for (let i = rv + 1; i < CARD_RANKS_ACE_HIGH.length; i++) {
    const higherId = `${suit}${CARD_RANKS_ACE_HIGH[i]!}`;
    if (!knownCards.has(higherId)) return false;
  }
  return true;
}

/** 找出同門中連張的最低代表張（例如手中有 K, Q 且都能勝出時選 Q） */
function lowestTouchingEquivalent(card: CardId, handSet: ReadonlySet<string>): CardId {
  const suit = cardSuitOf(card);
  if (!suit) return card;
  let rv = rankVal(card);
  let lowest = card;
  while (rv > 0) {
    const prevId = `${suit}${CARD_RANKS_ACE_HIGH[rv - 1]!}`;
    if (!handSet.has(prevId)) break;
    lowest = prevId;
    rv -= 1;
  }
  return lowest;
}

const easy: BotPolicy<MiniBridgeView, MiniBridgeCmd, MiniBridgeEvent> = {
  level: 'easy',
  decide: ({ legal, rng }) => rng.pick(legal),
};

const normal: BotPolicy<MiniBridgeView, MiniBridgeCmd, MiniBridgeEvent> = {
  level: 'normal',
  decide: ({ view, legal, rng }: Input) => {
    if (view.phase === 'contract') {
      return decideContract(view, legal, false);
    }

    const activeSeat = view.turnSeat;
    const activeTeam = teamOf(activeSeat);
    const hand = activeHandOf(view);
    const stats = analyzeSuits(hand);
    const trumpSuit = view.contract?.trump === 'NT' ? null : (view.contract?.trump ?? null);
    const plays = view.currentTrick?.plays ?? [];
    const leadSuit = view.currentTrick?.leadSuit ?? null;

    const scoreCard = (cmd: MiniBridgeCmd): number => {
      if (cmd.t !== 'play') return -Infinity;
      const card = cmd.card;
      const suit = cardSuitOf(card)!;
      const rv = rankVal(card);
      const isTrump = trumpSuit !== null && suit === trumpSuit;

      if (plays.length === 0) {
        // 領出：有強王牌且為莊家方先清王，否則優先長門低張或頂 A
        const drawTrumpBonus =
          activeTeam === view.declaringTeam && isTrump && stats[suit].count >= 4 && rv >= 11 ? 300 : 0;
        const aceLeadBonus = !isTrump && rv === 12 ? 200 : 0;
        const trumpPenalty = isTrump && drawTrumpBonus === 0 ? -150 : 0;
        return drawTrumpBonus + aceLeadBonus + trumpPenalty + stats[suit].count * 20 - rv;
      }

      const currentWinner = resolveTrickWinner(plays, { trumpSuit, rankOrder: 'aceHigh' });
      const partnerWinning = teamOf(currentWinner.seat) === activeTeam;
      if (partnerWinning) {
        return -rv - (isTrump ? 100 : 0);
      }

      const wouldWin =
        resolveTrickWinner([...plays, { seat: activeSeat, card }], { trumpSuit, rankOrder: 'aceHigh' }).seat ===
        activeSeat;
      if (wouldWin) {
        const ruffPenalty = isTrump && suit !== leadSuit ? 100 : 0;
        return 1000 - rv - ruffPenalty;
      }
      return -rv - (isTrump ? 100 : 0);
    };

    return fallbackLegal(legal, legal[0]!, scoreAndPick(legal, scoreCard, rng));
  },
};

const hard: BotPolicy<MiniBridgeView, MiniBridgeCmd, MiniBridgeEvent> = {
  level: 'hard',
  decide: ({ view, legal, rng, events }: Input) => {
    if (view.phase === 'contract') {
      return decideContract(view, legal, true);
    }

    const activeSeat = view.turnSeat;
    const activeTeam = teamOf(activeSeat);
    const hand = activeHandOf(view);
    const handSet = new Set(hand);
    const stats = analyzeSuits(hand);
    const trumpSuit = view.contract?.trump === 'NT' ? null : (view.contract?.trump ?? null);
    const plays = view.currentTrick?.plays ?? [];
    const leadSuit = view.currentTrick?.leadSuit ?? null;

    const { seenCards, voidSuits } = foldBridgeEvents(events);
    const knownCards = new Set<string>([
      ...seenCards,
      ...(view.hand ?? []),
      ...(view.revealedHands[view.dummy] ?? []),
    ]);

    let unseenTrumps = 0;
    if (trumpSuit) {
      for (const r of CARD_RANKS_ACE_HIGH) {
        if (!knownCards.has(`${trumpSuit}${r}`)) unseenTrumps += 1;
      }
    }

    const opponents: SeatId[] = [0, 1, 2, 3].filter((s) => teamOf(s) !== activeTeam);
    const opponentVoidIn = (suit: CardSuit) => opponents.some((opp) => voidSuits[opp]?.has(suit));

    const pos = plays.length;

    const scoreCard = (cmd: MiniBridgeCmd): number => {
      if (cmd.t !== 'play') return -Infinity;
      const card = cmd.card;
      const suit = cardSuitOf(card)!;
      const rv = rankVal(card);
      const isTrump = trumpSuit !== null && suit === trumpSuit;
      const boss = isBossCard(card, knownCards);

      // 領出（第 1 家）
      if (pos === 0) {
        if (activeTeam === view.declaringTeam && isTrump && unseenTrumps > 0 && boss) {
          return 2500 + rv;
        }
        if (!isTrump && boss && (!trumpSuit || !opponentVoidIn(suit))) {
          return 1800 + rv;
        }
        if (isTrump) {
          return 100 - rv;
        }
        // 連張大牌由頂張領出，否則從長門領小牌
        const hasLowerTouching = rv > 0 && handSet.has(`${suit}${CARD_RANKS_ACE_HIGH[rv - 1]!}`);
        if (rv >= 9 && hasLowerTouching) {
          return 1100 + stats[suit].count * 20 + rv;
        }
        return 600 + stats[suit].count * 20 - rv;
      }

      const currentWinner = resolveTrickWinner(plays, { trumpSuit, rankOrder: 'aceHigh' });
      const partnerWinning = teamOf(currentWinner.seat) === activeTeam;
      const wouldWin =
        resolveTrickWinner([...plays, { seat: activeSeat, card }], { trumpSuit, rankOrder: 'aceHigh' }).seat ===
        activeSeat;

      // 第 2 家出小（2nd-hand-low）
      if (pos === 1) {
        const ledRank = rankVal(plays[0]!.card);
        const isFollow = suit === leadSuit;
        if (isFollow) {
          // 僅在首家出 J/Q/K 等花牌時用緊鄰更大牌蓋過，否則一律出小
          if (ledRank >= 9 && ledRank <= 11 && rv === ledRank + 1 && !boss) {
            return 800 - rv;
          }
          return 500 - rv;
        }
        // 缺門時保留王牌控場，除非用小王牌吃掉對手高機率贏張
        if (isTrump && rv <= 5 && isBossCard(plays[0]!.card, knownCards)) {
          return 600 - rv;
        }
        return 300 - rv - (isTrump ? 200 : 0);
      }

      // 第 3 家出大（3rd-hand-high）
      if (pos === 2) {
        if (partnerWinning && (isBossCard(currentWinner.card, knownCards) || (isTrump && currentWinner.seat === plays[0]!.seat))) {
          return -rv - (isTrump ? 100 : 0);
        }
        if (wouldWin) {
          const isFollow = suit === leadSuit;
          if (isFollow) {
            // 優先選擇連張中最低的贏張（例如 KQ 選 Q）
            const bestPlayableRank = Math.max(
              ...legal
                .filter((c): c is { t: 'play'; card: string } => c.t === 'play' && cardSuitOf(c.card) === leadSuit)
                .map((c) => rankVal(c.card)),
            );
            const topCard = `${suit}${CARD_RANKS_ACE_HIGH[bestPlayableRank]!}`;
            const cheapestEqual = lowestTouchingEquivalent(topCard, handSet);
            if (card === cheapestEqual) return 1500;
            return 1000 + rv;
          }
          // 缺門王吃時選最小王牌
          return 800 - rv;
        }
        return -rv - (isTrump ? 100 : 0);
      }

      // 第 4 家：搭檔已贏則墊最小牌，否則用最小贏張
      if (partnerWinning) {
        return -rv - (isTrump ? 100 : 0);
      }
      if (wouldWin) {
        const ruffPenalty = isTrump && suit !== leadSuit ? 100 : 0;
        return 1200 - rv - ruffPenalty;
      }
      return -rv - (isTrump ? 100 : 0);
    };

    return fallbackLegal(legal, legal[0]!, scoreAndPick(legal, scoreCard, rng));
  },
};

export const POLICIES: Record<BotLevel, BotPolicy<MiniBridgeView, MiniBridgeCmd, MiniBridgeEvent>> = {
  easy,
  normal,
  hard,
};

export const miniBridgeBots: BotProvider<MiniBridgeView, MiniBridgeCmd, MiniBridgeEvent> = createBotProvider(
  'mini-bridge',
  POLICIES,
);
