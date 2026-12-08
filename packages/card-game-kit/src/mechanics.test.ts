import { rngFromInt } from '@platform/game-sdk';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  collectSeenIds,
  countSeenFaces,
  createBotProvider,
  fallbackLegal,
  foldBotEvents,
  pickOrFallback,
  scoreAndPick,
} from './bot';
import {
  createClimbingState,
  isFreeLead,
  recordClimbingPass,
  recordClimbingPlay,
} from './climbing';
import { rankOutcomeByScore } from './scoring';
import {
  createTrick,
  isTrickComplete,
  legalFollowSuitCards,
  playToTrick,
  resolveTrickWinner,
} from './trick';
import { nextDealer, nextSeat, seatDistance, seatOrderFrom } from './turn';

describe('turn & climbing（順位輪轉與攀升出牌過牌重置）', () => {
  it('[CARDKIT-03] 順時針與逆時針輪轉正確略過非活躍座位並支援莊家輪轉', () => {
    const isActive = (s: number) => s !== 1;
    expect(nextSeat(0, 4, 'cw', isActive)).toBe(2);
    expect(nextSeat(0, 4, 'ccw', isActive)).toBe(3);
    expect(nextSeat(2, 4, 'ccw', isActive)).toBe(0);
    expect(nextDealer(0, 4, 'cw', isActive)).toBe(2);

    expect(seatOrderFrom(1, 4, { direction: 'cw', includeStart: false })).toEqual([2, 3, 0]);
    expect(seatOrderFrom(1, 4, { direction: 'ccw', includeStart: true })).toEqual([1, 0, 3, 2]);
    expect(seatDistance(0, 2, 4, 'cw')).toBe(2);
    expect(seatDistance(3, 1, 4, 'cw')).toBe(2);
    expect(seatDistance(0, 3, 4, 'ccw')).toBe(1);
  });

  it('[CARDKIT-03] 攀升出牌中其餘活躍座位全數過牌後清空桌面並歸還自由領出權', () => {
    let st = createClimbingState<string>(0);
    expect(isFreeLead(st)).toBe(true);
    expect(st.turnSeat).toBe(0);

    st = recordClimbingPlay(st, 0, 'pair:K', 4);
    expect(isFreeLead(st)).toBe(false);
    expect(st.lastPlaySeat).toBe(0);
    expect(st.currentCombo).toBe('pair:K');
    expect(st.passedSeats).toEqual([]);
    expect(st.turnSeat).toBe(1);

    const p1 = recordClimbingPass(st, 1, 4);
    expect(p1.trickCleared).toBe(false);
    expect(p1.state.passedSeats).toEqual([1]);
    expect(p1.state.turnSeat).toBe(2);

    const p2 = recordClimbingPass(p1.state, 2, 4);
    expect(p2.trickCleared).toBe(false);
    expect(p2.state.passedSeats).toEqual([1, 2]);
    expect(p2.state.turnSeat).toBe(3);

    const p3 = recordClimbingPass(p2.state, 3, 4);
    expect(p3.trickCleared).toBe(true);
    expect(isFreeLead(p3.state)).toBe(true);
    expect(p3.state.currentCombo).toBeNull();
    expect(p3.state.passedSeats).toEqual([]);
    expect(p3.state.leadSeat).toBe(0);
    expect(p3.state.turnSeat).toBe(0);
  });

  it('[CARDKIT-03] 攀升過牌追蹤自動略過已出完牌之非活躍座位', () => {
    const active = (s: number) => s !== 2;
    let st = createClimbingState<string>(0);
    st = recordClimbingPlay(st, 0, 'single:S2', 4, { isActive: active });
    expect(st.turnSeat).toBe(1);

    const p1 = recordClimbingPass(st, 1, 4, { isActive: active });
    expect(p1.trickCleared).toBe(false);
    expect(p1.state.turnSeat).toBe(3);

    const p3 = recordClimbingPass(p1.state, 3, 4, { isActive: active });
    expect(p3.trickCleared).toBe(true);
    expect(p3.state.turnSeat).toBe(0);
  });
});

