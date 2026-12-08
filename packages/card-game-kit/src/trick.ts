import type { SeatId } from '@platform/game-sdk';
import {
  cardRankOf,
  cardSuitOf,
  rankValue,
  type CardId,
  type CardRank,
  type CardSuit,
  type RankOrderName,
} from './deck';

export interface TrickPlay {
  seat: SeatId;
  card: CardId;
}

export interface TrickState {
  leadSeat: SeatId;
  leadSuit: CardSuit | null;
  plays: TrickPlay[];
}

export interface ResolveTrickOptions {
  /** 王牌花色；無王（NT）傳入 `null` 或省略 */
  trumpSuit?: CardSuit | null;
  /** 點數大小序；預設 `'aceHigh'`（`2..A`） */
  rankOrder?: RankOrderName | readonly CardRank[];
}

export function createTrick(leadSeat: SeatId): TrickState {
  return { leadSeat, leadSuit: null, plays: [] };
}

/** 記錄本墩一次出牌（首出自動決定領出花色），不修改原狀態 */
export function playToTrick(trick: TrickState, seat: SeatId, card: CardId): TrickState {
  const leadSuit = trick.plays.length === 0 ? cardSuitOf(card) : trick.leadSuit;
  return {
    leadSeat: trick.leadSeat,
    leadSuit,
    plays: [...trick.plays, { seat, card }],
  };
}

export function isTrickComplete(trick: TrickState, expectedPlays: number): boolean {
  return trick.plays.length >= expectedPlays;
}

/**
 * 吃墩制跟花合法性篩選：
 * - 自由領出（`leadSuit === null`）時，手牌全部合法；
 * - 持有領出花色時，僅能打出該花色牌張；
 * - 缺門（無領出花色）時，手牌全部合法。
 */
export function legalFollowSuitCards(hand: readonly CardId[], leadSuit: CardSuit | null): CardId[] {
  if (leadSuit === null) return [...hand];
  const matching = hand.filter((card) => cardSuitOf(card) === leadSuit);
  return matching.length > 0 ? matching : [...hand];
}

/**
 * 結算單墩贏家：
 * 王牌花色 > 領出花色 > 其餘花色（墊牌永不勝出）；同花色依點數序取最大者。
 */
export function resolveTrickWinner(
  plays: readonly TrickPlay[],
  options?: ResolveTrickOptions,
): TrickPlay {
  if (plays.length === 0) {
    throw new Error('resolveTrickWinner: plays cannot be empty');
  }
  const trumpSuit = options?.trumpSuit ?? null;
  const rankOrder = options?.rankOrder ?? 'aceHigh';
  const leadSuit = cardSuitOf(plays[0]!.card);

  let winner = plays[0]!;
  let winnerTier = cardTier(winner.card, leadSuit, trumpSuit);
  let winnerRank = trickRankValue(winner.card, rankOrder);

  for (let i = 1; i < plays.length; i++) {
    const play = plays[i]!;
    const tier = cardTier(play.card, leadSuit, trumpSuit);
    if (tier < winnerTier) continue;
    const rank = trickRankValue(play.card, rankOrder);
    if (tier > winnerTier || rank > winnerRank) {
      winner = play;
      winnerTier = tier;
      winnerRank = rank;
    }
  }

  return winner;
}

function cardTier(card: CardId, leadSuit: CardSuit | null, trumpSuit: CardSuit | null): number {
  const suit = cardSuitOf(card);
  if (trumpSuit !== null && suit === trumpSuit) return 2;
  if (leadSuit !== null && suit === leadSuit) return 1;
  return 0;
}

function trickRankValue(card: CardId, rankOrder: RankOrderName | readonly CardRank[]): number {
  const rank = cardRankOf(card);
  return rank === null ? -1 : rankValue(rank, rankOrder);
}
