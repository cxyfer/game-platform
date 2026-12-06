import {
  CARD_RANKS_BIG_TWO,
  CARD_SUITS,
  parseCardId,
  rankValue,
  sortCards,
  suitValue,
  type CardId,
  type CardRank,
  type CardSuit,
} from '@platform/card-game-kit';
import type { BigTwoCombo, ComboKind, SuitOrder } from './types';

interface StraightDef {
  readonly ranks: readonly CardRank[];
  readonly strength: number;
  readonly keyRank: CardRank;
  readonly signature: string;
}

/**
 * 大老二精準 10 組連續順子序列（嚴格依 design.md §5.1 由弱至強排序）：
 * A-2-3-4-5 < 3-4-5-6-7 < ... < 10-J-Q-K-A < 2-3-4-5-6
 * 不包含 J-Q-K-A-2、Q-K-A-2-3、K-A-2-3-4 等跨頭尾序列。
 */
const RAW_STRAIGHTS: readonly { ranks: readonly CardRank[]; keyRank: CardRank }[] = [
  { ranks: ['A', '2', '3', '4', '5'], keyRank: '5' },
  { ranks: ['3', '4', '5', '6', '7'], keyRank: '7' },
  { ranks: ['4', '5', '6', '7', '8'], keyRank: '8' },
  { ranks: ['5', '6', '7', '8', '9'], keyRank: '9' },
  { ranks: ['6', '7', '8', '9', '10'], keyRank: '10' },
  { ranks: ['7', '8', '9', '10', 'J'], keyRank: 'J' },
  { ranks: ['8', '9', '10', 'J', 'Q'], keyRank: 'Q' },
  { ranks: ['9', '10', 'J', 'Q', 'K'], keyRank: 'K' },
  { ranks: ['10', 'J', 'Q', 'K', 'A'], keyRank: 'A' },
  { ranks: ['2', '3', '4', '5', '6'], keyRank: '2' },
];

function rankSetSignature(ranks: readonly CardRank[]): string {
  return ranks
    .map((r) => rankValue(r, 'bigTwo'))
    .sort((a, b) => a - b)
    .join(',');
}

export const STRAIGHT_DEFS: readonly StraightDef[] = RAW_STRAIGHTS.map((entry, strength) => ({
  ranks: entry.ranks,
  strength,
  keyRank: entry.keyRank,
  signature: rankSetSignature(entry.ranks),
}));

const STRAIGHT_BY_SIGNATURE = new Map<string, StraightDef>(
  STRAIGHT_DEFS.map((d) => [d.signature, d]),
);

const FIVE_CARD_RANK: Readonly<Record<'straight' | 'flush' | 'fullHouse' | 'fourOfAKind' | 'straightFlush', number>> = {
  straight: 0,
  flush: 1,
  fullHouse: 2,
  fourOfAKind: 3,
  straightFlush: 4,
};

export function isMonsterKind(kind: ComboKind): boolean {
  return kind === 'fourOfAKind' || kind === 'straightFlush';
}

export function isMonsterCombo(combo: BigTwoCombo | ComboKind): boolean {
  return isMonsterKind(typeof combo === 'string' ? combo : combo.kind);
}

export function isFiveCardKind(kind: ComboKind): kind is 'straight' | 'flush' | 'fullHouse' | 'fourOfAKind' | 'straightFlush' {
  return kind !== 'single' && kind !== 'pair';
}

function encodeFlushRanks(ranksDesc: readonly number[]): number {
  let acc = 0;
  for (const r of ranksDesc) {
    acc = acc * 13 + r;
  }
  return acc;
}

/**
 * 判定一組牌是否為大老二合法牌型（單張、對子、五張牌型），並回傳正規化排序與比較鍵。
 * 不合法時回傳 null（例如三張、四張、跨頭尾順子、重複牌張）。
 */
