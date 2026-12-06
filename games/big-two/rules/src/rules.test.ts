import { OMNISCIENT, SPECTATOR, seatViewer } from '@platform/game-sdk';
import { checkRedaction, runScenario, seedBytes } from '@platform/game-sdk/testing';
import { verifyCardGameModule } from '@platform/card-game-kit/testing';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CLASSIC_RULESET_ID,
  bigTwo,
  calculateSettlement,
  canBeatCombo,
  classifyCombo,
  findLegalCombos,
  isMonsterCombo,
  type BigTwoState,
  type SuitOrder,
} from './index';

const BASE_SPEC = {
  rulesetId: CLASSIC_RULESET_ID,
  seatCount: 4,
  seed: seedBytes(42),
};

describe('大老二規則：牌型判定、花色選項、開局與怪物牌型壓制', () => {
  it('[CARDKIT-09] 梅花 3 首出規則：拒絕不含 C3 的首出、接受含 C3 牌型，連續三家過牌後清空桌面並歸還自由領出權', () => {
    const prepare = (s: BigTwoState): BigTwoState => {
      const next = structuredClone(s);
      next.hands[0] = ['C3', 'D3', 'H5', 'S7', 'C9', 'DJ', 'HQ', 'SK', 'CA', 'D2', 'H2', 'S2', 'C4'];
      next.hands[1] = ['D4', 'H4', 'S4', 'C5', 'D5', 'S5', 'C6', 'D6', 'H6', 'S6', 'C7', 'D7', 'H7'];
      next.hands[2] = ['C8', 'D8', 'H8', 'S8', 'D9', 'H9', 'S9', 'C10', 'D10', 'H10', 'S10', 'CJ', 'HJ'];
      next.hands[3] = ['SJ', 'CQ', 'DQ', 'SQ', 'CK', 'DK', 'HK', 'DA', 'HA', 'SA', 'C2', 'S3', 'H3'];
      next.climbing = {
        leadSeat: 0,
        lastPlaySeat: null,
        currentCombo: null,
        passedSeats: [],
        turnSeat: 0,
      };
      next.isOpeningPlay = true;
      return next;
    };

    const run = runScenario(bigTwo, {
      ...BASE_SPEC,
      prepare,
      steps: [
        // 自由領出禁止過牌
        { seat: 0, cmd: { t: 'pass' }, expect: { code: 'cannot-pass-lead' } },
        // 開局啟用 mustStartClubThree 時拒絕不含 C3 的合法牌型
        { seat: 0, cmd: { t: 'play', cards: ['D3'] }, expect: { code: 'must-include-c3' } },
        // 接受含 C3 的對子
        { seat: 0, cmd: { t: 'play', cards: ['C3', 'D3'] } },
        // 其餘三家依序過牌
        { seat: 1, cmd: { t: 'pass' } },
        { seat: 2, cmd: { t: 'pass' } },
        { seat: 3, cmd: { t: 'pass' } },
      ],
    });

    expect(run.state.climbing.currentCombo).toBeNull();
    expect(run.state.climbing.passedSeats).toEqual([]);
    expect(run.state.climbing.turnSeat).toBe(0);
    expect(run.state.climbing.leadSeat).toBe(0);
    expect(run.state.isOpeningPlay).toBe(false);
    expect(run.all.some((e) => e.t === 'trickCleared' && e.leadSeat === 0)).toBe(true);

    // 歸還自由領出權後可任意領出不含 C3 的牌型，且仍禁止過牌
    expect(bigTwo.apply(run.state, 0, { t: 'pass' }).ok).toBe(false);
    const nextLead = bigTwo.apply(run.state, 0, { t: 'play', cards: ['H5'] });
    expect(nextLead.ok).toBe(true);
  });

  it('[CARDKIT-09] 關閉 mustStartClubThree 時由座位 0 自由領出且不強制包含 C3', () => {
    const s = bigTwo.setup(CLASSIC_RULESET_ID, { mustStartClubThree: false }, 4, seedBytes(9));
    expect(s.climbing.turnSeat).toBe(0);
    expect(s.climbing.leadSeat).toBe(0);
    expect(s.isOpeningPlay).toBe(false);
    const nonC3 = s.hands[0]!.find((c) => c !== 'C3')!;
    const res = bigTwo.apply(s, 0, { t: 'play', cards: [nonC3] });
    expect(res.ok).toBe(true);
  });

  it('[CARDKIT-09] 台灣與香港花色排序選項差異（單張、對子、順子、同花）', () => {
    const c5Tw = classifyCombo(['C5'], 'taiwan')!;
    const d5Tw = classifyCombo(['D5'], 'taiwan')!;
    expect(canBeatCombo(d5Tw, c5Tw, 'taiwan')).toBe(true);
    expect(canBeatCombo(c5Tw, d5Tw, 'taiwan')).toBe(false);

    const c5Hk = classifyCombo(['C5'], 'hk')!;
    const d5Hk = classifyCombo(['D5'], 'hk')!;
    expect(canBeatCombo(d5Hk, c5Hk, 'hk')).toBe(false);
    expect(canBeatCombo(c5Hk, d5Hk, 'hk')).toBe(true);

    // 實際對局驗證
    const makePairState = (suitOrder: SuitOrder): BigTwoState => {
      const s = bigTwo.setup(CLASSIC_RULESET_ID, { suitOrder, mustStartClubThree: false }, 4, seedBytes(3));
      const next = structuredClone(s);
      next.hands[0] = ['C8', 'S9'];
      next.hands[1] = ['D8', 'H9'];
      next.hands[2] = ['H8', 'C9'];
      next.hands[3] = ['S8', 'D9'];
      return next;
    };

    const tw = runScenario(bigTwo, {
      ...BASE_SPEC,
      options: { suitOrder: 'taiwan', mustStartClubThree: false },
      prepare: () => makePairState('taiwan'),
      steps: [
        { seat: 0, cmd: { t: 'play', cards: ['C8'] } },
        { seat: 1, cmd: { t: 'play', cards: ['D8'] } },
      ],
    });
    expect(tw.state.climbing.lastPlaySeat).toBe(1);

    runScenario(bigTwo, {
      ...BASE_SPEC,
      options: { suitOrder: 'hk', mustStartClubThree: false },
      prepare: () => makePairState('hk'),
      steps: [
        { seat: 0, cmd: { t: 'play', cards: ['C8'] } },
        { seat: 1, cmd: { t: 'play', cards: ['D8'] }, expect: { code: 'weak-combo' } },
      ],
    });
  });

  it('[CARDKIT-09] 精準 10 組順子序列大小序、同序列關鍵牌花色比較，並禁止跨頭尾順子與三條單出', () => {
    // 禁止三條與 4 張單出
    expect(classifyCombo(['C5', 'D5', 'H5'], 'taiwan')).toBeNull();
    expect(classifyCombo(['C5', 'D5', 'H5', 'S5'], 'taiwan')).toBeNull();

    // 禁止跨頭尾順子：J-Q-K-A-2、Q-K-A-2-3、K-A-2-3-4
    expect(classifyCombo(['CJ', 'DQ', 'HK', 'SA', 'C2'], 'taiwan')).toBeNull();
    expect(classifyCombo(['CQ', 'DK', 'HA', 'S2', 'C3'], 'taiwan')).toBeNull();
    expect(classifyCombo(['CK', 'DA', 'H2', 'S3', 'C4'], 'taiwan')).toBeNull();

    // 10 組順子由弱到強排列：A-2-3-4-5 < 3-4-5-6-7 < ... < 10-J-Q-K-A < 2-3-4-5-6
    const orderedStraights = [
      ['CA', 'D2', 'H3', 'S4', 'C5'], // A-2-3-4-5 (最弱)
      ['C3', 'D4', 'H5', 'S6', 'C7'],
      ['C4', 'D5', 'H6', 'S7', 'C8'],
      ['C5', 'D6', 'H7', 'S8', 'C9'],
      ['C6', 'D7', 'H8', 'S9', 'C10'],
      ['C7', 'D8', 'H9', 'S10', 'CJ'],
      ['C8', 'D9', 'H10', 'SJ', 'CQ'],
      ['C9', 'D10', 'HJ', 'SQ', 'CK'],
      ['C10', 'DJ', 'HQ', 'SK', 'CA'],
      ['C2', 'D3', 'H4', 'S5', 'C6'], // 2-3-4-5-6 (最強)
    ];

    const combos = orderedStraights.map((cards) => classifyCombo(cards, 'taiwan')!);
    for (const c of combos) {
      expect(c).not.toBeNull();
      expect(c.kind).toBe('straight');
    }
    for (let i = 0; i < combos.length - 1; i++) {
      expect(canBeatCombo(combos[i + 1]!, combos[i]!, 'taiwan')).toBe(true);
      expect(canBeatCombo(combos[i]!, combos[i + 1]!, 'taiwan')).toBe(false);
    }

    // 同序列關鍵牌比花色：2-3-4-5-6 比 2 的花色；A-2-3-4-5 比 5 的花色
    const s23456Club2 = classifyCombo(['C2', 'S3', 'S4', 'S5', 'S6'], 'taiwan')!;
    const s23456Spade2 = classifyCombo(['S2', 'C3', 'D4', 'H5', 'C6'], 'taiwan')!;
    expect(canBeatCombo(s23456Spade2, s23456Club2, 'taiwan')).toBe(true);
    expect(canBeatCombo(s23456Club2, s23456Spade2, 'taiwan')).toBe(false);

    const sA2345Club5 = classifyCombo(['SA', 'S2', 'S3', 'S4', 'C5'], 'taiwan')!;
    const sA2345Heart5 = classifyCombo(['CA', 'C2', 'C3', 'C4', 'H5'], 'taiwan')!;
    expect(canBeatCombo(sA2345Heart5, sA2345Club5, 'taiwan')).toBe(true);
    expect(canBeatCombo(sA2345Club5, sA2345Heart5, 'taiwan')).toBe(false);
  });

  it('[CARDKIT-09] 五張牌型階層（順子 < 同花 < 葫蘆 < 鐵支帶單 < 同花順）與各牌型細部比大小', () => {
    const straight = classifyCombo(['C2', 'D3', 'H4', 'S5', 'C6'], 'taiwan')!;
    const flushLow = classifyCombo(['C3', 'C5', 'C7', 'C9', 'CJ'], 'taiwan')!;
    const flushHighRank = classifyCombo(['D3', 'D5', 'D7', 'D9', 'DQ'], 'taiwan')!;
    const flushSameRanksHigherSuit = classifyCombo(['S3', 'S5', 'S7', 'S9', 'SJ'], 'taiwan')!;
    const fullHouseLow = classifyCombo(['C3', 'D3', 'H3', 'SA', 'HA'], 'taiwan')!;
    const fullHouseHigh = classifyCombo(['C4', 'D4', 'H4', 'C3', 'S3'], 'taiwan')!;
    const quadLow = classifyCombo(['C4', 'D4', 'H4', 'S4', 'S2'], 'taiwan')!;
    const quadHigh = classifyCombo(['C9', 'D9', 'H9', 'S9', 'C3'], 'taiwan')!;
    const sfLow = classifyCombo(['CA', 'C2', 'C3', 'C4', 'C5'], 'taiwan')!;
    const sfHigh = classifyCombo(['S2', 'S3', 'S4', 'S5', 'S6'], 'taiwan')!;

    expect(flushLow.kind).toBe('flush');
    expect(fullHouseLow.kind).toBe('fullHouse');
    expect(quadLow.kind).toBe('fourOfAKind');
    expect(sfLow.kind).toBe('straightFlush');

    expect(canBeatCombo(flushLow, straight, 'taiwan')).toBe(true);
    expect(canBeatCombo(flushHighRank, flushLow, 'taiwan')).toBe(true);
    expect(canBeatCombo(flushSameRanksHigherSuit, flushLow, 'taiwan')).toBe(true);
    expect(canBeatCombo(fullHouseLow, flushHighRank, 'taiwan')).toBe(true);
    expect(canBeatCombo(fullHouseHigh, fullHouseLow, 'taiwan')).toBe(true);
    expect(canBeatCombo(quadLow, fullHouseHigh, 'taiwan')).toBe(true);
    expect(canBeatCombo(quadHigh, quadLow, 'taiwan')).toBe(true);
    expect(canBeatCombo(sfLow, quadHigh, 'taiwan')).toBe(true);
    expect(canBeatCombo(sfHigh, sfLow, 'taiwan')).toBe(true);
  });

  it('[CARDKIT-09] 鐵支跨牌型壓制單張 2／對子／葫蘆，且同花順壓制鐵支、較大鐵支壓制較小鐵支、葫蘆無法壓制鐵支', () => {
    const prepare = (s: BigTwoState): BigTwoState => {
      const next = structuredClone(s);
      next.hands[0] = ['S2', 'C3'];
      next.hands[1] = ['C7', 'D7', 'H7', 'S7', 'C4', 'D4'];
      next.hands[2] = ['C9', 'D9', 'H9', 'S9', 'H5', 'S5', 'C5', 'D5', 'C6', 'D6'];
      next.hands[3] = ['H10', 'HJ', 'HQ', 'HK', 'HA', 'S8'];
      next.climbing = {
        leadSeat: 0,
        lastPlaySeat: null,
        currentCombo: null,
        passedSeats: [],
        turnSeat: 0,
      };
      next.isOpeningPlay = false;
      return next;
    };

    const run = runScenario(bigTwo, {
      ...BASE_SPEC,
      options: { suitOrder: 'taiwan', mustStartClubThree: false },
      prepare,
      steps: [
        // 座位 0 打出單張黑桃 2
        { seat: 0, cmd: { t: 'play', cards: ['S2'] } },
        // 座位 1 用鐵支帶單跨牌型壓制單張黑桃 2
        { seat: 1, cmd: { t: 'play', cards: ['C7', 'D7', 'H7', 'S7', 'C4'] } },
        // 座位 2 嘗試用一般葫蘆壓制鐵支 -> 拒絕
        { seat: 2, cmd: { t: 'play', cards: ['H5', 'S5', 'C5', 'C6', 'D6'] }, expect: { code: 'weak-combo' } },
        // 座位 2 改用較大四條點數的鐵支壓制 -> 接受
        { seat: 2, cmd: { t: 'play', cards: ['C9', 'D9', 'H9', 'S9', 'C6'] } },
        // 座位 3 用同花順壓制鐵支 -> 接受
        { seat: 3, cmd: { t: 'play', cards: ['H10', 'HJ', 'HQ', 'HK', 'HA'] } },
      ],
    });

    expect(run.state.climbing.currentCombo?.kind).toBe('straightFlush');
    expect(isMonsterCombo(run.state.climbing.currentCombo!)).toBe(true);
    expect(run.state.climbing.lastPlaySeat).toBe(3);

    // 確認較小鐵支無法壓制較大鐵支，且單張／對子不可跨牌型壓制
    const smallQuad = classifyCombo(['C3', 'D3', 'H3', 'S3', 'S2'], 'taiwan')!;
    const bigQuad = classifyCombo(['C9', 'D9', 'H9', 'S9', 'C4'], 'taiwan')!;
    expect(canBeatCombo(smallQuad, bigQuad, 'taiwan')).toBe(false);
    expect(canBeatCombo(bigQuad, classifyCombo(['C2', 'S2'], 'taiwan')!, 'taiwan')).toBe(true);
    expect(canBeatCombo(classifyCombo(['C3', 'D4', 'H5', 'S6', 'C7'], 'taiwan')!, classifyCombo(['C3'], 'taiwan')!, 'taiwan')).toBe(false);
  });

  it('[CARDKIT-09] 自由領出允許打出鐵支與同花順，且 legal 包含對非怪物牌型的怪物跨牌型壓制指令', () => {
    const hand = ['C7', 'D7', 'H7', 'S7', 'H10', 'HJ', 'HQ', 'HK', 'HA', 'C3'];
    const leadCombos = findLegalCombos(hand, null, 'taiwan', null);
    expect(leadCombos.some((c) => c.kind === 'fourOfAKind')).toBe(true);
    expect(leadCombos.some((c) => c.kind === 'straightFlush')).toBe(true);

    const targetSingle2 = classifyCombo(['S2'], 'taiwan')!;
    const counterCombos = findLegalCombos(hand, targetSingle2, 'taiwan', null);
    expect(counterCombos.some((c) => c.kind === 'fourOfAKind')).toBe(true);
    expect(counterCombos.some((c) => c.kind === 'straightFlush')).toBe(true);
    expect(counterCombos.every((c) => isMonsterCombo(c))).toBe(true);
  });

  it('[CARDKIT-09] 窮舉比對驗證 findLegalCombos 絕無遺漏亦無重複，且 apply 接受未排序牌組並拒絕重複牌張', () => {
    // 以 8 張含順子、同花、葫蘆、鐵支、同花順候選的手牌與暴力窮舉比對
    const hand = ['C3', 'C4', 'C5', 'C6', 'C7', 'D7', 'H7', 'S7'];
    const bruteKeys = new Set<string>();
    const addIfValid = (cards: string[]) => {
      const c = classifyCombo(cards, 'taiwan');
      if (c) bruteKeys.add(c.cards.join(','));
    };
    for (let i = 0; i < hand.length; i++) addIfValid([hand[i]!]);
    for (let i = 0; i < hand.length; i++)
      for (let j = i + 1; j < hand.length; j++) addIfValid([hand[i]!, hand[j]!]);
    for (let a = 0; a < hand.length; a++)
      for (let b = a + 1; b < hand.length; b++)
        for (let c = b + 1; c < hand.length; c++)
          for (let d = c + 1; d < hand.length; d++)
            for (let e = d + 1; e < hand.length; e++)
              addIfValid([hand[a]!, hand[b]!, hand[c]!, hand[d]!, hand[e]!]);

    const found = findLegalCombos(hand, null, 'taiwan', null);
    const foundKeys = found.map((c) => c.cards.join(','));
    expect(new Set(foundKeys).size).toBe(foundKeys.length);
    expect(new Set(foundKeys)).toEqual(bruteKeys);

    // apply 接受未排序的合法出牌，並拒絕重複實體牌
    const s = bigTwo.setup(CLASSIC_RULESET_ID, { mustStartClubThree: false }, 4, seedBytes(4));
    const rigged = structuredClone(s);
    rigged.hands[0] = ['C3', 'D3', 'H5', 'S6', 'C7', 'D4'];
    const unsortedOk = bigTwo.apply(rigged, 0, { t: 'play', cards: ['D3', 'C3'] });
    expect(unsortedOk.ok).toBe(true);
    const dupBad = bigTwo.apply(rigged, 0, { t: 'play', cards: ['C3', 'C3'] });
    expect(dupBad.ok).toBe(false);
  });
});

