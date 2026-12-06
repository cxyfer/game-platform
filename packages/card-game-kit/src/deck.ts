import { makeRng, type Rng, type RngState } from '@platform/game-sdk';
import { z } from 'zod';

/** 標準撲克花色（梅花、方塊、紅心、黑桃） */
export type CardSuit = 'C' | 'D' | 'H' | 'S';

/** 標準撲克點數 */
export type CardRank = '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K' | 'A';

/** 大小王面值：JK1 為小王（黑王）、JK2 為大王（紅王） */
export type JokerFace = 'JK1' | 'JK2';

export type StandardCardFace = `${CardSuit}${CardRank}`;
export type CardFace = StandardCardFace | JokerFace;

/**
 * 全域唯一撲克實體識別符：
 * - 單副牌：`C2`..`SA`、選用 `JK1`/`JK2`
 * - 多副牌：`<deckIndex>:<face>`（例如 `0:S2`、`1:S2`）
 */
export type CardId = string;

export interface ParsedCard {
  id: CardId;
  face: CardFace;
  deckIndex: number;
  suit: CardSuit | null;
  rank: CardRank | null;
  joker: JokerFace | null;
  isJoker: boolean;
}

export const CARD_SUITS: readonly CardSuit[] = ['C', 'D', 'H', 'S'] as const;

/** 標準吃墩／橋牌點數序：2 最小、A 最大 */
export const CARD_RANKS_ACE_HIGH: readonly CardRank[] = [
  '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A',
] as const;

/** 大老二點數序：3 最小、2 最大 */
export const CARD_RANKS_BIG_TWO: readonly CardRank[] = [
  '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2',
] as const;

/** 台灣花色序：♣ < ♦ < ♥ < ♠ */
export const SUIT_ORDER_TAIWAN: readonly CardSuit[] = ['C', 'D', 'H', 'S'] as const;

/** 香港花色序：♦ < ♣ < ♥ < ♠ */
export const SUIT_ORDER_HK: readonly CardSuit[] = ['D', 'C', 'H', 'S'] as const;

export const RANK_ORDER_PRESETS = {
  aceHigh: CARD_RANKS_ACE_HIGH,
  bigTwo: CARD_RANKS_BIG_TWO,
} as const;

export const SUIT_ORDER_PRESETS = {
  taiwan: SUIT_ORDER_TAIWAN,
  hk: SUIT_ORDER_HK,
} as const;

export type RankOrderName = keyof typeof RANK_ORDER_PRESETS;
export type SuitOrderName = keyof typeof SUIT_ORDER_PRESETS;

export interface CardCompareOptions {
  rankOrder?: RankOrderName | readonly CardRank[];
  suitOrder?: SuitOrderName | readonly CardSuit[];
  /** 先比點數（預設）或先比花色 */
  primary?: 'rank' | 'suit';
}

export interface CreateStandardDeckOptions {
  /** 是否包含大小王（JK1/JK2）；預設 false（52 張） */
  jokers?: boolean;
  /** 牌副數；大於 1 時自動加上 `<deckIndex>:` 前綴確保實體唯一（預設 1） */
  decks?: number;
}

/** 確定性亂數來源：支援直接傳入 SDK 的 `Rng` 或不可變 `RngState` */
export type RngSource = Rng | RngState;

const CARD_ID_RE = /^(?:(\d+):)?(?:([CDHS])(10|[2-9JQKA])|(JK[12]))$/;

/** 驗證撲克實體識別符格式 */
export const cardIdSchema: z.ZodType<CardId> = z.string().regex(CARD_ID_RE, 'Invalid playing card ID');

export function isValidCardId(id: string): boolean {
  return CARD_ID_RE.test(id);
}

/** 解析撲克實體識別符（支援單副與多副前綴） */
export function parseCardId(id: CardId): ParsedCard {
  const m = CARD_ID_RE.exec(id);
  if (!m) throw new Error(`Invalid card ID: ${id}`);
  const deckIndex = m[1] !== undefined ? Number(m[1]) : 0;
  if (m[4]) {
    const joker = m[4] as JokerFace;
    return {
      id,
      face: joker,
      deckIndex,
      suit: null,
      rank: null,
      joker,
      isJoker: true,
    };
  }
  const suit = m[2] as CardSuit;
  const rank = m[3] as CardRank;
  return {
    id,
    face: `${suit}${rank}` as StandardCardFace,
    deckIndex,
    suit,
    rank,
    joker: null,
    isJoker: false,
  };
}

export function cardFaceOf(id: CardId): CardFace {
  return parseCardId(id).face;
}