export function classifyCombo(cards: readonly CardId[], suitOrder: SuitOrder): BigTwoCombo | null {
  const len = cards.length;
  if (len !== 1 && len !== 2 && len !== 5) return null;

  // 禁止重複實體牌張
  if (new Set(cards).size !== len) return null;

  let sorted: CardId[];
  try {
    sorted = sortCards(cards, { rankOrder: 'bigTwo', suitOrder });
  } catch {
    return null;
  }

  const parsed = sorted.map((id) => parseCardId(id));
  if (parsed.some((p) => p.isJoker || p.suit === null || p.rank === null || p.deckIndex !== 0)) {
    return null;
  }

  if (len === 1) {
    const p = parsed[0]!;
    return {
      kind: 'single',
      cards: sorted,
      primaryValue: rankValue(p.rank!, 'bigTwo'),
      secondaryValue: suitValue(p.suit!, suitOrder),
    };
  }

  if (len === 2) {
    const [a, b] = parsed;
    if (a!.rank !== b!.rank) return null;
    return {
      kind: 'pair',
      cards: sorted,
      primaryValue: rankValue(a!.rank!, 'bigTwo'),
      secondaryValue: Math.max(suitValue(a!.suit!, suitOrder), suitValue(b!.suit!, suitOrder)),
    };
  }

  // 五張牌型判定
  const rankCounts = new Map<CardRank, number>();
  for (const p of parsed) {
    rankCounts.set(p.rank!, (rankCounts.get(p.rank!) ?? 0) + 1);
  }

  const firstSuit = parsed[0]!.suit!;
  const isFlush = parsed.every((p) => p.suit === firstSuit);
  const straightDef =
    rankCounts.size === 5
      ? STRAIGHT_BY_SIGNATURE.get(rankSetSignature(parsed.map((p) => p.rank!)))
      : undefined;

  if (isFlush && straightDef) {
    return {
      kind: 'straightFlush',
      cards: sorted,
      primaryValue: straightDef.strength,
      secondaryValue: suitValue(firstSuit, suitOrder),
    };
  }

  // 鐵支帶單（4 + 1）
  let quadRank: CardRank | null = null;
  let tripleRank: CardRank | null = null;
  let pairRank: CardRank | null = null;
  for (const [rank, count] of rankCounts) {
    if (count === 4) quadRank = rank;
    else if (count === 3) tripleRank = rank;
    else if (count === 2) pairRank = rank;
  }

  if (quadRank !== null) {
    return {
      kind: 'fourOfAKind',
      cards: sorted,
      primaryValue: rankValue(quadRank, 'bigTwo'),
      secondaryValue: 0,
    };
  }

  // 葫蘆（3 + 2）
  if (tripleRank !== null && pairRank !== null) {
    return {
      kind: 'fullHouse',
      cards: sorted,
      primaryValue: rankValue(tripleRank, 'bigTwo'),
      secondaryValue: 0,
    };
  }

  // 同花（非同花順）
  if (isFlush) {
    const ranksDesc = parsed
      .map((p) => rankValue(p.rank!, 'bigTwo'))
      .sort((a, b) => b - a);
    return {
      kind: 'flush',
      cards: sorted,
      primaryValue: encodeFlushRanks(ranksDesc),
      secondaryValue: suitValue(firstSuit, suitOrder),
    };
  }

  // 順子（非同花）
  if (straightDef) {
    const keyCard = parsed.find((p) => p.rank === straightDef.keyRank)!;
    return {
      kind: 'straight',
      cards: sorted,
      primaryValue: straightDef.strength,
      secondaryValue: suitValue(keyCard.suit!, suitOrder),
    };
  }

  return null;
}

/** 比較兩個同類別牌型（回傳正數表示 a > b，負數表示 a < b，0 表示相等） */
export function compareSameKindCombos(a: BigTwoCombo, b: BigTwoCombo): number {
  if (a.primaryValue !== b.primaryValue) return a.primaryValue - b.primaryValue;
  return a.secondaryValue - b.secondaryValue;
}