describe('trick（吃墩制跟花合法性與王牌判勝）', () => {
  it('[CARDKIT-04] 持有領出花色時強制跟花、缺門時可出任意手牌', () => {
    const handA = ['H5', 'HK', 'S2', 'CA'];
    const handB = ['S2', 'S9', 'CA', 'DK'];

    expect(legalFollowSuitCards(handA, 'H')).toEqual(['H5', 'HK']);
    expect(legalFollowSuitCards(handB, 'H')).toEqual(handB);
    expect(legalFollowSuitCards(handA, null)).toEqual(handA);
  });

  it('[CARDKIT-04] 王牌擊敗領出花色大牌、無王時領出花色最大點勝出且墊牌不勝', () => {
    let trick = createTrick(0);
    trick = playToTrick(trick, 0, 'HA');
    trick = playToTrick(trick, 1, 'DK');
    trick = playToTrick(trick, 2, 'S2');
    trick = playToTrick(trick, 3, 'HK');
    expect(trick.leadSuit).toBe('H');
    expect(isTrickComplete(trick, 4)).toBe(true);

    // 王牌黑桃：最小王牌 S2 勝出
    expect(resolveTrickWinner(trick.plays, { trumpSuit: 'S' })).toEqual({ seat: 2, card: 'S2' });
    // 無王（NT）：領出花色紅心最大牌 HA 勝出
    expect(resolveTrickWinner(trick.plays, { trumpSuit: null })).toEqual({ seat: 0, card: 'HA' });

    // 全墊牌（非王牌非領出花色）即使點數更大也不能擊敗領出花色小牌
    const sloughTrick = [
      { seat: 0, card: 'C2' },
      { seat: 1, card: 'DA' },
      { seat: 2, card: 'HA' },
      { seat: 3, card: 'SA' },
    ];
    expect(resolveTrickWinner(sloughTrick, { trumpSuit: null })).toEqual({ seat: 0, card: 'C2' });
  });
});

describe('scoring（單人與隊伍分數結算排名）', () => {
  it('[CARDKIT-05b] 單人高分勝、低分勝與同分並列處理正確', () => {
    const soloHigh = rankOutcomeByScore({
      scores: [10, 42, -5, 18],
      summaryKey: 'game.end.score',
    });
    expect(soloHigh.outcome.summaryKey).toBe('game.end.score');
    expect(soloHigh.outcome.seats.map((s) => s.result)).toEqual(['loss', 'win', 'loss', 'loss']);
    expect(soloHigh.rankings.map((r) => [r.seat, r.rank])).toEqual([
      [1, 1],
      [3, 2],
      [0, 3],
      [2, 4],
    ]);

    // 低分勝模式
    const soloLow = rankOutcomeByScore({
      scores: [10, 42, -5, 18],
      mode: 'low',
      summaryKey: 'game.end.low',
    });
    expect(soloLow.outcome.seats.map((s) => s.result)).toEqual(['loss', 'loss', 'win', 'loss']);
    expect(soloLow.rankings[0]).toMatchObject({ seat: 2, rank: 1, result: 'win' });

    // 單人並列第一 -> 並列者為 draw，其餘為 loss
    const soloTie = rankOutcomeByScore({
      scores: [20, 20, 5, 5],
      summaryKey: 'game.end.tie',
    });
    expect(soloTie.outcome.seats.map((s) => s.result)).toEqual(['draw', 'draw', 'loss', 'loss']);
    expect(soloTie.rankings.map((r) => r.rank)).toEqual([1, 1, 3, 3]);
  });

  it('[CARDKIT-05b] 2v2 隊伍總分勝負與同分全體平手判定正確', () => {
    const teamWin = rankOutcomeByScore({
      scores: [100, -100, 100, -100],
      teams: ['ns', 'ew', 'ns', 'ew'],
      summaryKey: 'bridge.end',
    });
    expect(teamWin.teamScores).toEqual({ ns: 200, ew: -200 });
    expect(teamWin.outcome.seats).toEqual([
      { seat: 0, team: 'ns', result: 'win' },
      { seat: 1, team: 'ew', result: 'loss' },
      { seat: 2, team: 'ns', result: 'win' },
      { seat: 3, team: 'ew', result: 'loss' },
    ]);

    // 2v2 兩隊總分相等 -> 全員 draw
    const teamDraw = rankOutcomeByScore({
      scores: [15, 10, 5, 10],
      teams: ['ns', 'ew', 'ns', 'ew'],
      summaryKey: 'bridge.draw',
    });
    expect(teamDraw.teamScores).toEqual({ ns: 20, ew: 20 });
    expect(teamDraw.outcome.seats.every((s) => s.result === 'draw')).toBe(true);
    expect(teamDraw.rankings.every((r) => r.rank === 1)).toBe(true);
  });

  it('[CARDKIT-05b] fast-check 屬性測試：勝出者分數永遠為極值且名次單調不遞減', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: -500, max: 500 }), { minLength: 2, maxLength: 6 }),
        fc.constantFrom<'high' | 'low'>('high', 'low'),
        (scores, mode) => {
          const res = rankOutcomeByScore({ scores, mode, summaryKey: 'test.end' });
          expect(res.outcome.seats).toHaveLength(scores.length);
          const best = mode === 'high' ? Math.max(...scores) : Math.min(...scores);
          const topCount = scores.filter((s) => s === best).length;
          for (let i = 0; i < scores.length; i++) {
            const expected = scores[i] === best ? (topCount === 1 ? 'win' : 'draw') : 'loss';
            expect(res.outcome.seats[i]!.result).toBe(expected);
          }
          for (let i = 1; i < res.rankings.length; i++) {
            expect(res.rankings[i]!.rank).toBeGreaterThanOrEqual(res.rankings[i - 1]!.rank);
          }
        },
      ),
      { numRuns: 50 },
    );
  });
});

