import { makeRng, rngStateFromSeed, seedFromString } from '@platform/game-sdk';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CARD_RANKS_ACE_HIGH,
  CARD_RANKS_BIG_TWO,
  SUIT_ORDER_HK,
  SUIT_ORDER_TAIWAN,
  cardFaceOf,
  cardIdSchema,
  cardRankOf,
  cardSuitOf,
  compareCards,
  compareRanks,
  compareSuits,
  createStandardDeck,
  dealHands,
  drawFromBack,
  drawFromDeck,
  isValidCardId,
  parseCardId,
  rankValue,
  recycleDiscard,
  shuffleDeck,
  sortCards,
  suitValue,
} from './deck';

describe('deck（標準撲克牌組、排序規則與確定性洗發抽）', () => {
  it('[CARDKIT-01] 單副 52 張、含大小王 54 張與雙副 104 張撲克牌皆具全域唯一實體識別符', () => {
    const d52 = createStandardDeck();
    const d54 = createStandardDeck({ jokers: true });
    const d104 = createStandardDeck({ decks: 2 });
    const d108 = createStandardDeck({ decks: 2, jokers: true });

    expect(d52).toHaveLength(52);
    expect(new Set(d52).size).toBe(52);
    expect(d52).toContain('C3');
    expect(d52).toContain('S10');
    expect(d52).toContain('SA');
    expect(d52).not.toContain('JK1');

    expect(d54).toHaveLength(54);
    expect(new Set(d54).size).toBe(54);
    expect(d54).toContain('JK1');
    expect(d54).toContain('JK2');

    expect(d104).toHaveLength(104);
    expect(new Set(d104).size).toBe(104);
    expect(d104).toContain('0:S2');
    expect(d104).toContain('1:S2');
    expect(cardFaceOf('0:S2')).toBe('S2');
    expect(cardFaceOf('1:S2')).toBe('S2');
    expect(parseCardId('1:H10')).toEqual({
      id: '1:H10',
      face: 'H10',
      deckIndex: 1,
      suit: 'H',
      rank: '10',
      joker: null,
      isJoker: false,
    });

    expect(d108).toHaveLength(108);
    expect(new Set(d108).size).toBe(108);
    expect(parseCardId('0:JK2')).toEqual({
      id: '0:JK2',
      face: 'JK2',
      deckIndex: 0,
      suit: null,
      rank: null,
      joker: 'JK2',
      isJoker: true,
    });

    for (const id of [...d54, ...d108]) {
      expect(isValidCardId(id)).toBe(true);
      expect(cardIdSchema.safeParse(id).success).toBe(true);
    }
    expect(isValidCardId('X9')).toBe(false);
    expect(isValidCardId('S1')).toBe(false);
    expect(isValidCardId('JK3')).toBe(false);
    expect(cardIdSchema.safeParse('invalid').success).toBe(false);
  });

  it('[CARDKIT-01] 切換 A 最大／2 最大點數序與台灣／香港花色序比較牌面大小', () => {
    expect(CARD_RANKS_ACE_HIGH[0]).toBe('2');
    expect(CARD_RANKS_ACE_HIGH[12]).toBe('A');
    expect(CARD_RANKS_BIG_TWO[0]).toBe('3');
    expect(CARD_RANKS_BIG_TWO[12]).toBe('2');
    expect(SUIT_ORDER_TAIWAN).toEqual(['C', 'D', 'H', 'S']);
    expect(SUIT_ORDER_HK).toEqual(['D', 'C', 'H', 'S']);

    // 點數序：aceHigh 中 A > 2；bigTwo 中 2 > A
    expect(compareRanks('A', '2', 'aceHigh')).toBeGreaterThan(0);
    expect(compareRanks('2', 'A', 'bigTwo')).toBeGreaterThan(0);
    expect(compareCards('SA', 'C2', { rankOrder: 'aceHigh' })).toBeGreaterThan(0);
    expect(compareCards('C2', 'SA', { rankOrder: 'bigTwo' })).toBeGreaterThan(0);

    // 花色序：台灣 ♣ < ♦；香港 ♦ < ♣
    expect(compareSuits('C', 'D', 'taiwan')).toBeLessThan(0);
    expect(compareSuits('D', 'C', 'hk')).toBeLessThan(0);
    expect(compareCards('C3', 'D3', { rankOrder: 'bigTwo', suitOrder: 'taiwan' })).toBeLessThan(0);
    expect(compareCards('C3', 'D3', { rankOrder: 'bigTwo', suitOrder: 'hk' })).toBeGreaterThan(0);

    // sortCards 不修改原陣列
    const sample = ['C2', 'SA', 'D3', 'C3'] as const;
    const snap = [...sample];
    expect(sortCards(sample, { rankOrder: 'aceHigh', suitOrder: 'taiwan' })).toEqual(['C2', 'C3', 'D3', 'SA']);
    expect(sortCards(sample, { rankOrder: 'bigTwo', suitOrder: 'taiwan' })).toEqual(['C3', 'D3', 'SA', 'C2']);
    expect(sortCards(sample, { rankOrder: 'bigTwo', suitOrder: 'hk' })).toEqual(['D3', 'C3', 'SA', 'C2']);
    expect(sample).toEqual(snap);

    // 大小王高於標準牌，紅王大於黑王
    expect(compareCards('JK1', 'S2', { rankOrder: 'bigTwo' })).toBeGreaterThan(0);
    expect(compareCards('JK2', 'JK1')).toBeGreaterThan(0);
    expect(rankValue('A', 'aceHigh')).toBe(12);
    expect(suitValue('S', 'taiwan')).toBe(3);
    expect(cardSuitOf('JK1')).toBeNull();
    expect(cardRankOf('JK1')).toBeNull();
  });

  it('[CARDKIT-01b] 相同種子產生完全一致的洗牌、發牌、牌首抽牌、牌尾補牌與棄牌回收，且不修改原輸入', () => {
    const base = createStandardDeck();
    const baseCopy = [...base];
    const seedState = rngStateFromSeed(seedFromString('cardkit-seed-01b'));
    const frozenSeedState = Object.freeze({ s: Object.freeze([...seedState.s]) as unknown as [number, number, number, number] });

    const runOnce = () => {
      const s1 = shuffleDeck(base, frozenSeedState);
      const dealt = dealHands(s1.deck, 4, 10);
      const front = drawFromDeck(dealt.deck, 3);
      const back = drawFromBack(front.deck, 2);
      const discard = [...front.drawn, ...back.drawn];
      const recycled = recycleDiscard(back.deck, discard, s1.rng, { keepTop: 1 });
      return { s1, dealt, front, back, recycled };
    };

    const a = runOnce();
    const b = runOnce();

    expect(a).toEqual(b);
    expect(base).toEqual(baseCopy);
    expect(a.dealt.hands.map((h) => h.length)).toEqual([10, 10, 10, 10]);
    expect(a.front.drawn).toEqual(a.dealt.deck.slice(0, 3));
    expect(a.back.drawn).toEqual([a.front.deck[a.front.deck.length - 1], a.front.deck[a.front.deck.length - 2]]);
    expect(a.recycled.discard).toEqual([a.back.drawn[1]]);
    expect(a.recycled.deck).toHaveLength(a.back.deck.length + 4);

    // 亦支援直接傳入 Rng 物件，並與 RngState 產出一致
    const rngObj = makeRng(rngStateFromSeed(seedFromString('cardkit-seed-01b')));
    const fromRng = shuffleDeck(base, rngObj);
    expect(fromRng.deck).toEqual(a.s1.deck);
    expect(fromRng.rng).toEqual(a.s1.rng);

    // 不平均發牌（如莊家多 1 張）
    const uneven = dealHands(a.s1.deck, 4, [14, 13, 13, 12]);
    expect(uneven.hands.map((h) => h.length)).toEqual([14, 13, 13, 12]);
    expect(uneven.deck).toHaveLength(0);
  });

  it('[CARDKIT-01b] fast-check 屬性測試：任意種子下洗牌為雙射排列、抽牌守恆、排序具全序性', () => {
    const base = createStandardDeck();
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 32 }), fc.integer({ min: 1, max: 10 }), fc.integer({ min: 1, max: 10 }), (seedStr, frontN, backN) => {
        const initState = rngStateFromSeed(seedFromString(seedStr));
        const r1 = shuffleDeck(base, initState);
        const r2 = shuffleDeck(base, initState);
        expect(r1.deck).toEqual(r2.deck);
        expect(r1.deck).toHaveLength(52);
        expect(new Set(r1.deck)).toEqual(new Set(base));

        const front = drawFromDeck(r1.deck, frontN);
        const back = drawFromBack(front.deck, backN);
        expect(front.drawn.length + back.drawn.length + back.deck.length).toBe(52);
        expect(new Set([...front.drawn, ...back.drawn, ...back.deck]).size).toBe(52);

        const rec = recycleDiscard(back.deck, [...front.drawn, ...back.drawn], r1.rng);
        expect(rec.discard).toEqual([]);
        expect(rec.deck).toHaveLength(52);
        expect(new Set(rec.deck)).toEqual(new Set(base));
      }),
      { numRuns: 50 },
    );
  });
});
