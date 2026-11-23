import type { ReportSeat } from '@platform/protocol';
import { describe, expect, it } from 'vitest';
import { DEFAULT_MU, DEFAULT_SIGMA, displayScore, rateSeats, seasonReset, type RatingState } from './rating';

const fresh = (): RatingState => ({ mu: DEFAULT_MU, sigma: DEFAULT_SIGMA, games: 0, wins: 0 });
const user = (seat: number, result: ReportSeat['result'], team: string): ReportSeat => ({ seat, participant: { kind: 'user', userId: `u${seat}` }, result, team, stats: {} });
const rate = (seats: ReportSeat[], prev: Record<string, RatingState> = {}) => rateSeats(seats, (id) => prev[id] ?? fresh());
const byUser = (events: ReturnType<typeof rate>) => Object.fromEntries(events.map((e) => [e.userId, e]));

describe('積分計算（純函式）', () => {
  it('[RATE-02] 兩隊對戰：獲勝隊伍上升、落敗隊伍下降，同隊的變化量相同', () => {
    const e = byUser(rate([user(0, 'win', 'a'), user(1, 'win', 'a'), user(2, 'loss', 'b'), user(3, 'loss', 'b')]));
    expect(e.u0!.muAfter).toBeGreaterThan(DEFAULT_MU);
    expect(e.u2!.muAfter).toBeLessThan(DEFAULT_MU);
    expect(e.u0!.muAfter).toBe(e.u1!.muAfter);
    expect(e.u2!.muAfter).toBe(e.u3!.muAfter);
    expect(e.u0!.sigmaAfter).toBeLessThan(DEFAULT_SIGMA);
  });

  it('[RATE-02] 各自一隊：獲勝者上升，其餘下降且變化量相同', () => {
    const e = byUser(rate([user(0, 'win', 'p0'), user(1, 'loss', 'p1'), user(2, 'loss', 'p2')]));
    expect(e.u0!.muAfter).toBeGreaterThan(DEFAULT_MU);
    expect(e.u1!.muAfter).toBeLessThan(DEFAULT_MU);
    expect(e.u1!.muAfter).toBe(e.u2!.muAfter);
  });

  it('[RATE-02] 已出局但陣營獲勝的成員算獲勝：結果由報告表達，同隊成員結果相同時一起上升', () => {
    const e = byUser(rate([user(0, 'win', 'a'), user(1, 'win', 'a'), user(2, 'loss', 'b')]));
    expect(e.u1!.muAfter).toBeGreaterThan(DEFAULT_MU);
  });

  it('[RATE-02a] 全部座位都是和局：不改變積分、不計局數、沒有積分紀錄', () => {
    expect(rate([user(0, 'draw', 'p0'), user(1, 'draw', 'p1'), user(2, 'draw', 'p2')])).toEqual([]);
  });

  it('[RATE-02b] 所有座位同一隊（只有一隊）：局數各加一、各有一筆紀錄，積分沒有變化', () => {
    const events = rate([user(0, 'win', 'a'), user(1, 'win', 'a'), user(2, 'win', 'a')]);
    expect(events).toHaveLength(3);
    for (const e of events) {
      expect(e).toMatchObject({ muBefore: DEFAULT_MU, muAfter: DEFAULT_MU, sigmaBefore: DEFAULT_SIGMA, sigmaAfter: DEFAULT_SIGMA, gamesAfter: 1, winsAfter: 1 });
    }
  });

  it('[RATE-02b] 不是全部和局、但所有隊伍名次相同（兩隊都是勝）：仍計入局數，積分沒有變化', () => {
    const events = rate([user(0, 'win', 'a'), user(1, 'win', 'b')]);
    expect(events).toHaveLength(2);
    for (const e of events) expect(e).toMatchObject({ muBefore: e.muAfter, sigmaBefore: e.sigmaAfter, gamesAfter: 1 });
  });

  it('[RATE-02b] 領先者並列和局、其餘落敗（沒有人獲勝）：所有隊伍名次相同，仍計入局數，落敗者的積分也沒有變化', () => {
    const events = rate([user(0, 'draw', 'p0'), user(1, 'loss', 'p1'), user(2, 'draw', 'p2')]);
    expect(events).toHaveLength(3);
    for (const e of events) expect(e).toMatchObject({ muBefore: DEFAULT_MU, muAfter: DEFAULT_MU, sigmaBefore: DEFAULT_SIGMA, sigmaAfter: DEFAULT_SIGMA, gamesAfter: 1, winsAfter: 0 });
  });

  it('[RATE-02] 局數與勝場在原有基礎上累加；電腦座位不產生積分紀錄', () => {
    const seats: ReportSeat[] = [user(0, 'win', 'a'), { seat: 1, participant: { kind: 'bot', level: 'easy' }, result: 'loss', team: 'b', stats: {} }, user(2, 'loss', 'c')];
    const events = rate(seats, { u0: { mu: 27, sigma: 5, games: 4, wins: 2 } });
    expect(events.map((e) => e.userId)).toEqual(['u0', 'u2']);
    expect(events[0]).toMatchObject({ gamesAfter: 5, winsAfter: 3, muBefore: 27, sigmaBefore: 5 });
  });

  it('[RATE-03] 顯示分數 = round(1000 + 40 × (μ − 3σ))，新玩家是 1000', () => {
    expect(displayScore(DEFAULT_MU, DEFAULT_SIGMA)).toBe(1000);
    expect(displayScore(30, 3)).toBe(Math.round(1000 + 40 * (30 - 9)));
  });

  it('[RATE-05] 換季：μ 不變，σ 變成 min(σ₀, √(σ² + (σ₀/2)²))', () => {
    const r = seasonReset(30, 3);
    expect(r.mu).toBe(30);
    expect(r.sigma).toBeCloseTo(5.134, 3);
  });

  it('[RATE-05] σ 已接近上限時等於 σ₀，不會超過', () => {
    expect(seasonReset(25, 8.3).sigma).toBe(DEFAULT_SIGMA);
    expect(seasonReset(25, DEFAULT_SIGMA).sigma).toBe(DEFAULT_SIGMA);
  });
});