/**
 * 判斷 `candidate` 是否能壓制桌面 `target`：
 * - 自由領出（`target === null`）：任何合法牌型皆可；
 * - 怪物牌型（鐵支帶單、同花順）可跨牌型壓制任意非怪物牌型；
 * - 怪物間：同花順 > 鐵支帶單，同種怪物依點數／順子與花色比較；
 * - 非怪物不可壓制怪物；單張對單張、對子對對子、五張非怪物依 順子 < 同花 < 葫蘆 比較。
 */
export function canBeatCombo(
  candidate: BigTwoCombo,
  target: BigTwoCombo | null,
  _suitOrder?: SuitOrder,
): boolean {
  if (target === null) return true;

  const candMonster = isMonsterKind(candidate.kind);
  const targetMonster = isMonsterKind(target.kind);

  if (candMonster) {
    if (!targetMonster) return true;
    if (candidate.kind !== target.kind) {
      return candidate.kind === 'straightFlush';
    }
    return compareSameKindCombos(candidate, target) > 0;
  }

  if (targetMonster) return false;

  if (candidate.kind === 'single' || candidate.kind === 'pair') {
    if (candidate.kind !== target.kind) return false;
    return compareSameKindCombos(candidate, target) > 0;
  }

  // candidate 為五張非怪物（straight / flush / fullHouse）
  if (!isFiveCardKind(target.kind)) return false;
  const candTier = FIVE_CARD_RANK[candidate.kind];
  const targetTier = FIVE_CARD_RANK[target.kind];
  if (candTier !== targetTier) return candTier > targetTier;
  return compareSameKindCombos(candidate, target) > 0;
}