describe('大老二規則：餘牌滿十張與持 2 倍數罰分零和結算', () => {
  it('[CARDKIT-09a] 餘牌滿十張與多張 2 的倍率累乘與零和結算（規格範例：40 / 20 / 3 → +63）', () => {
    const hands: string[][] = [
      [], // 座位 0 勝
      ['C3', 'D3', 'H3', 'S3', 'C4', 'D4', 'H4', 'S4', 'C5', 'C2'], // 10 張含 1 張 2 -> 10 * 2 * 2 = 40
      ['C6', 'D6', 'H6', 'D2', 'H2'], // 5 張含 2 張 2 -> 5 * 1 * 4 = 20
      ['C7', 'D7', 'H7'], // 3 張無 2 -> 3 * 1 * 1 = 3
    ];

    const res = calculateSettlement(hands, 0);
    expect(res.penalties).toEqual([0, 40, 20, 3]);
    expect(res.scores).toEqual([63, -40, -20, -3]);
    expect(res.scores.reduce((a, b) => a + b, 0)).toBe(0);

    // 端對端透過 apply 觸發終局與 outcome
    const s = bigTwo.setup(CLASSIC_RULESET_ID, { mustStartClubThree: false }, 4, seedBytes(7));
    const rigged = structuredClone(s);
    rigged.hands[0] = ['S2'];
    rigged.hands[1] = hands[1]!;
    rigged.hands[2] = hands[2]!;
    rigged.hands[3] = hands[3]!;
    rigged.climbing = {
      leadSeat: 0,
      lastPlaySeat: null,
      currentCombo: null,
      passedSeats: [],
      turnSeat: 0,
    };
    rigged.isOpeningPlay = false;

    const applied = bigTwo.apply(rigged, 0, { t: 'play', cards: ['S2'] });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.state.done).toBe(true);
    const out = bigTwo.outcome(applied.state);
    expect(out).not.toBeNull();
    expect(out!.seats.map((x) => x.result)).toEqual(['win', 'loss', 'loss', 'loss']);
    expect(out!.stats).toEqual({
      0: { score: 63, cardsLeft: 0 },
      1: { score: -40, cardsLeft: 10 },
      2: { score: -20, cardsLeft: 5 },
      3: { score: -3, cardsLeft: 3 },
    });
  });

  it('[CARDKIT-09a] fast-check 屬性測試：任意敗者餘牌張數與持 2 數皆嚴格遵守倍數公式與零和總分', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 3 }),
        fc.array(
          fc.record({
            cardsLeft: fc.integer({ min: 1, max: 13 }),
            twosRaw: fc.integer({ min: 0, max: 4 }),
          }),
          { minLength: 3, maxLength: 3 },
        ),
        (winnerSeat, losersSpec) => {
          const hands: string[][] = [[], [], [], []];
          const twoCards = ['C2', 'D2', 'H2', 'S2'];
          const nonTwoPool = ['C3', 'D3', 'H3', 'S3', 'C4', 'D4', 'H4', 'S4', 'C5', 'D5', 'H5', 'S5', 'C6'];
          let loserIdx = 0;
          const expectedPenalties = [0, 0, 0, 0];

          for (let seat = 0; seat < 4; seat++) {
            if (seat === winnerSeat) {
              hands[seat] = [];
              continue;
            }
            const spec = losersSpec[loserIdx++]!;
            const twos = Math.min(spec.twosRaw, spec.cardsLeft);
            hands[seat] = [
              ...twoCards.slice(0, twos),
              ...nonTwoPool.slice(0, spec.cardsLeft - twos),
            ];
            expectedPenalties[seat] =
              spec.cardsLeft * (spec.cardsLeft >= 10 ? 2 : 1) * 2 ** twos;
          }

          const settlement = calculateSettlement(hands, winnerSeat);
          expect(settlement.penalties).toEqual(expectedPenalties);
          expect(settlement.scores.reduce((a, b) => a + b, 0)).toBe(0);
          expect(settlement.scores[winnerSeat]).toBe(
            expectedPenalties.reduce((a, b) => a + b, 0),
          );
          for (let seat = 0; seat < 4; seat++) {
            if (seat !== winnerSeat) {
              expect(settlement.scores[seat]).toBe(-expectedPenalties[seat]!);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('大老二規則：平台不變式、暫存續玩與隱藏資訊', () => {
  it('[CARDKIT-09b] 宣告 resume: suspend、statKeys 與合法指令 schema，且開局三視角無手牌洩漏', () => {
    expect(bigTwo.id).toBe('big-two');
    expect(bigTwo.resume).toBe('suspend');
    expect(bigTwo.rulesets).toHaveLength(1);
    expect(bigTwo.rulesets[0]!.id).toBe(CLASSIC_RULESET_ID);
    expect(bigTwo.rulesets[0]!.rankedEligible).toBe(true);
    expect(bigTwo.rulesets[0]!.seats).toEqual({ min: 4, max: 4 });
    expect(bigTwo.statKeys?.map((k) => k.key)).toEqual(['score', 'cardsLeft']);

    expect(bigTwo.commandSchema.safeParse({ t: 'pass' }).success).toBe(true);
    expect(bigTwo.commandSchema.safeParse({ t: 'play', cards: ['C3'] }).success).toBe(true);
    expect(bigTwo.commandSchema.safeParse({ t: 'play', cards: [] }).success).toBe(false);
    expect(bigTwo.commandSchema.safeParse({ t: 'play', cards: ['JK1'] }).success).toBe(false);
    expect(bigTwo.commandSchema.safeParse({ t: 'pass', extra: 1 }).success).toBe(false);

    const s = bigTwo.setup(CLASSIC_RULESET_ID, {}, 4, seedBytes(11));
    expect(checkRedaction(bigTwo, s, { seatCount: 4 })).toEqual([]);
    expect(bigTwo.view(s, SPECTATOR).hand).toBeNull();
    expect(bigTwo.view(s, SPECTATOR).hands).toBeNull();
    expect(bigTwo.view(s, OMNISCIENT).hands).toHaveLength(4);
    expect(bigTwo.view(s, seatViewer(2)).hand).toEqual(s.hands[2]);
  });

  it('[CARDKIT-09b] verifyCardGameModule 驗證 SDK-INV-01..08 與台灣／香港選項設定無失敗', () => {
    const twReport = verifyCardGameModule(bigTwo, {
      fuzzGames: 20,
      seed: 101,
      redactionEvery: 1,
      options: { suitOrder: 'taiwan', mustStartClubThree: true },
    });
    expect(twReport.failures).toEqual([]);
    expect(twReport.ok).toBe(true);

    const hkReport = verifyCardGameModule(bigTwo, {
      fuzzGames: 10,
      seed: 202,
      redactionEvery: 2,
      options: { suitOrder: 'hk', mustStartClubThree: false },
    });
    expect(hkReport.failures).toEqual([]);
    expect(hkReport.ok).toBe(true);
  });
});
