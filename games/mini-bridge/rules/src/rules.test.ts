import { SPECTATOR, OMNISCIENT, seatViewer } from '@platform/game-sdk';
import { checkRedaction, seedBytes } from '@platform/game-sdk/testing';
import { verifyCardGameModule } from '@platform/card-game-kit/testing';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  cardHcp,
  computeBridgeScore,
  computeTargetTricks,
  handHcp,
  miniBridge,
  teamOf,
} from './index';
import type { ContractLevel, MiniBridgeState, TrumpSuit } from './types';

const RULESET = 'mini-bridge/single@1';

describe('mini-bridge/rules: 規則與不變式', () => {
  it('[CARDKIT-10] setup 發每人 13 張、計算大牌點、決定莊家方／莊家／明手並套用同分突破規則', () => {
    const s = miniBridge.setup(RULESET, {}, 4, seedBytes(42));
    expect(s.hands.map((h) => h.length)).toEqual([13, 13, 13, 13]);
    expect(new Set(s.hands.flat()).size).toBe(52);
    expect(s.hcp.reduce((a, b) => a + b, 0)).toBe(40);
    expect(s.teamHcp.ns).toBe(s.hcp[0] + s.hcp[2]);
    expect(s.teamHcp.ew).toBe(s.hcp[1] + s.hcp[3]);
    expect(s.phase).toBe('contract');
    expect(s.dummyRevealed).toBe(false);
    expect(s.contract).toBeNull();
    expect(teamOf(s.declarer)).toBe(s.declaringTeam);
    expect(teamOf(s.dummy)).toBe(s.declaringTeam);
    expect(s.dummy).toBe((s.declarer + 2) % 4);
    expect(miniBridge.pending(s)).toEqual([{ seat: s.declarer, kind: 'contract', timeoutClass: 'decision' }]);

    // 驗證非 4 人與未知規則組被拒絕
    expect(() => miniBridge.setup(RULESET, {}, 3, seedBytes(1))).toThrow();
    expect(() => miniBridge.setup(RULESET, {}, 5, seedBytes(1))).toThrow();
    expect(() => miniBridge.setup('mini-bridge/other@1', {}, 4, seedBytes(1))).toThrow();
    expect(miniBridge.resume).toBe('suspend');
    expect(miniBridge.rulesets[0]).toMatchObject({ id: RULESET, rankedEligible: true, seats: { min: 4, max: 4 } });
  });

  it('[CARDKIT-10] 同隊大牌點平手時由 NS 方任莊家方；隊內同點時由較小座位任莊家', () => {
    // 測試多個種子直到找到隊伍平手與隊內平手，或直接驗證公開 HCP 計算一致
    expect(cardHcp('SA')).toBe(4);
    expect(cardHcp('HK')).toBe(3);
    expect(cardHcp('DQ')).toBe(2);
    expect(cardHcp('CJ')).toBe(1);
    expect(cardHcp('S10')).toBe(0);
    expect(handHcp(['SA', 'HK', 'DQ', 'CJ', 'S2'])).toBe(10);

    // 搜尋確定性種子以覆蓋兩隊 HCP 相同 (20 vs 20)
    let foundTeamTie = false;
    let foundIntraTie = false;
    for (let seed = 1; seed <= 500 && (!foundTeamTie || !foundIntraTie); seed++) {
      const s = miniBridge.setup(RULESET, {}, 4, seedBytes(seed));
      if (s.teamHcp.ns === s.teamHcp.ew) {
        foundTeamTie = true;
        expect(s.declaringTeam).toBe('ns');
      }
      const [a, b] = s.declaringTeam === 'ns' ? [0, 2] : [1, 3];
      if (s.hcp[a] === s.hcp[b]) {
        foundIntraTie = true;
        expect(s.declarer).toBe(a);
        expect(s.dummy).toBe(b);
      }
    }
    expect(foundTeamTie).toBe(true);
    expect(foundIntraTie).toBe(true);
  });

  it('[CARDKIT-10] 合約目標墩數、首攻前明手隱藏、首攻後動態公開明手與莊家代打明手', () => {
    expect(computeTargetTricks('NT', 'part')).toBe(7);
    expect(computeTargetTricks('S', 'part')).toBe(7);
    expect(computeTargetTricks('NT', 'game')).toBe(9);
    expect(computeTargetTricks('S', 'game')).toBe(10);
    expect(computeTargetTricks('H', 'game')).toBe(10);
    expect(computeTargetTricks('D', 'game')).toBe(11);
    expect(computeTargetTricks('C', 'game')).toBe(11);

    let state = miniBridge.setup(RULESET, {}, 4, seedBytes(7));
    const declarer = state.declarer;
    const dummy = state.dummy;
    const lho = (declarer + 1) % 4;

    // 階段 1：只有莊家有 legal 合約選項
    expect(miniBridge.legal!(miniBridge.view(state, seatViewer(declarer)), declarer)).toHaveLength(10);
    expect(miniBridge.legal!(miniBridge.view(state, seatViewer(lho)), lho)).toEqual([]);

    // 非莊家送出宣告被拒絕
    expect(miniBridge.apply(state, lho, { t: 'declare', trump: 'S', level: 'game' }).ok).toBe(false);

    // 莊家宣告 4S 成局合約
    const decRes = miniBridge.apply(state, declarer, { t: 'declare', trump: 'S', level: 'game' });
    expect(decRes.ok).toBe(true);
    if (!decRes.ok) throw new Error('declare failed');
    state = decRes.state;

    expect(state.phase).toBe('play');
    expect(state.contract).toEqual({ trump: 'S', level: 'game', targetTricks: 10 });
    expect(state.turnSeat).toBe(lho);
    expect(state.dummyRevealed).toBe(false);

    // 首攻前：明手手牌仍在 hiddenFacts 中，他人與觀戰者看不到明手手牌
    expect(checkRedaction(miniBridge, state, { seatCount: 4 })).toEqual([]);
    expect(miniBridge.hiddenFacts(state).some((f) => f.visibleTo.includes(dummy))).toBe(true);
    expect(miniBridge.view(state, seatViewer(declarer)).revealedHands[dummy]).toBeUndefined();
    expect(miniBridge.view(state, SPECTATOR).revealedHands[dummy]).toBeUndefined();
    expect(miniBridge.view(state, seatViewer(dummy)).hand).toEqual(state.hands[dummy]);

    // LHO 進行首攻
    const lhoView = miniBridge.view(state, seatViewer(lho));
    const lhoLegal = miniBridge.legal!(lhoView, lho);
    expect(lhoLegal.length).toBe(13);
    const leadRes = miniBridge.apply(state, lho, lhoLegal[0]!);
    expect(leadRes.ok).toBe(true);
    if (!leadRes.ok) throw new Error('opening lead failed');
    state = leadRes.state;

    // 首攻落地後：dummyRevealed === true、明手手牌移出 hiddenFacts 並對全場與觀戰者公開
    expect(state.dummyRevealed).toBe(true);
    expect(state.turnSeat).toBe(dummy);
    expect(checkRedaction(miniBridge, state, { seatCount: 4, events: leadRes.events })).toEqual([]);
    expect(miniBridge.hiddenFacts(state).some((f) => f.visibleTo.includes(dummy))).toBe(false);
    expect(miniBridge.view(state, seatViewer(declarer)).revealedHands[dummy]).toEqual(state.hands[dummy]);
    expect(miniBridge.view(state, SPECTATOR).revealedHands[dummy]).toEqual(state.hands[dummy]);
    expect(miniBridge.view(state, OMNISCIENT).hands![dummy]).toEqual(state.hands[dummy]);

    // 輪到明手時，pending 指派給莊家、明手無出牌權，莊家以明手牌張合法出牌且 onTimeout 一致
    const pendingNow = miniBridge.pending(state);
    expect(pendingNow).toEqual([{ seat: declarer, kind: 'play-dummy', timeoutClass: 'turn' }]);
    expect(miniBridge.legal!(miniBridge.view(state, seatViewer(dummy)), dummy)).toEqual([]);

    const declarerView = miniBridge.view(state, seatViewer(declarer));
    const dummyLegal = miniBridge.legal!(declarerView, declarer);
    expect(dummyLegal.length).toBeGreaterThan(0);
    for (const cmd of dummyLegal) {
      expect(cmd.t).toBe('play');
      if (cmd.t === 'play') {
        expect(state.hands[dummy]).toContain(cmd.card);
        expect(state.hands[declarer]).not.toContain(cmd.card);
      }
    }
    const timeoutCmd = miniBridge.onTimeout(state, pendingNow[0]!);
    expect(dummyLegal).toContainEqual(timeoutCmd);

    // 若莊家試圖打自己手牌中的某張牌作為明手出牌，必須被拒絕
    const ownCard = state.hands[declarer]![0]!;
    expect(miniBridge.apply(state, declarer, { t: 'play', card: ownCard }).ok).toBe(false);

    // 莊家合法打出明手牌
    const dummyPlayRes = miniBridge.apply(state, declarer, dummyLegal[0]!);
    expect(dummyPlayRes.ok).toBe(true);
  });

  it('[CARDKIT-10] 強制跟花、王牌判勝與完整 13 墩零和合約計分屬性驗證', () => {
    // 測試設計文件 §5.2 確切計分公式（fast-check 屬性測試）
    fc.assert(
      fc.property(
        fc.constantFrom<TrumpSuit>('S', 'H', 'D', 'C', 'NT'),
        fc.constantFrom<ContractLevel>('part', 'game'),
        fc.constantFrom<'ns' | 'ew'>('ns', 'ew'),
        fc.integer({ min: 0, max: 13 }),
        (trump, level, declaringTeam, declaringTricks) => {
          const res = computeBridgeScore(trump, level, declaringTeam, declaringTricks);
          // 嚴格零和
          expect(res.teamScores.ns + res.teamScores.ew).toBe(0);
          const target = computeTargetTricks(trump, level);
          expect(res.targetTricks).toBe(target);
          if (declaringTricks >= target) {
            expect(res.made).toBe(true);
            const odd = declaringTricks - 6;
            const expectedTrickPts =
              trump === 'NT' ? 40 + (odd - 1) * 30 : trump === 'H' || trump === 'S' ? odd * 30 : odd * 20;
            const expectedBonus = level === 'part' ? 50 : 300;
            expect(res.teamScores[declaringTeam]).toBe(expectedTrickPts + expectedBonus);
          } else {
            expect(res.made).toBe(false);
            expect(res.teamScores[declaringTeam]).toBe(-(target - declaringTricks) * 50);
          }
        },
      ),
    );

    // 驗證具體牌局跟花強制性與無王／有王吃墩勝負
    let s: MiniBridgeState = miniBridge.setup(RULESET, {}, 4, seedBytes(10));
    s = structuredClone(s);
    // 自訂可控一手牌檢驗跟花與王牌
    s.hands = [
      ['HA', 'H2', 'S3', 'C4', 'D5', 'C6', 'D7', 'S8', 'H9', 'C10', 'DJ', 'SQ', 'CK'],
      ['HK', 'C2', 'D3', 'S4', 'H5', 'D6', 'C7', 'H8', 'S9', 'D10', 'CJ', 'HQ', 'SK'],
      ['H3', 'S2', 'D4', 'C5', 'S6', 'H7', 'S10', 'C8', 'D9', 'HJ', 'CQ', 'DK', 'SA'],
      ['S5', 'D2', 'C3', 'H4', 'C9', 'S7', 'D8', 'H10', 'SJ', 'DQ', 'H6', 'CA', 'DA'],
    ];
    s.declaringTeam = 'ns';
    s.declarer = 0;
    s.dummy = 2;
    s.phase = 'play';
    s.contract = { trump: 'S', level: 'game', targetTricks: 10 };
    s.dummyRevealed = false;
    s.turnSeat = 1;
    s.currentTrick = { leadSeat: 1, leadSuit: null, plays: [] };

    // Seat 1 首攻 HK
    const r1 = miniBridge.apply(s, 1, { t: 'play', card: 'HK' });
    expect(r1.ok).toBe(true);
    if (!r1.ok) throw new Error('r1 failed');
    s = r1.state;
    // 輪到明手 (seat 2)，由莊家 (seat 0) 代打；seat 2 有紅心 H3, H7, HJ，必須跟紅心不可出王牌 S2
    expect(miniBridge.apply(s, 0, { t: 'play', card: 'S2' }).ok).toBe(false);
    const r2 = miniBridge.apply(s, 0, { t: 'play', card: 'H3' });
    expect(r2.ok).toBe(true);
    if (!r2.ok) throw new Error('r2 failed');
    s = r2.state;
    // Seat 3 有紅心 H4, H10, H6，必須跟紅心
    expect(miniBridge.apply(s, 3, { t: 'play', card: 'S5' }).ok).toBe(false);
    const r3 = miniBridge.apply(s, 3, { t: 'play', card: 'H4' });
    expect(r3.ok).toBe(true);
    if (!r3.ok) throw new Error('r3 failed');
    s = r3.state;
    // Seat 0 打 HA 贏得本墩
    const r4 = miniBridge.apply(s, 0, { t: 'play', card: 'HA' });
    expect(r4.ok).toBe(true);
    if (!r4.ok) throw new Error('r4 failed');
    s = r4.state;
    expect(s.tricksWon).toEqual({ ns: 1, ew: 0 });
    expect(s.turnSeat).toBe(0);
  });

  it('[CARDKIT-10a] 通過全套 SDK-INV-01～08 不變式與明手公開前後逐回合動態隱藏資訊邊界檢查', () => {
    const report = verifyCardGameModule(miniBridge, {
      rulesetIds: [RULESET],
      seatCounts: [4],
      fuzzGames: 40,
      seed: 17,
      redactionEvery: 1,
      initialRedactionSeeds: 5,
      extraCheck: (s) => {
        const totalCards = s.hands.reduce((acc, h) => acc + h.length, 0) + (s.currentTrick?.plays.length ?? 0);
        const expectedCards = 52 - (s.tricksWon.ns + s.tricksWon.ew) * 4;
        if (totalCards !== expectedCards) {
          return `card conservation broken: ${totalCards} !== ${expectedCards}`;
        }
        return null;
      },
    });
    expect(report.failures).toEqual([]);
    expect(report.initialRedactionLeaks).toEqual([]);
    expect(report.fuzz.games).toBe(40);
  });

  it('[CARDKIT-10a] checkRedaction 在首攻前與首攻後皆能偵測隱藏手牌洩漏，並驗證 13 墩終局 outcome 與統計鍵', () => {
    const sPre = miniBridge.setup(RULESET, {}, 4, seedBytes(19));
    const leakyPre = {
      ...miniBridge,
      view: (s: MiniBridgeState, v: Parameters<typeof miniBridge.view>[1]) => ({
        ...miniBridge.view(s, v),
        revealedHands: { [s.dummy]: s.hands[s.dummy]! },
      }),
    };
    expect(checkRedaction(leakyPre, sPre, { seatCount: 4 }).length).toBeGreaterThan(0);

    // 跑完完整 13 墩並檢查 outcome 的 team 與 statKeys ('tricks', 'score')
    let s = sPre;
    const dec = miniBridge.apply(s, s.declarer, { t: 'declare', trump: 'NT', level: 'game' });
    if (!dec.ok) throw new Error('declare failed');
    s = dec.state;
    while (!miniBridge.outcome(s)) {
      const p = miniBridge.pending(s)[0]!;
      const cmd = miniBridge.legal!(miniBridge.view(s, seatViewer(p.seat)), p.seat)[0]!;
      const step = miniBridge.apply(s, p.seat, cmd);
      if (!step.ok) throw new Error(`step failed: ${step.code}`);
      s = step.state;
    }
    const out = miniBridge.outcome(s)!;
    expect(out.seats.map((x) => x.team)).toEqual(['ns', 'ew', 'ns', 'ew']);
    expect(Object.keys(out.stats![0]!)).toEqual(['tricks', 'score']);
    expect(out.stats![0]!.tricks! as number).toBe(s.tricksWon.ns);
    expect((out.stats![0]!.score as number) + (out.stats![1]!.score as number)).toBe(0);
    expect(miniBridge.pending(s)).toEqual([]);
  });
});