describe('bot（電腦評分擇優、安全退避、Provider 與記牌 fold）', () => {
  it('[CARDKIT-06] 同分候選僅依確定性亂數擇一，最高分優先選取，空候選退避至逾時預設指令', () => {
    type BotTestCmd = { t: 'play'; card: string } | { t: 'pass' };
    const tied: readonly BotTestCmd[] = [
      { t: 'play', card: 'C3' },
      { t: 'play', card: 'D3' },
      { t: 'play', card: 'H3' },
    ];

    // 相同種子必定產生完全一致的決策
    for (let seed = 1; seed <= 10; seed++) {
      const a = scoreAndPick(tied, () => 10, rngFromInt(seed));
      const b = scoreAndPick(tied, () => 10, rngFromInt(seed));
      expect(a).toEqual(b);
      expect(tied).toContainEqual(a);
    }

    // 有嚴格最高分時固定選出最高分指令
    const best = scoreAndPick(
      tied,
      (c) => (c.t === 'play' && c.card === 'H3' ? 99 : 1),
      rngFromInt(7),
    );
    expect(best).toEqual({ t: 'play', card: 'H3' });

    // 空候選清單：scoreAndPick 回傳 null，fallbackLegal 與 pickOrFallback 回傳逾時預設指令
    const timeoutCmd: BotTestCmd = { t: 'pass' };
    expect(scoreAndPick<BotTestCmd>([], () => 1, rngFromInt(1))).toBeNull();
    expect(fallbackLegal<BotTestCmd>([], () => timeoutCmd)).toEqual(timeoutCmd);
    expect(fallbackLegal(tied, () => timeoutCmd, null)).toEqual(tied[0]);
    expect(pickOrFallback<BotTestCmd>([], () => 1, rngFromInt(1), () => timeoutCmd)).toEqual(timeoutCmd);
    expect(pickOrFallback(tied, (c) => (c.t === 'play' && c.card === 'D3' ? 5 : 1), rngFromInt(1), () => timeoutCmd)).toEqual({
      t: 'play',
      card: 'D3',
    });

    // createBotProvider 支援簡寫函式與完整 BotPolicy
    const provider = createBotProvider<Record<string, never>, { t: string }>('demo', {
      easy: ({ legal, rng }) => fallbackLegal(legal, () => ({ t: 'pass' }), legal.length ? rng.pick(legal) : null),
      normal: {
        level: 'normal',
        decide: ({ legal }) => fallbackLegal(legal, { t: 'pass' }),
      },
    });
    expect(provider.gameId).toBe('demo');
    expect(provider.policies.easy?.level).toBe('easy');
    expect(provider.policies.normal?.level).toBe('normal');
    expect(provider.policies.easy?.decide({ view: {}, seat: 0, legal: [], budgetMs: 50, rng: rngFromInt(1) })).toEqual({
      t: 'pass',
    });

    // 事件記牌 fold 工具
    type Ev = { t: 'play'; cards: string[] } | { t: 'pass' };
    const evs: Ev[] = [
      { t: 'play', cards: ['1m#0', '1m#1'] },
      { t: 'pass' },
      { t: 'play', cards: ['DW#0'] },
    ];
    expect(foldBotEvents(evs, 0, (acc, e) => acc + (e.t === 'play' ? e.cards.length : 0))).toBe(3);
    expect(collectSeenIds(evs, (e) => (e.t === 'play' ? e.cards : null))).toEqual(new Set(['1m#0', '1m#1', 'DW#0']));
    expect(
      countSeenFaces(evs, (e) => (e.t === 'play' ? e.cards.map((id) => id.split('#')[0]!) : null)),
    ).toEqual({ '1m': 2, DW: 1 });
  });
});
