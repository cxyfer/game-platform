import { rngFromInt, seatViewer, type BotLevel } from '@platform/game-sdk';
import { seedBytes } from '@platform/game-sdk/testing';
import { verifyCardGameModule } from '@platform/card-game-kit/testing';
import {
  CLASSIC_RULESET_ID,
  bigTwo,
  classifyCombo,
  type BigTwoCmd,
  type BigTwoEvent,
} from '@big-two/rules';
import { describe, expect, it } from 'vitest';
import { POLICIES, bigTwoBots } from './index';

const LEVELS: readonly BotLevel[] = ['easy', 'normal', 'hard'];

describe('大老二電腦策略', () => {
  it('[CARDKIT-09b] 提供 easy／normal／hard 三級策略並通過 verifyCardGameModule 全電腦完賽與隱藏資訊檢查', () => {
    expect(bigTwoBots.gameId).toBe(bigTwo.id);
    expect(Object.keys(bigTwoBots.policies).sort()).toEqual([...LEVELS].sort());

    const report = verifyCardGameModule(bigTwo, {
      fuzzGames: 10,
      seed: 303,
      redactionEvery: 2,
      bots: bigTwoBots,
      botLevels: LEVELS,
      botGamesPerLevel: 3,
      botRedactionEvery: 5,
    });
    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.botRuns).toHaveLength(9);
    expect(report.botRuns.every((r) => r.ok && r.steps > 0)).toBe(true);
  });

  it('[CARDKIT-09b] normal 策略：自由領出優先出多張牌型並保留 2；跟牌時出最小可壓制牌型', () => {
    const s = bigTwo.setup(CLASSIC_RULESET_ID, { mustStartClubThree: false }, 4, seedBytes(12));
    const rigged = structuredClone(s);
    rigged.hands[0] = ['C3', 'D4', 'H5', 'S6', 'C7', 'S2'];
    rigged.hands[1] = ['D8', 'H8', 'S8', 'C9', 'D9', 'H9'];
    rigged.hands[2] = ['C10', 'D10', 'H10', 'SJ', 'CJ', 'DJ'];
    rigged.hands[3] = ['CQ', 'DQ', 'HQ', 'SK', 'CK', 'DK'];
    rigged.climbing = {
      leadSeat: 0,
      lastPlaySeat: null,
      currentCombo: null,
      passedSeats: [],
      turnSeat: 0,
    };
    rigged.isOpeningPlay = false;

    const leadView = bigTwo.view(rigged, seatViewer(0));
    const leadLegal = bigTwo.legal(leadView, 0);
    const leadCmd = POLICIES.normal.decide({
      view: leadView,
      seat: 0,
      legal: leadLegal,
      budgetMs: 200,
      rng: rngFromInt(1),
    }) as BigTwoCmd;
    expect(leadCmd.t).toBe('play');
    if (leadCmd.t === 'play') {
      expect(leadCmd.cards).toHaveLength(5);
      expect(leadCmd.cards).not.toContain('S2');
    }

    // 跟牌場景：桌面為 C5，手上有 D6、HK、S2 -> normal 應選擇最小可壓制的 D6
    const followState = structuredClone(rigged);
    followState.hands[0] = ['D6', 'HK', 'S2', 'C3', 'C4'];
    followState.climbing = {
      leadSeat: 3,
      lastPlaySeat: 3,
      currentCombo: classifyCombo(['C5'], 'taiwan'),
      passedSeats: [],
      turnSeat: 0,
    };
    const followView = bigTwo.view(followState, seatViewer(0));
    const followLegal = bigTwo.legal(followView, 0);
    const followCmd = POLICIES.normal.decide({
      view: followView,
      seat: 0,
      legal: followLegal,
      budgetMs: 200,
      rng: rngFromInt(2),
    }) as BigTwoCmd;
    expect(followCmd).toEqual({ t: 'play', cards: ['D6'] });
  });

  it('[CARDKIT-09b] hard 策略：追蹤已出 2／A 事件，且對手剩 <= 2 張時主動以大單張頂大防守', () => {
    const s = bigTwo.setup(CLASSIC_RULESET_ID, { mustStartClubThree: false }, 4, seedBytes(15));
    const rigged = structuredClone(s);
    rigged.hands[0] = ['C4', 'D7', 'HA', 'S2'];
    rigged.hands[1] = ['H9']; // 下家僅剩 1 張（高威脅！）
    rigged.hands[2] = ['C10', 'D10', 'H10', 'S10', 'CJ'];
    rigged.hands[3] = ['CQ', 'DQ', 'HQ', 'SQ', 'CK'];
    rigged.climbing = {
      leadSeat: 3,
      lastPlaySeat: 3,
      currentCombo: classifyCombo(['C3'], 'taiwan'),
      passedSeats: [],
      turnSeat: 0,
    };
    rigged.isOpeningPlay = false;

    const events: BigTwoEvent[] = [
      { t: 'played', seat: 2, cards: ['C2'], comboKind: 'single' },
      { t: 'played', seat: 3, cards: ['D2'], comboKind: 'single' },
      { t: 'played', seat: 2, cards: ['H2'], comboKind: 'single' },
      { t: 'played', seat: 3, cards: ['SA'], comboKind: 'single' },
    ];

    const view = bigTwo.view(rigged, seatViewer(0));
    const legal = bigTwo.legal(view, 0);
    const hardCmd = POLICIES.hard.decide({
      view,
      seat: 0,
      legal,
      budgetMs: 1500,
      rng: rngFromInt(3),
      events,
    }) as BigTwoCmd;

    // 面對僅剩 1 張的下家，hard 應以大張（S2 或 HA）頂大而非放低單張 C4
    expect(hardCmd.t).toBe('play');
    if (hardCmd.t === 'play') {
      expect(['S2', 'HA']).toContain(hardCmd.cards[0]);
    }
  });
});
