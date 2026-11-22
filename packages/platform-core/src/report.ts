import { describeStatProblem, keepDeclaredStats, type BotLevel, type Outcome, type SeatId, type StatKeyDef } from '@platform/game-sdk';
import { MATCH_REPORT_FORMAT, type MatchReport } from '@platform/protocol';
import type { Logger } from './util';

export interface BuildReportInput {
  matchId: string;
  gameId: string;
  rulesVersion: string;
  rulesetId: string;
  gameOptions: unknown;
  startedAt: number;
  endedAt: number;
  /** 開局時決定的天梯（REPORT-02a）；休閒局為 null */
  ladder: { family: string; seasonId: string } | null;
  seats: ReadonlyArray<{ seat: SeatId; userId: string | null; bot: BotLevel | null }>;
  /** 遊戲的對局結果；null＝對局作廢（所有真人離線而中止），產生作廢報告（REPORT-08） */
  outcome: Outcome | null;
  /** 遊戲宣告的統計鍵（SDK-07） */
  statKeys: readonly StatKeyDef[] | undefined;
  log: Logger;
}

/** 對局分類（REPORT-07）：至少兩位真人且沒有電腦座位是 `versus`，其餘是 `other` */
export function matchCategory(seats: ReadonlyArray<{ userId: string | null }>): 'versus' | 'other' {
  const humans = seats.filter((s) => s.userId !== null).length;
  return humans >= 2 && humans === seats.length ? 'versus' : 'other';
}

/**
 * 平台執行的對局（託管模組）依遊戲結果組報告（REPORT-01）。
 *
 * 遊戲的統計裡未宣告的鍵與種類不符的值在這裡丟棄並記錄錯誤（REPORT-04a）：報告由平台自己組，
 * 對局已經走到終局、沒有人能重送，遊戲的 bug 不能讓對局卡住；平台用不到未宣告的鍵，丟棄不損失任何平台能用的資訊。
 * 結算入口本身對「收到的」報告則是整份拒絕（REPORT-04）。
 */
export function buildReport(input: BuildReportInput): MatchReport {
  const { outcome } = input;
  const seats = input.seats.map((x): MatchReport['seats'][number] => {
    const participant = x.userId !== null ? ({ kind: 'user', userId: x.userId } as const) : ({ kind: 'bot', level: x.bot ?? 'easy' } as const);
    if (!outcome) return { seat: x.seat, participant, result: 'none', team: null, stats: {} };
    const o = outcome.seats.find((y) => y.seat === x.seat);
    if (!o) input.log.error('outcome has no result for seat; treated as draw', { matchId: input.matchId, seat: x.seat });
    const { kept, dropped } = keepDeclaredStats(input.statKeys, outcome.stats?.[x.seat]);
    if (dropped.length) input.log.error('outcome stats dropped from report', { matchId: input.matchId, gameId: input.gameId, seat: x.seat, problems: dropped.map(describeStatProblem) });
    return { seat: x.seat, participant, result: o?.result ?? 'draw', team: o?.team ?? `seat:${x.seat}`, stats: kept };
  });
  return {
    format: MATCH_REPORT_FORMAT,
    matchId: input.matchId,
    gameId: input.gameId,
    rulesVersion: input.rulesVersion,
    rulesetId: input.rulesetId,
    options: input.gameOptions ?? {},
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    endReason: outcome ? 'completed' : 'abandoned',
    ranked: input.ladder !== null,
    ladder: input.ladder,
    category: matchCategory(input.seats),
    seats,
  };
}
