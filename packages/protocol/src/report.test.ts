import { describe, expect, it } from 'vitest';
import { MATCH_REPORT_FORMAT, matchReport, type MatchReport } from './report';

const base = (): MatchReport => ({
  format: MATCH_REPORT_FORMAT,
  matchId: 'm1',
  gameId: 'sample',
  rulesVersion: '1',
  rulesetId: 'sample/solo@1',
  options: {},
  startedAt: 1000,
  endedAt: 2000,
  endReason: 'completed',
  ranked: false,
  ladder: null,
  category: 'versus',
  seats: [
    { seat: 0, participant: { kind: 'user', userId: 'u1' }, result: 'win', team: 'p0', stats: { score: 3 } },
    { seat: 1, participant: { kind: 'bot', level: 'easy' }, result: 'loss', team: 'p1', stats: {} },
  ],
});

const voided = (): MatchReport => ({
  ...base(),
  endReason: 'abandoned',
  seats: [
    { seat: 0, participant: { kind: 'user', userId: 'u1' }, result: 'none', team: null, stats: {} },
    { seat: 1, participant: { kind: 'bot', level: 'easy' }, result: 'none', team: null, stats: {} },
  ],
});

describe('結算報告契約', () => {
  it('[REPORT-03] 正常報告與作廢報告都合法', () => {
    expect(matchReport.safeParse(base()).success).toBe(true);
    expect(matchReport.safeParse(voided()).success).toBe(true);
  });

  it('[REPORT-03] 結果與隊伍的組合：正常報告不能有「無結果」，作廢報告每個座位都必須是無結果且沒有隊伍', () => {
    const normalWithNone = base();
    normalWithNone.seats[1]!.result = 'none';
    expect(matchReport.safeParse(normalWithNone).success).toBe(false);

    const normalWithoutTeam = base();
    normalWithoutTeam.seats[0]!.team = null;
    expect(matchReport.safeParse(normalWithoutTeam).success).toBe(false);

    const voidedWithResult = voided();
    voidedWithResult.seats[0]!.result = 'win';
    expect(matchReport.safeParse(voidedWithResult).success).toBe(false);

    const voidedWithTeam = voided();
    voidedWithTeam.seats[0]!.team = 'p0';
    expect(matchReport.safeParse(voidedWithTeam).success).toBe(false);
  });

  it('[REPORT-03] 座位編號必須是 0..n-1 各出現一次，統計值只能是字串或有限數字', () => {
    const dup = base();
    dup.seats[1]!.seat = 0;
    expect(matchReport.safeParse(dup).success).toBe(false);
    const gap = base();
    gap.seats[1]!.seat = 2;
    expect(matchReport.safeParse(gap).success).toBe(false);
    const bad = base();
    (bad.seats[0]!.stats as Record<string, unknown>).score = { nested: 1 };
    expect(matchReport.safeParse(bad).success).toBe(false);
    const inf = base();
    inf.seats[0]!.stats.score = Number.POSITIVE_INFINITY;
    expect(matchReport.safeParse(inf).success).toBe(false);
  });

  it('[REPORT-02a] 積分局必須帶天梯，休閒局不能帶；作廢的積分局仍記錄它原本所屬的天梯', () => {
    const rankedNoLadder = { ...base(), ranked: true };
    expect(matchReport.safeParse(rankedNoLadder).success).toBe(false);
    const casualWithLadder = { ...base(), ladder: { family: 'sample/solo', seasonId: 'sample:s1' } };
    expect(matchReport.safeParse(casualWithLadder).success).toBe(false);
    const ranked = { ...base(), ranked: true, ladder: { family: 'sample/solo', seasonId: 'sample:s1' } };
    expect(matchReport.safeParse(ranked).success).toBe(true);
    const rankedVoid = { ...voided(), ranked: true, ladder: { family: 'sample/solo', seasonId: 'sample:s1' } };
    expect(matchReport.safeParse(rankedVoid).success).toBe(true);
  });

  it('[REPORT-10] 格式版本必須等於目前支援的版本，缺少或不同都不合法', () => {
    expect(MATCH_REPORT_FORMAT).toBe(1);
    expect(matchReport.safeParse({ ...base(), format: 999 }).success).toBe(false);
    const { format: _format, ...noFormat } = base();
    expect(matchReport.safeParse(noFormat).success).toBe(false);
  });

  it('[REPORT-12] 報告不能自帶結算序號、結算時間或積分變化（strict）', () => {
    for (const extra of [{ seq: 5 }, { settledAt: 1 }, { ratings: [] }]) {
      expect(matchReport.safeParse({ ...base(), ...extra }).success).toBe(false);
    }
  });
});