export function cardSuitOf(id: CardId): CardSuit | null {
  return parseCardId(id).suit;
}

export function cardRankOf(id: CardId): CardRank | null {
  return parseCardId(id).rank;
}

function resolveRankOrder(order?: RankOrderName | readonly CardRank[]): readonly CardRank[] {
  if (!order) return CARD_RANKS_ACE_HIGH;
  return typeof order === 'string' ? RANK_ORDER_PRESETS[order] : order;
}

function resolveSuitOrder(order?: SuitOrderName | readonly CardSuit[]): readonly CardSuit[] {
  if (!order) return SUIT_ORDER_TAIWAN;
  return typeof order === 'string' ? SUIT_ORDER_PRESETS[order] : order;
}

export function rankValue(rank: CardRank, order?: RankOrderName | readonly CardRank[]): number {
  const idx = resolveRankOrder(order).indexOf(rank);
  if (idx < 0) throw new Error(`Rank ${rank} not found in order`);
  return idx;
}

export function suitValue(suit: CardSuit, order?: SuitOrderName | readonly CardSuit[]): number {
  const idx = resolveSuitOrder(order).indexOf(suit);
  if (idx < 0) throw new Error(`Suit ${suit} not found in order`);
  return idx;
}

export function compareRanks(a: CardRank, b: CardRank, order?: RankOrderName | readonly CardRank[]): number {
  return rankValue(a, order) - rankValue(b, order);
}

export function compareSuits(a: CardSuit, b: CardSuit, order?: SuitOrderName | readonly CardSuit[]): number {
  return suitValue(a, order) - suitValue(b, order);
}

/** 比較兩張撲克牌大小（大小王高於標準牌，JK2 > JK1；多副同面牌以牌副序號保持穩定全序） */
export function compareCards(a: CardId, b: CardId, options?: CardCompareOptions): number {
  const pa = parseCardId(a);
  const pb = parseCardId(b);
  if (pa.isJoker || pb.isJoker) {
    if (pa.isJoker && pb.isJoker) {
      const diff = (pa.joker === 'JK2' ? 1 : 0) - (pb.joker === 'JK2' ? 1 : 0);
      return diff !== 0 ? diff : pa.deckIndex - pb.deckIndex;
    }
    return pa.isJoker ? 1 : -1;
  }
  const rankOrder = resolveRankOrder(options?.rankOrder);
  const suitOrder = resolveSuitOrder(options?.suitOrder);
  const rankDiff = rankValue(pa.rank!, rankOrder) - rankValue(pb.rank!, rankOrder);
  const suitDiff = suitValue(pa.suit!, suitOrder) - suitValue(pb.suit!, suitOrder);
  const primaryDiff = options?.primary === 'suit' ? suitDiff : rankDiff;
  if (primaryDiff !== 0) return primaryDiff;
  const secondaryDiff = options?.primary === 'suit' ? rankDiff : suitDiff;
  if (secondaryDiff !== 0) return secondaryDiff;
  return pa.deckIndex - pb.deckIndex;
}

/** 回傳排序後的新牌張陣列，不修改原輸入 */
export function sortCards(cards: readonly CardId[], options?: CardCompareOptions): CardId[] {
  return [...cards].sort((a, b) => compareCards(a, b, options));
}

/** 建立標準撲克牌組（預設 52 張；支援大小王與多副唯一實體識別符） */
export function createStandardDeck(options?: CreateStandardDeckOptions): CardId[] {
  const decks = options?.decks ?? 1;
  const jokers = options?.jokers ?? false;
  if (!Number.isInteger(decks) || decks < 1) {
    throw new Error(`createStandardDeck: decks must be a positive integer, got ${decks}`);
  }
  const out: CardId[] = [];
  for (let d = 0; d < decks; d++) {
    const prefix = decks > 1 ? `${d}:` : '';
    for (const suit of CARD_SUITS) {
      for (const rank of CARD_RANKS_ACE_HIGH) {
        out.push(`${prefix}${suit}${rank}`);
      }
    }
    if (jokers) {
      out.push(`${prefix}JK1`, `${prefix}JK2`);
    }
  }
  return out;
}

/** 複製一份可安全修改的 RngState */
export function cloneRngState(state: RngState): RngState {
  return { s: [state.s[0], state.s[1], state.s[2], state.s[3]] };
}

function isRngHandle(source: RngSource): source is Rng {
  return typeof (source as Rng).shuffle === 'function' && 'state' in source;
}

