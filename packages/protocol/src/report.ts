import { z } from 'zod';

/**
 * 結算報告的契約版本（REPORT-10）。與遊戲套件的 `SDK_VERSION` 各自獨立：外接遊戲伺服器不使用 SDK 套件，
 * 只依這份契約（`contracts/match-report.schema.json`）。報告格式改變要遞增，平台拒絕不支援的版本。
 */
export const MATCH_REPORT_FORMAT = 1;

const text = z.string().min(1).max(64);

/** 統計值：字串（類別）或有限數字（數值）；鍵與種類必須是遊戲宣告過的（REPORT-04） */
export const statValue = z.union([z.string().max(64), z.number()]);

export const reportParticipant = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('user'), userId: text }),
  z.strictObject({ kind: z.literal('bot'), level: z.enum(['easy', 'normal', 'hard']) }),
]);

export const reportSeat = z.strictObject({
  seat: z.int().min(0),
  participant: reportParticipant,
  /** 勝、負、和；作廢報告的每個座位都是 `none`（REPORT-08） */
  result: z.enum(['win', 'loss', 'draw', 'none']),
  /** 隊伍代號：同隊者相同，獨立者各自唯一；作廢報告沒有隊伍 */
  team: text.nullable(),
  stats: z.record(text, statValue),
});

/**
 * 結算報告的內容（REPORT-02、REPORT-03）。結算序號、結算時間與積分變化由平台在結算時指派，不是報告的欄位（REPORT-12），
 * 所以用 strict：多出的欄位整份拒絕。
 *
 * JSON Schema 不表達跨欄位的限制，這些限制在 `superRefine` 裡，兩邊都要遵守：
 * 座位編號是 0..n-1 各一次；`abandoned` 的每個座位都是 `none` 且沒有隊伍，`completed` 的座位都不是 `none` 且有隊伍；
 * `ranked` 與 `ladder` 同時有或同時沒有。
 */
export const matchReport = z
  .strictObject({
    format: z.literal(MATCH_REPORT_FORMAT),
    matchId: text,
    gameId: text,
    rulesVersion: text,
    rulesetId: text,
    /** 遊戲選項（規則組選項），形狀由遊戲決定 */
    options: z.unknown(),
    startedAt: z.int().min(0),
    endedAt: z.int().min(0),
    /** `completed`＝依遊戲結果正常結束；`abandoned`＝作廢（例如所有真人離線而中止） */
    endReason: z.enum(['completed', 'abandoned']),
    /** 開局時決定、之後不再改變的積分資格（REPORT-02a） */
    ranked: z.boolean(),
    ladder: z.strictObject({ family: text, seasonId: text }).nullable(),
    /** `versus`＝至少兩位真人且沒有電腦座位；`other`＝其餘（REPORT-07） */
    category: z.enum(['versus', 'other']),
    seats: z.array(reportSeat).min(1),
  })
  .superRefine((r, ctx) => {
    const bad = (message: string, path: Array<string | number> = []) => ctx.addIssue({ code: 'custom', message, path });
    r.seats.forEach((s, i) => {
      if (s.seat !== i) bad(`seats[${i}].seat must be ${i}`, ['seats', i, 'seat']);
      const none = s.result === 'none';
      if (r.endReason === 'abandoned' && (!none || s.team !== null)) bad('abandoned reports must have result none and no team', ['seats', i]);
      if (r.endReason === 'completed' && (none || s.team === null)) bad('completed reports must have a result and a team', ['seats', i]);
    });
    if (r.ranked !== (r.ladder !== null)) bad('ranked and ladder must be set together', ['ladder']);
  });

export type MatchReport = z.infer<typeof matchReport>;
export type ReportSeat = z.infer<typeof reportSeat>;
