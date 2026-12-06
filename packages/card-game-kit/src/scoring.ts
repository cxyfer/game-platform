import type { Outcome, OutcomeSeat, SeatId } from '@platform/game-sdk';

export type ScoreWinMode = 'high' | 'low';

export interface RankOutcomeOptions {
  /** 各座分數（索引對應 SeatId 0..n-1） */
  scores: readonly number[];
  /**
   * 選用隊伍代號（索引對應 SeatId 0..n-1）；省略時視為單人對戰（`'p0'`, `'p1'`, ...）。
   */
  teams?: readonly string[];
  /**
   * 同隊分數聚合方式：
   * - `'sum'`（預設）：加總所有隊員分數作為隊伍總分
   * - `'first'`：直接採用該隊第一位成員的分數（適用於每名隊員欄位皆已存整隊分數者）
   */
  teamAggregation?: 'sum' | 'first';
  /** 高分勝（`'high'`，預設）或低分勝（`'low'`） */
  mode?: ScoreWinMode;
  /** 對局結算摘要 i18n key */
  summaryKey: string;
  /** 選用：附加於 `Outcome.stats` 的各座統計 */
  stats?: Record<SeatId, Record<string, string | number>>;
}

export interface RankedSeat extends OutcomeSeat {
  /** 1-based 競爭名次（同分並列，例如 1, 1, 3, 4） */
  rank: number;
  /** 該座（單人）或所屬隊伍（團體）的比較分數 */
  score: number;
}

export interface RankedScoreResult {
  /** 嚴格符合 `@platform/game-sdk` `Outcome` 結構的結算物件 */
  outcome: Outcome;
  /** 依名次由高至低（同分依座位編號）排列的完整排名 */
  rankings: RankedSeat[];
  /** 各隊伍（或單人）比較總分表 */
  teamScores: Record<string, number>;
}

/**
 * 依單人或隊伍總分產生結算 `Outcome`、勝負／平手判定與 1-based 名次。
 * - 單一最高（或最低）分隊伍獲勝（`'win'`），其餘為 `'loss'`；
 * - 若兩隊以上並列第一，並列第一的隊伍皆為 `'draw'`，其餘低分隊伍為 `'loss'`（全體同分則全員 `'draw'`）。
 */
export function rankOutcomeByScore(options: RankOutcomeOptions): RankedScoreResult {
  const { scores, summaryKey, stats } = options;
  if (scores.length === 0) {
    throw new Error('rankOutcomeByScore: scores cannot be empty');
  }
  const mode = options.mode ?? 'high';
  const aggregation = options.teamAggregation ?? 'sum';
  const teams = options.teams
    ? [...options.teams]
    : scores.map((_, seat) => `p${seat}`);
  if (teams.length !== scores.length) {
    throw new Error(`rankOutcomeByScore: teams length (${teams.length}) must match scores length (${scores.length})`);
  }

  const teamScores: Record<string, number> = {};
  const seenTeams: string[] = [];
  for (let seat = 0; seat < scores.length; seat++) {
    const team = teams[seat]!;
    const s = scores[seat]!;
    if (!(team in teamScores)) {
      seenTeams.push(team);
      teamScores[team] = s;
    } else if (aggregation === 'sum') {
      teamScores[team] = teamScores[team]! + s;
    }
  }

  const compareTeamScore = (a: number, b: number): number =>
    mode === 'high' ? b - a : a - b;

  const sortedTeamEntries = seenTeams
    .map((team) => ({ team, score: teamScores[team]! }))
    .sort((a, b) => compareTeamScore(a.score, b.score));

  const bestScore = sortedTeamEntries[0]!.score;
  const topTeams = new Set(
    sortedTeamEntries.filter((e) => e.score === bestScore).map((e) => e.team),
  );
  const isTopDraw = topTeams.size > 1;

  // 計算每個座位的標準競爭名次（1, 2, 2, 4）
  const seatMeta = scores.map((_, seat) => {
    const team = teams[seat]!;
    const score = teamScores[team]!;
    const result: OutcomeSeat['result'] = topTeams.has(team)
      ? isTopDraw
        ? 'draw'
        : 'win'
      : 'loss';
    return { seat, team, result, score };
  });

  const sortedForRank = [...seatMeta].sort((a, b) => {
    const diff = compareTeamScore(a.score, b.score);
    return diff !== 0 ? diff : a.seat - b.seat;
  });

  const rankings: RankedSeat[] = [];
  for (let i = 0; i < sortedForRank.length; i++) {
    const cur = sortedForRank[i]!;
    const rank =
      i > 0 && cur.score === sortedForRank[i - 1]!.score
        ? rankings[i - 1]!.rank
        : i + 1;
    rankings.push({ ...cur, rank });
  }

  const outcomeSeats: OutcomeSeat[] = seatMeta.map(({ seat, team, result }) => ({
    seat,
    team,
    result,
  }));

  const outcome: Outcome = {
    seats: outcomeSeats,
    summaryKey,
    ...(stats ? { stats } : {}),
  };

  return { outcome, rankings, teamScores };
}