/** 純函式確定性洗牌：不修改輸入陣列，亦不修改凍結的 RngState */
export function shuffleDeck<T>(deck: readonly T[], rngSource: RngSource): { deck: T[]; rng: RngState } {
  if (isRngHandle(rngSource)) {
    const shuffled = rngSource.shuffle(deck);
    return { deck: shuffled, rng: cloneRngState(rngSource.state) };
  }
  const nextState = cloneRngState(rngSource);
  const rng = makeRng(nextState);
  const shuffled = rng.shuffle(deck);
  return { deck: shuffled, rng: nextState };
}

export interface DealHandsOptions {
  /** 是否依序輪發（預設 true）；false 則依序連續切段 */
  roundRobin?: boolean;
}

/** 由牌堆前端發牌給各座位，不修改原牌堆 */
export function dealHands<T>(
  deck: readonly T[],
  seatCount: number,
  cardsPerSeat: number | readonly number[],
  options?: DealHandsOptions,
): { hands: T[][]; deck: T[] } {
  if (!Number.isInteger(seatCount) || seatCount < 1) {
    throw new Error(`dealHands: seatCount must be >= 1, got ${seatCount}`);
  }
  const targets =
    typeof cardsPerSeat === 'number'
      ? Array.from({ length: seatCount }, () => cardsPerSeat)
      : [...cardsPerSeat];
  if (targets.length !== seatCount) {
    throw new Error(`dealHands: cardsPerSeat length (${targets.length}) must match seatCount (${seatCount})`);
  }
  let total = 0;
  for (const n of targets) {
    if (!Number.isInteger(n) || n < 0) {
      throw new Error(`dealHands: invalid card count ${n}`);
    }
    total += n;
  }
  if (deck.length < total) {
    throw new Error(`dealHands: deck has ${deck.length} cards, need ${total}`);
  }

  const hands: T[][] = Array.from({ length: seatCount }, () => []);
  const roundRobin = options?.roundRobin ?? true;
  let cursor = 0;

  if (roundRobin) {
    const maxRounds = Math.max(0, ...targets);
    for (let r = 0; r < maxRounds; r++) {
      for (let s = 0; s < seatCount; s++) {
        if (r < targets[s]!) {
          hands[s]!.push(deck[cursor++]!);
        }
      }
    }
  } else {
    for (let s = 0; s < seatCount; s++) {
      const n = targets[s]!;
      hands[s] = deck.slice(cursor, cursor + n);
      cursor += n;
    }
  }

  return { hands, deck: deck.slice(cursor) };
}

/** 從牌堆前端抽牌，不修改原輸入 */
export function drawFromDeck<T>(deck: readonly T[], count = 1): { drawn: T[]; deck: T[] } {
  if (!Number.isInteger(count) || count < 0) {
    throw new Error(`drawFromDeck: count must be a non-negative integer, got ${count}`);
  }
  const n = Math.min(count, deck.length);
  return {
    drawn: deck.slice(0, n),
    deck: deck.slice(n),
  };
}

/**
 * 從牌堆尾端補牌（例如麻將槓牌嶺上補張），不修改原輸入。
 * 抽多張時依序由最尾端逐張彈出，與連續呼叫 `drawFromBack(deck, 1)` 順序一致。
 */
export function drawFromBack<T>(deck: readonly T[], count = 1): { drawn: T[]; deck: T[] } {
  if (!Number.isInteger(count) || count < 0) {
    throw new Error(`drawFromBack: count must be a non-negative integer, got ${count}`);
  }
  const n = Math.min(count, deck.length);
  const drawn: T[] = [];
  for (let i = 0; i < n; i++) {
    drawn.push(deck[deck.length - 1 - i]!);
  }
  return {
    drawn,
    deck: deck.slice(0, deck.length - n),
  };
}

export interface RecycleDiscardOptions {
  /** 保留於棄牌堆最上方的張數（預設 0） */
  keepTop?: number;
}

/** 將棄牌堆回收重洗並接於剩餘牌堆尾端，不修改原輸入 */
export function recycleDiscard<T>(
  deck: readonly T[],
  discard: readonly T[],
  rngSource: RngSource,
  options?: RecycleDiscardOptions,
): { deck: T[]; discard: T[]; rng: RngState } {
  const keepTop = options?.keepTop ?? 0;
  if (!Number.isInteger(keepTop) || keepTop < 0) {
    throw new Error(`recycleDiscard: keepTop must be a non-negative integer, got ${keepTop}`);
  }
  const split = Math.max(0, discard.length - keepTop);
  const toShuffle = discard.slice(0, split);
  const kept = discard.slice(split);
  const { deck: shuffled, rng } = shuffleDeck(toShuffle, rngSource);
  return {
    deck: [...deck, ...shuffled],
    discard: kept,
    rng,
  };
}
