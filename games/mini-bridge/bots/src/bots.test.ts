import { verifyCardGameModule } from '@platform/card-game-kit/testing';
import { rngFromInt, seatViewer } from '@platform/game-sdk';
import { seedBytes } from '@platform/game-sdk/testing';
import { describe, expect, it } from 'vitest';
import { miniBridge, type MiniBridgeCmd, type MiniBridgeEvent } from '@mini-bridge/rules';
import { POLICIES, miniBridgeBots } from './index';

const RULESET = 'mini-bridge/single@1';

describe('mini-bridge/bots: 三級電腦策略與完賽驗證', () => {
  it('[CARDKIT-10a] easy / normal / hard 三級電腦皆通過 verifyCardGameModule 全電腦完賽與動態隱藏資訊檢查', () => {
    const report = verifyCardGameModule(miniBridge, {
      rulesetIds: [RULESET],
      seatCounts: [4],
      fuzzGames: 20,
      seed: 23,
      bots: miniBridgeBots,
      botLevels: ['easy', 'normal', 'hard'],
      botGamesPerLevel: 5,
      botRedactionEvery: 1,
    });
    expect(report.failures).toEqual([]);
    expect(report.botRuns).toHaveLength(15);
    expect(report.botRuns.every((r) => r.ok)).toBe(true);
  });

  it('[CARDKIT-10] normal 與 hard 電腦可依手牌與大牌點合理選擇合約並跟花／吃墩', () => {
    let s = miniBridge.setup(RULESET, {}, 4, seedBytes(101));
    const declarer = s.declarer;
    const view = miniBridge.view(s, seatViewer(declarer));
    const legal = miniBridge.legal!(view, declarer);

    for (const level of ['normal', 'hard'] as const) {
      const cmd = miniBridgeBots.policies[level]!.decide({
        view,
        seat: declarer,
        legal,
        budgetMs: 200,
        rng: rngFromInt(99),
        events: [],
        recheckAttempt: 0,
      });
      expect(cmd).toMatchObject({ t: 'declare' });
      expect(legal).toContainEqual(cmd);
    }

    // 驗證 hard 電腦能讀取歷史事件並在輪到明手時由莊家視角合法代打明手
    const decRes = miniBridge.apply(s, declarer, { t: 'declare', trump: 'NT', level: 'part' });
    expect(decRes.ok).toBe(true);
    if (!decRes.ok) throw new Error('declare failed');
    s = decRes.state;
    const events: MiniBridgeEvent[] = [...decRes.events];

    const lho = (declarer + 1) % 4;
    const lhoLegal = miniBridge.legal!(miniBridge.view(s, seatViewer(lho)), lho);
    const leadRes = miniBridge.apply(s, lho, lhoLegal[0]!);
    expect(leadRes.ok).toBe(true);
    if (!leadRes.ok) throw new Error('lead failed');
    s = leadRes.state;
    events.push(...leadRes.events);

    // 此時 turnSeat 為明手，pending 屬於莊家
    expect(s.turnSeat).toBe(s.dummy);
    const dView = miniBridge.view(s, seatViewer(declarer));
    const dLegal = miniBridge.legal!(dView, declarer);
    const hardDummyPlay = POLICIES.hard.decide({
      view: dView,
      seat: declarer,
      legal: dLegal,
      budgetMs: 1500,
      rng: rngFromInt(7),
      events,
      recheckAttempt: 0,
    });
    expect(dLegal).toContainEqual(hardDummyPlay);
    expect(miniBridge.apply(s, declarer, hardDummyPlay).ok).toBe(true);
  });

  it('[CARDKIT-10] hard 電腦套用第 2 家出小、第 3 家出大（連張選低）與領攻長門啟發', () => {
    const base = miniBridge.setup(RULESET, {}, 4, seedBytes(55));

    // 第 2 家出小：首家打出 S4，第 2 家手上有 SA 與 S3 時選 S3
    const s2 = structuredClone(base);
    s2.declaringTeam = 'ns';
    s2.declarer = 0;
    s2.dummy = 2;
    s2.phase = 'play';
    s2.contract = { trump: 'NT', level: 'part', targetTricks: 7 };
    s2.dummyRevealed = true;
    s2.turnSeat = 1;
    s2.hands[1] = ['SA', 'S3', 'H2'];
    s2.hands[2] = ['S5', 'H3', 'D2'];
    s2.currentTrick = { leadSeat: 0, leadSuit: 'S', plays: [{ seat: 0, card: 'S4' }] };
    const v2 = miniBridge.view(s2, seatViewer(1));
    const cmd2 = POLICIES.hard.decide({
      view: v2,
      seat: 1,
      legal: miniBridge.legal!(v2, 1),
      budgetMs: 1500,
      rng: rngFromInt(1),
      events: [],
      recheckAttempt: 0,
    });
    expect(cmd2).toEqual({ t: 'play', card: 'S3' });

    // 第 3 家出大（連張選低）：首家打出 H4，第 2 家跟 H6，第 3 家手上有 HK、HQ、H2 且見過 HA，選 HQ
    const s3 = structuredClone(base);
    s3.declaringTeam = 'ns';
    s3.declarer = 0;
    s3.dummy = 2;
    s3.phase = 'play';
    s3.contract = { trump: 'NT', level: 'part', targetTricks: 7 };
    s3.dummyRevealed = true;
    s3.turnSeat = 2;
    s3.hands[2] = ['HK', 'HQ', 'H2'];
    s3.currentTrick = {
      leadSeat: 0,
      leadSuit: 'H',
      plays: [
        { seat: 0, card: 'H4' },
        { seat: 1, card: 'H6' },
      ],
    };
    const v3 = miniBridge.view(s3, seatViewer(0));
    const cmd3 = POLICIES.hard.decide({
      view: v3,
      seat: 0,
      legal: miniBridge.legal!(v3, 0),
      budgetMs: 1500,
      rng: rngFromInt(2),
      events: [{ t: 'played', seat: 3, actor: 3, card: 'HA', trickNumber: 0 }],
      recheckAttempt: 0,
    });
    expect(cmd3).toEqual({ t: 'play', card: 'HQ' });

    // 領攻長門：手中無 A、無連續大牌時由最長門出小牌
    const sLead = structuredClone(base);
    sLead.declaringTeam = 'ns';
    sLead.declarer = 0;
    sLead.dummy = 2;
    sLead.phase = 'play';
    sLead.contract = { trump: 'NT', level: 'part', targetTricks: 7 };
    sLead.dummyRevealed = true;
    sLead.turnSeat = 1;
    sLead.hands[1] = ['S2', 'D3', 'D5', 'D7', 'D9', 'C4'];
    sLead.currentTrick = { leadSeat: 1, leadSuit: null, plays: [] };
    const vLead = miniBridge.view(sLead, seatViewer(1));
    const cmdLead: MiniBridgeCmd = POLICIES.hard.decide({
      view: vLead,
      seat: 1,
      legal: miniBridge.legal!(vLead, 1),
      budgetMs: 1500,
      rng: rngFromInt(3),
      events: [],
      recheckAttempt: 0,
    });
    expect(cmdLead).toEqual({ t: 'play', card: 'D3' });
  });
});
