import { SPECTATOR, seatViewer, stateHash, type SeatInit } from '@platform/game-sdk';
import { checkRedaction, fuzz, replay, runScenario, seedBytes } from '@platform/game-sdk/testing';
import { describe, expect, it } from 'vitest';
import { sample } from './module';
import type { SampleState } from './types';

const SOLO = 'sample/solo@1';
const TEAMS = 'sample/teams@1';
/** 兩個規則組合起來涵蓋的所有座位數 */
const ALL_SEAT_COUNTS = [3, 4, 5];

const randomSeats = ({ seatCount, rng }: { seatCount: number; rng: { pick<T>(xs: readonly T[]): T } }): SeatInit[] =>
  Array.from({ length: seatCount }, () => ({ attributes: ((g): Record<string, string> => (g ? { gender: g } : {}))(rng.pick(['male', 'female', null] as const)) }));

describe('驗證遊戲：SDK 不變式', () => {
  it('[SDK-02][SDK-INV-01][SDK-INV-02][SDK-INV-03][SDK-INV-04][SDK-INV-05][SDK-INV-07][SDK-INV-08] 隨機對局：純函式、確定性（含座位快照）、可序列化、合法指令必成功、逾時指令合法、不卡死、終局沒有待決行動', () => {
    const rep = fuzz(sample, { games: 120, seed: 11, rulesetIds: [SOLO, TEAMS], seatCounts: ALL_SEAT_COUNTS, seats: randomSeats, legalSamples: 3, illegalSamples: 4 });
    expect(rep.failures).toEqual([]);
    expect(rep.games).toBe(120);
    // 兩種規則組都有跑到終局
    expect(Object.keys(rep.summaries)).toEqual(['sample.end.score']);
  });

  it('[SDK-02][SDK-INV-06] 每一步都檢查隱藏資訊：手牌與牌堆不會出現在別人的畫面與事件', () => {
    const rep = fuzz(sample, { games: 80, seed: 5, rulesetIds: [SOLO, TEAMS], seatCounts: ALL_SEAT_COUNTS, seats: randomSeats, redactionEvery: 1, capture: true });
    expect(rep.failures).toEqual([]);
  });

  it('[SDK-02][SDK-INV-06] 每種座位數的開局畫面也不洩漏（fuzz 只在套用指令之後檢查）', () => {
    for (const [rulesetId, counts] of [[SOLO, [3, 4, 5]], [TEAMS, [4]]] as const) {
      for (const n of counts) {
        for (let seed = 1; seed <= 5; seed++) {
          const s = sample.setup(rulesetId, {}, n, seedBytes(seed));
          expect(checkRedaction(sample, s, { seatCount: n }), `${rulesetId} ${n}p seed ${seed}`).toEqual([]);
          // 每個座位只看得到自己的手牌
          for (let seat = 0; seat < n; seat++) {
            const v = sample.view(s, seatViewer(seat));
            expect(v.hand).toEqual(s.hands[seat]);
            expect(v.hands).toBeNull();
          }
        }
      }
    }
  });

  it('[SDK-02a][SDK-INV-06] checkRedaction 抓得到洩漏（確認這個檢查有效）', () => {
    const leaky = { ...sample, view: (s: SampleState, v: Parameters<typeof sample.view>[1]) => ({ ...sample.view(s, v), hand: s.hands[0]! }) };
    const s = sample.setup(SOLO, {}, 3, seedBytes(2));
    expect(checkRedaction(leaky, s, { seatCount: 3 }).length).toBeGreaterThan(0);
  });
});

