import { describeStatProblem, isReportText, keepDeclaredStats, type BotLevel, type Outcome, type SeatId, type StatKeyDef } from '@platform/game-sdk';
import { MATCH_REPORT_FORMAT, matchReport, type MatchReport } from '@platform/protocol';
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
 * 報告由平台自己組，對局已經走到終局、沒有人能重送，遊戲的 bug 不能讓對局卡住（結算在終局指令的同一個交易內，
 * 報告被結算入口拒絕會使整個 commit 回滾，之後每次輸入又重走同一條路）：
 * - 統計裡未宣告的鍵、種類不符與過長的值丟棄並記錄錯誤（REPORT-04a）；
 * - 空的或過長的隊伍代號改成 `seat:N` 並記錄錯誤（REPORT-04b）；
 * - 組出的報告仍不符契約時退回作廢報告並記錄錯誤（REPORT-04c）。
 * 結算入口本身對「收到的」報告則是整份拒絕（REPORT-04）。
 */
export function buildReport(input: BuildReportInput): MatchReport {
  const report = assemble(input);
  const check = matchReport.safeParse(report);
  if (check.success) return report;
  input.log.error('hosted report violates the report contract; settled as void', {
    matchId: input.matchId,
    gameId: input.gameId,
    problems: check.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`),
  });
  // 作廢報告沒有結果、隊伍與天梯，只剩識別字（載入時已檢查長度，SDK-07c）；這是最後一道防線
  return assemble({ ...input, outcome: null, ladder: null });
}

function assemble(input: BuildReportInput): MatchReport {
  const { outcome } = input;
  const seats = input.seats.map((x): MatchReport['seats'][number] => {
    const participant = x.userId !== null ? ({ kind: 'user', userId: x.userId } as const) : ({ kind: 'bot', level: x.bot ?? 'easy' } as const);
    if (!outcome) return { seat: x.seat, participant, result: 'none', team: null, stats: {} };
    const o = outcome.seats.find((y) => y.seat === x.seat);
    if (!o) input.log.error('outcome has no result for seat; treated as draw', { matchId: input.matchId, seat: x.seat });
    const { kept, dropped } = keepDeclaredStats(input.statKeys, outcome.stats?.[x.seat]);
    if (dropped.length) input.log.error('outcome stats dropped from report', { matchId: input.matchId, gameId: input.gameId, seat: x.seat, problems: dropped.map(describeStatProblem) });
    let team = o?.team;
    if (o && !isReportText(team)) input.log.error('outcome team is empty or too long; replaced by seat team', { matchId: input.matchId, gameId: input.gameId, seat: x.seat });
    if (!isReportText(team)) team = `seat:${x.seat}`;
    return { seat: x.seat, participant, result: o?.result ?? 'draw', team, stats: kept };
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
