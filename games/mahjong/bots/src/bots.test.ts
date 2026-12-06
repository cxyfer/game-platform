import { mahjong, type MahjongCmd, type MahjongEvent, type MahjongView } from '@mahjong/rules';
import { verifyCardGameModule } from '@platform/card-game-kit/testing';
import { SPECTATOR, rngFromInt, seatViewer, type BotLevel } from '@platform/game-sdk';
import { seedBytes } from '@platform/game-sdk/testing';
import { describe, expect, it } from 'vitest';
import { POLICIES, mahjongBots } from './index';

const LEVELS: BotLevel[] = ['easy', 'normal', 'hard'];
const TW16 = 'mahjong/tw16@1';
const JP13 = 'mahjong/jp13@1';

describe('麻將電腦策略（easy / normal / hard，雙規則組）', () => {
  it('[CARDKIT-11b] BotProvider 宣告完整三級策略並通過 verifyCardGameModule 雙規則組與全電腦完賽驗證', () => {
    expect(mahjongBots.gameId).toBe(mahjong.id);
    expect(Object.keys(mahjongBots.policies).sort()).toEqual([...LEVELS].sort());
    for (const level of LEVELS) {
      expect(mahjongBots.policies[level]!.level).toBe(level);
    }

    const report = verifyCardGameModule(mahjong, {
      rulesetIds: [TW16, JP13],
      seatCounts: [4],
      fuzzGames: 8,
      seed: 19,
      maxSteps: 1000,
      redactionEvery: 1,
      initialRedactionSeeds: 3,
      bots: mahjongBots,
      botLevels: LEVELS,
      botGamesPerLevel: 2,
      botRedactionEvery: 5,
    });
    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.botRuns).toHaveLength(12);
    expect(report.botRuns.every((r) => r.ok && r.steps > 0 && r.steps < 1000)).toBe(true);
  });

  it('[CARDKIT-11b] 所有難度在可自摸或可榮胡時必選擇胡牌', () => {
    const base = mahjong.setup(JP13, {}, 4, seedBytes(5));
    const view: MahjongView = {
      ...mahjong.view(base, seatViewer(0)),
      hand: ['2m#0', '3m#0', '4m#0', '5p#0', '6p#0', '7p#0', '3s#0', '4s#0', '5s#0', '8s#0', '8s#1', 'DR#0', 'DR#1', 'DR#2'],
      lastDrawnTile: 'DR#2',
      canSelfAction: true,
    };
    const legal = mahjong.legal(view, 0);
    expect(legal.some((c) => c.t === 'tsumo')).toBe(true);
    for (const level of LEVELS) {
      for (let i = 1; i <= 5; i++) {
        const chosen = POLICIES[level].decide({
          view,
          seat: 0,
          legal,
          budgetMs: 50,
          rng: rngFromInt(i),
          events: [],
        }) as MahjongCmd;
        expect(chosen).toEqual({ t: 'tsumo' });
      }
    }

    // 回應窗口可胡牌時必胡
    const respView: MahjongView = {
      ...mahjong.view(base, seatViewer(1)),
      seat: 1,
      turn: 0,
      hand: ['2m#0', '3m#0', '4m#0', '5p#0', '6p#0', '7p#0', '3s#0', '4s#0', '5s#0', '8s#0', '8s#1', 'DR#0', 'DR#1'],
      window: { id: 'w1', discarder: 0, tile: 'DR#2', waiting: [1] },
    };
    const respLegal = mahjong.legal(respView, 1);
    expect(respLegal.some((c) => c.t === 'hu')).toBe(true);
    for (const level of LEVELS) {
      const chosen = POLICIES[level].decide({
        view: respView,
        seat: 1,
        legal: respLegal,
        budgetMs: 50,
        rng: rngFromInt(7),
        events: [],
      }) as MahjongCmd;
      expect(chosen).toEqual({ t: 'hu' });
    }
  });

  it('[CARDKIT-11b] normal 與 hard 在日本 13 張門清聽牌時優先宣告立直，且避免無役副露', () => {
    const base = mahjong.setup(JP13, {}, 4, seedBytes(10));
    const riichiView: MahjongView = {
      ...mahjong.view(base, seatViewer(0)),
      hand: ['2m#0', '3m#0', '4m#0', '5p#0', '6p#0', '7p#0', '3s#0', '4s#0', '5s#0', '6s#0', '7s#0', '8p#0', '8p#1', 'N#0'],
      lastDrawnTile: 'N#0',
      canSelfAction: true,
      liveWallCount: 20,
    };
    const legal = mahjong.legal(riichiView, 0);
    expect(legal).toContainEqual({ t: 'riichi', tile: 'N#0' });
    for (const level of ['normal', 'hard'] as const) {
      const cmd = POLICIES[level].decide({
        view: riichiView,
        seat: 0,
        legal,
        budgetMs: 200,
        rng: rngFromInt(3),
        events: [],
      }) as MahjongCmd;
      expect(cmd).toEqual({ t: 'riichi', tile: 'N#0' });
    }

    // 無役風險檢查：門清 2 飜邊緣或混雜牌型遇到邊張老頭 1m-9s 吃牌應過牌而非破門清無役
    const noYakuClaimView: MahjongView = {
      ...mahjong.view(base, seatViewer(1)),
      seat: 1,
      turn: 0,
      hand: ['1m#0', '2m#0', '5p#0', '6p#0', '7p#0', '4s#0', '5s#0', '6s#0', '9s#0', '9s#1', 'E#0', 'S#0', 'N#0'],
      window: { id: 'w2', discarder: 0, tile: '3m#0', waiting: [1] },
    };
    const claimLegal = mahjong.legal(noYakuClaimView, 1);
    expect(claimLegal.some((c) => c.t === 'chow')).toBe(true);
    for (const level of ['normal', 'hard'] as const) {
      const cmd = POLICIES[level].decide({
        view: noYakuClaimView,
        seat: 1,
        legal: claimLegal,
        budgetMs: 200,
        rng: rngFromInt(3),
        events: [],
      }) as MahjongCmd;
      expect(cmd).toEqual({ t: 'pass' });
    }
  });

  it('[CARDKIT-11b] hard 依據 BotInput.events 記牌並在對手立直時優先打出安全現物，且只看自己畫面', () => {
    const base = mahjong.setup(JP13, {}, 4, seedBytes(15));
    const spectatorView = mahjong.view(base, SPECTATOR);
    expect(spectatorView.hand).toBeNull();

    // 座位 0 已立直且曾打出 9m#0；座位 1（非聽牌遠手）手中同時有安全現物 9m#1 與危險中張 5p#0
    const dangerView: MahjongView = {
      ...mahjong.view(base, seatViewer(1)),
      seat: 1,
      turn: 1,
      riichi: [true, false, false, false],
      discardsBySeat: [['9m#0'], [], [], []],
      discardHistory: [['9m'], [], [], []],
      hand: ['9m#1', '1p#0', '5p#0', '7p#0', '2s#0', '6s#0', '8s#0', 'E#0', 'S#0', 'W#0', 'N#0', 'DR#0', 'DG#0', 'DW#0'],
      lastDrawnTile: 'DW#0',
      canSelfAction: true,
    };
    const legal = mahjong.legal(dangerView, 1);
    const events: MahjongEvent[] = [
      { t: 'discarded', seat: 0, tile: '9m#0', riichi: true },
      { t: 'riichi', seat: 0 },
    ];
    const cmd = POLICIES.hard.decide({
      view: dangerView,
      seat: 1,
      legal,
      budgetMs: 1500,
      rng: rngFromInt(9),
      events,
    }) as MahjongCmd;
    // 應打出安全現物 9m#1（或與立直者捨牌同面值之安全牌），不盲打中張 5p
    expect(cmd.t).toBe('discard');
    if (cmd.t === 'discard') {
      expect(cmd.tile).toBe('9m#1');
    }
  });
});
