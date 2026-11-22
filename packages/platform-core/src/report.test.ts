import { REPORT_TEXT_MAX } from '@platform/game-sdk';
import { matchReport } from '@platform/protocol';
import { describe, expect, it } from 'vitest';
import { buildReport, type BuildReportInput } from './report';
import type { Logger } from './util';

function recording() {
  const lines: Array<{ level: string; msg: string }> = [];
  const log: Logger = {
    info: (msg) => lines.push({ level: 'info', msg }),
    warn: (msg) => lines.push({ level: 'warn', msg }),
    error: (msg) => lines.push({ level: 'error', msg }),
  };
  return { log, lines };
}

const base = (log: Logger): BuildReportInput => ({
  matchId: 'm1',
  gameId: 'toy',
  rulesVersion: '1',
  rulesetId: 'toy/basic@1',
  gameOptions: {},
  startedAt: 1,
  endedAt: 2,
  ladder: { family: 'toy/basic', seasonId: 'toy:s1' },
  seats: [
    { seat: 0, userId: 'u0', bot: null },
    { seat: 1, userId: 'u1', bot: null },
  ],
  outcome: {
    seats: [
      { seat: 0, result: 'win', team: 'a' },
      { seat: 1, result: 'loss', team: 'b' },
    ],
    summaryKey: 'toy.done',
  },
  statKeys: undefined,
  log,
});

describe('組報告的最後防線', () => {
  it('[SDK-07d] 長度上限與報告契約一致', () => {
    expect(REPORT_TEXT_MAX).toBe(64);
    expect(matchReport.shape.matchId.maxLength).toBe(REPORT_TEXT_MAX);
    expect(matchReport.shape.seats.element.shape.team.unwrap().maxLength).toBe(REPORT_TEXT_MAX);
  });

  it('[REPORT-04c] 正常的輸入：不記錄錯誤，報告通過契約', () => {
    const { log, lines } = recording();
    const r = buildReport(base(log));
    expect(matchReport.safeParse(r).success).toBe(true);
    expect(r).toMatchObject({ endReason: 'completed', ranked: true });
    expect(lines.filter((l) => l.level === 'error')).toEqual([]);
  });

  it('[REPORT-04c] 規則組家族超過上限（正規化修不了的欄位）：記錄錯誤、退回作廢報告，且報告通過契約', () => {
    const { log, lines } = recording();
    const input = base(log);
    input.ladder = { family: 'f'.repeat(REPORT_TEXT_MAX + 1), seasonId: 'toy:s1' };
    const r = buildReport(input);
    expect(lines.some((l) => l.level === 'error')).toBe(true);
    expect(matchReport.safeParse(r).success).toBe(true);
    expect(r).toMatchObject({ endReason: 'abandoned', ranked: false, ladder: null });
    expect(r.seats.map((s) => [s.result, s.team])).toEqual([['none', null], ['none', null]]);
  });
});