/** 依花色／點數分組剪枝生成手牌中所有可合法打出的牌型 */
export function findLegalCombos(
  hand: readonly CardId[],
  target: BigTwoCombo | null,
  suitOrder: SuitOrder,
  mustIncludeCard: CardId | null,
): BigTwoCombo[] {
  if (hand.length === 0) return [];
  if (mustIncludeCard !== null && !hand.includes(mustIncludeCard)) return [];

  const sortedHand = sortCards(hand, { rankOrder: 'bigTwo', suitOrder });

  // 按點數與花色預先分組，避免暴力列舉 C(13, 5)
  const byRank = new Map<CardRank, CardId[]>();
  const bySuit = new Map<CardSuit, CardId[]>();
  for (const r of CARD_RANKS_BIG_TWO) byRank.set(r, []);
  for (const s of CARD_SUITS) bySuit.set(s, []);

  for (const card of sortedHand) {
    const p = parseCardId(card);
    if (p.rank && p.suit) {
      byRank.get(p.rank)!.push(card);
      bySuit.get(p.suit)!.push(card);
    }
  }

  const out: BigTwoCombo[] = [];
  const pushIfLegal = (cards: readonly CardId[]) => {
    if (mustIncludeCard !== null && !cards.includes(mustIncludeCard)) return;
    const combo = classifyCombo(cards, suitOrder);
    if (!combo) return;
    if (canBeatCombo(combo, target, suitOrder)) {
      out.push(combo);
    }
  };

  const wantSingle = target === null || target.kind === 'single';
  const wantPair = target === null || target.kind === 'pair';
  const wantStraight = target === null || target.kind === 'straight';
  const wantFlush =
    target === null || target.kind === 'straight' || target.kind === 'flush';
  const wantFullHouse =
    target === null ||
    target.kind === 'straight' ||
    target.kind === 'flush' ||
    target.kind === 'fullHouse';
  const wantFourOfAKind = target === null || target.kind !== 'straightFlush';
  const wantStraightFlush = true;

  // 1. 單張
  if (wantSingle) {
    for (const card of sortedHand) {
      pushIfLegal([card]);
    }
  }

  // 2. 對子
  if (wantPair) {
    for (const cards of byRank.values()) {
      for (let i = 0; i < cards.length; i++) {
        for (let j = i + 1; j < cards.length; j++) {
          pushIfLegal([cards[i]!, cards[j]!]);
        }
      }
    }
  }

  if (sortedHand.length >= 5) {
    // 3. 順子與同花順（枚舉精準 10 組順子序列）
    if (wantStraight || wantStraightFlush) {
      for (const def of STRAIGHT_DEFS) {
        const buckets = def.ranks.map((r) => byRank.get(r)!);
        if (buckets.some((b) => b.length === 0)) continue;
        for (const c0 of buckets[0]!) {
          const s0 = parseCardId(c0).suit!;
          for (const c1 of buckets[1]!) {
            for (const c2 of buckets[2]!) {
              for (const c3 of buckets[3]!) {
                for (const c4 of buckets[4]!) {
                  const allSameSuit =
                    parseCardId(c1).suit === s0 &&
                    parseCardId(c2).suit === s0 &&
                    parseCardId(c3).suit === s0 &&
                    parseCardId(c4).suit === s0;
                  if (allSameSuit) {
                    if (wantStraightFlush) pushIfLegal([c0, c1, c2, c3, c4]);
                  } else if (wantStraight) {
                    pushIfLegal([c0, c1, c2, c3, c4]);
                  }
                }
              }
            }
          }
        }
      }
    }

    // 4. 非同花順之同花
    if (wantFlush) {
      for (const suitCards of bySuit.values()) {
        const n = suitCards.length;
        if (n < 5) continue;
        for (let a = 0; a < n - 4; a++) {
          for (let b = a + 1; b < n - 3; b++) {
            for (let c = b + 1; c < n - 2; c++) {
              for (let d = c + 1; d < n - 1; d++) {
                for (let e = d + 1; e < n; e++) {
                  const five = [
                    suitCards[a]!,
                    suitCards[b]!,
                    suitCards[c]!,
                    suitCards[d]!,
                    suitCards[e]!,
                  ];
                  if (mustIncludeCard !== null && !five.includes(mustIncludeCard)) continue;
                  const combo = classifyCombo(five, suitOrder);
                  // 跳過同花順（已於第 3 步產出）
                  if (combo && combo.kind === 'flush' && canBeatCombo(combo, target, suitOrder)) {
                    out.push(combo);
                  }
                }
              }
            }
          }
        }
      }
    }

    // 5. 葫蘆（3 + 2）
    if (wantFullHouse) {
      const tripleGroups: { rank: CardRank; triples: CardId[][] }[] = [];
      const pairGroups: { rank: CardRank; pairs: CardId[][] }[] = [];

      for (const [rank, cards] of byRank) {
        if (cards.length >= 3) {
          const triples: CardId[][] = [];
          for (let i = 0; i < cards.length; i++) {
            for (let j = i + 1; j < cards.length; j++) {
              for (let k = j + 1; k < cards.length; k++) {
                triples.push([cards[i]!, cards[j]!, cards[k]!]);
              }
            }
          }
          tripleGroups.push({ rank, triples });
        }
        if (cards.length >= 2) {
          const pairs: CardId[][] = [];
          for (let i = 0; i < cards.length; i++) {
            for (let j = i + 1; j < cards.length; j++) {
              pairs.push([cards[i]!, cards[j]!]);
            }
          }
          pairGroups.push({ rank, pairs });
        }
      }

      for (const tg of tripleGroups) {
        for (const pg of pairGroups) {
          if (tg.rank === pg.rank) continue;
          for (const t of tg.triples) {
            for (const p of pg.pairs) {
              pushIfLegal([...t, ...p]);
            }
          }
        }
      }
    }

    // 6. 鐵支帶單（4 + 1）
    if (wantFourOfAKind) {
      for (const cards of byRank.values()) {
        if (cards.length !== 4) continue;
        const quadSet = new Set(cards);
        for (const kicker of sortedHand) {
          if (quadSet.has(kicker)) continue;
          pushIfLegal([...cards, kicker]);
        }
      }
    }
  }

  return out;
}