describe('驗證遊戲：規則', () => {
  const spec = { rulesetId: SOLO, seatCount: 3, seed: seedBytes(21) };

  /** 找出座位 0 手上某個點數的牌，並確保座位 1 手上有同點數的牌（用 prepare 改牌，只用於 fixture） */
  const rig = (s: SampleState): SampleState => {
    const next = structuredClone(s);
    next.hands[0] = ['3a', '5a', '1a', '2a'];
    next.hands[1] = ['3b', '4a', '6a', '2b'];
    next.hands[2] = ['1b', '4b', '5b', '6b'];
    next.deck = next.deck.filter((c) => ![...next.hands.flat()].includes(c));
    return next;
  };

  it('出牌後所有座位（含出牌者）都有回應窗口，共用同一個 windowId', () => {
    const run = runScenario(sample, { ...spec, prepare: rig, steps: [{ seat: 0, cmd: { t: 'play', card: '3a' } }] });
    const p = sample.pending(run.state);
    expect(p.map((x) => x.seat)).toEqual([0, 1, 2]);
    expect(new Set(p.map((x) => x.windowId)).size).toBe(1);
    expect(p.every((x) => x.window === 'response' && x.timeoutClass === 'response')).toBe(true);
  });

  it('沒有人擋下：出牌者得到牌面點數；窗口結算後回到同一位的回合', () => {
    const run = runScenario(sample, {
      ...spec,
      prepare: rig,
      steps: [
        { seat: 0, cmd: { t: 'play', card: '5a' } },
        { seat: 0, cmd: { t: 'pass' } },
        { seat: 1, cmd: { t: 'pass' } },
        { seat: 2, cmd: { t: 'pass' } },
      ],
    });
    expect(run.state.scores).toEqual([5, 0, 0]);
    expect(run.state.turn).toBe(0);
    expect(sample.pending(run.state)).toEqual([{ seat: 0, kind: 'main', timeoutClass: 'turn' }]);
  });

  it('有人用同點數的牌擋下：出牌者拿不到分，擋下的人得 1 分並打出那張牌；多人擋下時出牌者的下一位優先', () => {
    const run = runScenario(sample, {
      ...spec,
      prepare: (s) => {
        const r = rig(s);
        r.hands[2] = ['3c', '4b', '5b', '6b'];
        r.deck = r.deck.filter((c) => c !== '3c');
        return r;
      },
      steps: [
        { seat: 0, cmd: { t: 'play', card: '3a' } },
        { seat: 2, cmd: { t: 'block', card: '3c' } },
        { seat: 1, cmd: { t: 'block', card: '3b' } },
        { seat: 0, cmd: { t: 'pass' } },
      ],
    });
    expect(run.state.scores).toEqual([0, 1, 0]);
    expect(run.state.discard).toEqual(['3a', '3b']);
    // 沒生效的那張牌留在手上
    expect(run.state.hands[2]).toContain('3c');
    expect(run.state.hands[1]).not.toContain('3b');
  });

  it('不是同點數的牌不能擋；不在手上的牌不能打；不是自己的回合不能出牌', () => {
    const base = { ...spec, prepare: rig };
    runScenario(sample, {
      ...base,
      steps: [
        { seat: 1, cmd: { t: 'play', card: '3b' }, expect: { code: 'not-pending' } },
        { seat: 0, cmd: { t: 'play', card: '6a' }, expect: { code: 'illegal' } },
        { seat: 0, cmd: { t: 'play', card: '3a' } },
        { seat: 1, cmd: { t: 'block', card: '4a' }, expect: { code: 'illegal' } },
        { seat: 1, cmd: { t: 'end' }, expect: { code: 'illegal' } },
      ],
    });
  });

  it('每回合最多出兩張牌，第二個窗口結算後自動換人並抽牌', () => {
    const pass3 = [0, 1, 2].map((seat) => ({ seat, cmd: { t: 'pass' as const } }));
    const run = runScenario(sample, {
      ...spec,
      prepare: rig,
      steps: [{ seat: 0, cmd: { t: 'play', card: '3a' } }, ...pass3, { seat: 0, cmd: { t: 'play', card: '5a' } }, ...pass3],
    });
    expect(run.state.turn).toBe(1);
    expect(run.state.plays).toBe(0);
    expect(run.state.hands[0]).toHaveLength(3);
    // 抽到的牌只有本人收得到
    const drew = run.all.find((e) => e.t === 'drew')!;
    expect(sample.redact(drew, SPECTATOR)).toMatchObject({ t: 'drew', card: null });
    expect(sample.redact(drew, seatViewer(0))).toEqual(drew);
  });

  it('牌堆抽完時結束：分數最高者勝，同分為和；團隊賽依兩隊總分', () => {
    const fin = (kind: string, scores: number[]) => {
      const s = sample.setup(kind, {}, scores.length, seedBytes(3));
      return sample.outcome({ ...s, done: true, scores })!;
    };
    expect(fin(SOLO, [3, 7, 2]).seats.map((x) => x.result)).toEqual(['loss', 'win', 'loss']);
    expect(fin(SOLO, [7, 7, 2]).seats.map((x) => x.result)).toEqual(['draw', 'draw', 'loss']);
    const teams = fin(TEAMS, [4, 3, 4, 3]);
    expect(teams.seats.map((x) => [x.team, x.result])).toEqual([['a', 'win'], ['b', 'loss'], ['a', 'win'], ['b', 'loss']]);
    expect(fin(TEAMS, [2, 2, 2, 2]).seats.every((x) => x.result === 'draw')).toBe(true);
    expect(fin(SOLO, [1, 2, 0]).stats).toEqual({ 0: { score: 1 }, 1: { score: 2 }, 2: { score: 0 } });
  });

  it('[SDK-01a] 座位快照進入 state；同一份快照重播得到相同 state，不同快照就不同', () => {
    const seats: SeatInit[] = [{ attributes: { gender: 'female' } }, { attributes: {} }, { attributes: { gender: 'male' } }];
    const s = sample.setup(SOLO, {}, 3, seedBytes(8), seats);
    expect(s.genders).toEqual(['female', null, 'male']);
    expect(sample.setup(SOLO, {}, 3, seedBytes(8)).genders).toEqual([null, null, null]);
    const cmds = [{ seat: 0, cmd: { t: 'end' as const } }];
    const a = replay(sample, { ...spec, seats }, cmds);
    expect(stateHash(replay(sample, { ...spec, seats: structuredClone(seats) }, cmds))).toBe(stateHash(a));
    expect(stateHash(replay(sample, spec, cmds))).not.toBe(stateHash(a));
  });

  it('兩個規則組的人數範圍不同；超出範圍的開局被拒絕', () => {
    expect(sample.rulesets.map((r) => [r.id, r.seats.min, r.seats.max, r.rankedEligible])).toEqual([[SOLO, 3, 5, true], [TEAMS, 4, 4, false]]);
    expect(() => sample.setup(TEAMS, {}, 3, seedBytes(1))).toThrow();
    expect(() => sample.setup(SOLO, {}, 2, seedBytes(1))).toThrow();
    expect(() => sample.setup(SOLO, {}, 6, seedBytes(1))).toThrow();
    expect(() => sample.setup('sample/none@1', {}, 3, seedBytes(1))).toThrow();
  });

  it('指令格式：未知欄位與非法牌面被 schema 拒絕', () => {
    const ok = (x: unknown) => sample.commandSchema.safeParse(x).success;
    expect(ok({ t: 'play', card: '3a' })).toBe(true);
    expect(ok({ t: 'end' })).toBe(true);
    expect(ok({ t: 'play', card: '9z' })).toBe(false);
    expect(ok({ t: 'end', extra: 1 })).toBe(false);
    expect(ok({ t: 'unknown' })).toBe(false);
  });
});
