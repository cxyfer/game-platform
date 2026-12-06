import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAHJONG_FACES, type MahjongFace, type MahjongTileId } from './mahjong';
import {
  CLAIM_PRIORITY,
  canWinStandardHand,
  claimWindowPending,
  decomposeStandardHand,
  findAddedKongs,
  findChowOptions,
  findClosedKongs,
  findOpenKong,
  findPongOptions,
  isClaimWindowReady,
  isPair,
  isQuad,
  isSequence,
  isSevenPairs,
  isTriplet,
  openClaimWindow,
  resolveClaimWindow,
  submitClaim,
  waitingFaces,
} from './meld';

describe('meld（麻將面子、明暗加槓、胡牌分解、聽牌與優先權宣告窗口）', () => {
  it('[CARDKIT-05] 基本面子（對子、刻子、順子、槓子）判定正確', () => {
    expect(isPair(['1m#0', '1m#1'])).toBe(true);
    expect(isPair(['1m#0', '2m#0'])).toBe(false);
    expect(isTriplet(['DW#0', 'DW#1', 'DW#2'])).toBe(true);
    expect(isTriplet(['DW#0', 'DW#1', 'W#0'])).toBe(false);
    expect(isQuad(['9p#0', '9p#1', '9p#2', '9p#3'])).toBe(true);
    expect(isQuad(['9p#0', '9p#1', '9p#2'])).toBe(false);

    expect(isSequence(['3s#0', '1s#2', '2s#1'])).toBe(true);
    expect(isSequence(['8m', '9m', '1m'])).toBe(false);
    expect(isSequence(['1m', '2p', '3s'])).toBe(false);
    expect(isSequence(['E', 'S', 'W'])).toBe(false);
  });

  it('[CARDKIT-05] 支援 4 面子（14 張）、5 面子（17 張）、副露後剩餘面子數與七對子胡牌分解', () => {
    // 4 面子 + 1 對子（14 張）
    const hand14: MahjongFace[] = [
      '1m', '2m', '3m',
      '4p', '5p', '6p',
      '7s', '8s', '9s',
      'E', 'E', 'E',
      'DW', 'DW',
    ];
    expect(canWinStandardHand(hand14, 4)).toBe(true);
    expect(canWinStandardHand(hand14, 5)).toBe(false);
    const dec14 = decomposeStandardHand(hand14, 4);
    expect(dec14).toHaveLength(1);
    expect(dec14[0]!.pair).toBe('DW');
    expect(dec14[0]!.melds).toHaveLength(4);

    // 5 面子 + 1 對子（台灣 16 張胡牌 17 張）
    const hand17: MahjongFace[] = [
      '1m', '2m', '3m',
      '2m', '3m', '4m',
      '5p', '6p', '7p',
      '8s', '8s', '8s',
      'DR', 'DR', 'DR',
      'N', 'N',
    ];
    expect(canWinStandardHand(hand17, 5)).toBe(true);
    expect(decomposeStandardHand(hand17, 5).length).toBeGreaterThanOrEqual(1);

    // 副露 2 組後，剩餘 2 面子 + 1 對子（8 張）
    expect(canWinStandardHand(['2p', '3p', '4p', '6s', '6s', '6s', 'DG', 'DG'], 2)).toBe(true);
    // 副露 4 組單釣將（0 面子 + 1 對子，2 張）
    expect(canWinStandardHand(['5m', '5m'], 0)).toBe(true);

    // 多重分解（一盃口／三暗刻）：111222333m + 555p + 99s 應同時回傳 3 順子與 3 刻子分解且不重複
    const multiDecomp = decomposeStandardHand(
      ['1m', '1m', '1m', '2m', '2m', '2m', '3m', '3m', '3m', '5p', '5p', '5p', '9s', '9s'],
      4,
    );
    expect(multiDecomp).toHaveLength(2);
    expect(multiDecomp.some((d) => d.melds.filter((m) => m.kind === 'sequence').length === 3)).toBe(true);
    expect(multiDecomp.some((d) => d.melds.filter((m) => m.kind === 'triplet').length === 4)).toBe(true);

    // 七對子：7 組互異對子成立；含 4 張同牌充當兩對者不成立
    const sevenPairs: MahjongFace[] = [
      '1m', '1m', '3m', '3m', '5p', '5p', '7p', '7p', '9s', '9s', 'E', 'E', 'DR', 'DR',
    ];
    const fourOfKindNotSevenPairs: MahjongFace[] = [
      '1m', '1m', '1m', '1m', '5p', '5p', '7p', '7p', '9s', '9s', 'E', 'E', 'DR', 'DR',
    ];
    expect(isSevenPairs(sevenPairs)).toBe(true);
    expect(isSevenPairs(fourOfKindNotSevenPairs)).toBe(false);
  });

  it('[CARDKIT-05] 聽牌進張（13 張、16 張、七對子、四張上限）與明／暗／加槓與吃碰候選正確識別', () => {
    // 13 張兩面聽 1m / 4m
    const tenpai13: MahjongFace[] = [
      '2m', '3m',
      '4p', '5p', '6p',
      '7s', '8s', '9s',
      'E', 'E', 'E',
      'DW', 'DW',
    ];
    expect(waitingFaces(tenpai13, 4)).toEqual(['1m', '4m']);

    // 16 張聽牌（台灣麻將 5 面子）：聽 3s / 6s
    const tenpai16: MahjongFace[] = [
      '1m', '2m', '3m',
      '4m', '5m', '6m',
      '7p', '8p', '9p',
      '4s', '5s',
      'E', 'E', 'E',
      'DR', 'DR',
    ];
    expect(waitingFaces(tenpai16, 5)).toEqual(['3s', '6s']);

    // 七對子單聽 9s
    const sevenPairWait: MahjongFace[] = [
      '1m', '1m', '3m', '3m', '5p', '5p', '7p', '7p', 'E', 'E', 'DR', 'DR', '9s',
    ];
    expect(waitingFaces(sevenPairWait, 4, { allowSevenPairs: true })).toEqual(['9s']);
    expect(waitingFaces(sevenPairWait, 4, { allowSevenPairs: false })).toEqual([]);

    // 已持有全部 4 張 1m 時，不可把第 5 張 1m 算作有效進張（僅聽 4m；放寬上限則為 1m/4m）
    const fourCopyHand: MahjongFace[] = [
      '1m', '1m', '1m', '1m', '2m', '3m', '4m',
      '4p', '5p', '6p',
      '7s', '8s', '9s',
    ];
    expect(waitingFaces(fourCopyHand, 4)).toEqual(['4m']);
    expect(waitingFaces(fourCopyHand, 4, { maxCopiesPerFace: Infinity })).toEqual(['1m', '4m']);

    // 明槓、暗槓、加槓、碰與吃候選
    const handTiles: MahjongTileId[] = [
      '5m#0', '5m#1', '5m#2', '5m#3',
      '2p#0', '2p#1', '2p#2',
      '3s#0', '4s#0', '6s#0', '7s#0',
      'E#3',
    ];
    expect(findClosedKongs(handTiles)).toEqual([['5m#0', '5m#1', '5m#2', '5m#3']]);
    expect(findOpenKong(handTiles, '2p#3')).toEqual(['2p#0', '2p#1', '2p#2']);
    expect(findOpenKong(handTiles, '9p#0')).toBeNull();
    expect(findPongOptions(handTiles, '2p#3')).toEqual(['2p#0', '2p#1']);
    expect(findAddedKongs(handTiles, [{ kind: 'pong', tiles: ['E#0', 'E#1', 'E#2'] }])).toEqual([
      { meldIndex: 0, tile: 'E#3', face: 'E' },
    ]);
    expect(findChowOptions(handTiles, '5s#1')).toEqual([
      ['3s#0', '4s#0'],
      ['4s#0', '6s#0'],
      ['6s#0', '7s#0'],
    ]);
    expect(findChowOptions(handTiles, 'E#0')).toEqual([]);
  });

  it('[CARDKIT-05a] 棄牌同時回應窗口依「胡 > 槓／碰 > 吃」與棄牌者起算順位決議，全員過牌推進下家', () => {
    expect(CLAIM_PRIORITY.hu).toBeGreaterThan(CLAIM_PRIORITY.kong);
    expect(CLAIM_PRIORITY.kong).toBe(CLAIM_PRIORITY.pong);
    expect(CLAIM_PRIORITY.pong).toBeGreaterThan(CLAIM_PRIORITY.chow);
    expect(CLAIM_PRIORITY.chow).toBeGreaterThan(CLAIM_PRIORITY.pass);

    // 場景 1：座位 0 棄牌，1 吃、2 碰、3 胡 -> 座位 3 胡牌勝出
    let w1 = openClaimWindow({ windowId: 'w-1', discarder: 0, tile: '5m#0', seatCount: 4 });
    expect(w1.waitingSeats).toEqual([1, 2, 3]);
    expect(claimWindowPending(w1)).toEqual([
      { seat: 1, kind: 'respond', window: 'response', windowId: 'w-1', timeoutClass: 'response' },
      { seat: 2, kind: 'respond', window: 'response', windowId: 'w-1', timeoutClass: 'response' },
      { seat: 3, kind: 'respond', window: 'response', windowId: 'w-1', timeoutClass: 'response' },
    ]);
    w1 = submitClaim(w1, { seat: 1, kind: 'chow' });
    w1 = submitClaim(w1, { seat: 2, kind: 'pong' });
    expect(isClaimWindowReady(w1)).toBe(false);
    w1 = submitClaim(w1, { seat: 3, kind: 'hu' });
    expect(isClaimWindowReady(w1)).toBe(true);
    expect(resolveClaimWindow(w1, 4)).toEqual({
      winner: { seat: 3, kind: 'hu' },
      nextSeat: 1,
    });

    // 場景 2：座位 2 與座位 3 同時宣告胡牌 -> 順位靠近座位 0 的座位 2 勝出
    let w2 = openClaimWindow({ windowId: 'w-2', discarder: 0, tile: '5m#0', seatCount: 4 });
    w2 = submitClaim(w2, { seat: 1, kind: 'pass' });
    w2 = submitClaim(w2, { seat: 3, kind: 'hu' });
    w2 = submitClaim(w2, { seat: 2, kind: 'hu' });
    expect(resolveClaimWindow(w2, 4).winner).toEqual({ seat: 2, kind: 'hu' });

    // 場景 3：座位 2 棄牌，座位 3 與座位 0 同時宣告胡牌 -> 座位 3 距離為 1、座位 0 距離為 2 -> 座位 3 勝出
    let w3 = openClaimWindow({ windowId: 'w-3', discarder: 2, tile: '5m#0', seatCount: 4 });
    w3 = submitClaim(w3, { seat: 0, kind: 'hu' });
    w3 = submitClaim(w3, { seat: 3, kind: 'hu' });
    w3 = submitClaim(w3, { seat: 1, kind: 'pass' });
    expect(resolveClaimWindow(w3, 4)).toEqual({
      winner: { seat: 3, kind: 'hu' },
      nextSeat: 3,
    });

    // 場景 4：全員過牌 -> winner 為 null，nextSeat 指向棄牌者下一位
    let w4 = openClaimWindow({ windowId: 'w-4', discarder: 3, tile: '1p#0', seatCount: 4 });
    w4 = submitClaim(w4, { seat: 0, kind: 'pass' });
    w4 = submitClaim(w4, { seat: 1, kind: 'pass' });
    w4 = submitClaim(w4, { seat: 2, kind: 'pass' });
    expect(resolveClaimWindow(w4, 4)).toEqual({
      winner: null,
      nextSeat: 0,
    });
  });

  it('[CARDKIT-05] fast-check 屬性測試：隨機合成 4 或 5 面子加 1 對子胡牌手牌必通過 canWinStandardHand 且拔掉任一張後該面值必在 waitingFaces 中', () => {
    const faceArb = fc.constantFrom(...MAHJONG_FACES);
    const seqStartArb = fc.constantFrom<MahjongFace>(
      '1m', '2m', '3m', '4m', '5m', '6m', '7m',
      '1p', '2p', '3p', '4p', '5p', '6p', '7p',
      '1s', '2s', '3s', '4s', '5s', '6s', '7s',
    );
    const meldArb: fc.Arbitrary<MahjongFace[]> = fc.oneof(
      faceArb.map((f) => [f, f, f]),
      seqStartArb.map((f) => {
        const n = Number(f[0]);
        const s = f[1];
        return [`${n}${s}`, `${n + 1}${s}`, `${n + 2}${s}`] as MahjongFace[];
      }),
    );

    fc.assert(
      fc.property(
        fc.constantFrom(4, 5),
        fc.array(meldArb, { minLength: 5, maxLength: 5 }),
        faceArb,
        fc.integer({ min: 0, max: 16 }),
        (meldCount, rawMelds, pairFace, dropRaw) => {
          const faces: MahjongFace[] = [pairFace, pairFace, ...rawMelds.slice(0, meldCount).flat()];
          // 僅檢驗合法 4 張上限內的手牌
          const counts = new Map<MahjongFace, number>();
          for (const f of faces) counts.set(f, (counts.get(f) ?? 0) + 1);
          if ([...counts.values()].some((c) => c > 4)) return;

          expect(canWinStandardHand(faces, meldCount)).toBe(true);
          const decomps = decomposeStandardHand(faces, meldCount);
          expect(decomps.length).toBeGreaterThanOrEqual(1);

          // 拔掉任一張後形成聽牌手牌，被拔掉的面值必在 waitingFaces 中
          const dropIdx = dropRaw % faces.length;
          const dropped = faces[dropIdx]!;
          const waitingHand = faces.filter((_, i) => i !== dropIdx);
          expect(waitingFaces(waitingHand, meldCount)).toContain(dropped);
        },
      ),
      { numRuns: 80 },
    );
  });
});
