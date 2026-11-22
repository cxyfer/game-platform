import type { TimeoutClass } from '@platform/game-sdk';

/** 有倒數的計時檔位 */
export type TimedPreset = 'fast' | 'standard' | 'relaxed';
/** 房間的計時設定：另外有「不計時」（MATCH-17），沒有任何倒數 */
export type TimingPreset = TimedPreset | 'untimed';

export interface TimingSpec {
  /** 各計時類別的基本秒數（毫秒） */
  base: Record<TimeoutClass, number>;
  /** 回應窗口最短持續時間（P-MATCH-13） */
  minWindowMs: number;
}

/** 計時檔位（PS-Q1：先用這組，P2 試玩後依數據調整；D-PLAT-06） */
export const TIMING: Record<TimedPreset, TimingSpec> = {
  fast: { base: { turn: 25_000, decision: 12_000, response: 5_000 }, minWindowMs: 1_500 },
  standard: { base: { turn: 40_000, decision: 20_000, response: 8_000 }, minWindowMs: 2_500 },
  relaxed: { base: { turn: 70_000, decision: 35_000, response: 12_000 }, minWindowMs: 3_000 },
};

/** 不計時的回應窗口最短持續時間（MATCH-13）：沿用標準檔位，避免窗口一閃而過洩漏誰能回應 */
export const UNTIMED_MIN_WINDOW_MS = TIMING.standard.minWindowMs;

export function isTimed(timing: TimingPreset): timing is TimedPreset {
  return timing !== 'untimed';
}

export function minWindowMs(timing: TimingPreset): number {
  return isTimed(timing) ? TIMING[timing].minWindowMs : UNTIMED_MIN_WINDOW_MS;
}

/** 每位玩家每局的時間銀行（P-MATCH-11） */
export const TIME_BANK_MS = 60_000;

export interface PacingSpec {
  /** 電腦在回應窗口的反應時間區間（P-MATCH-14：跟有沒有可用的牌無關） */
  botWindow: [number, number];
  /** 電腦在一般決策的反應時間區間 */
  botDecision: [number, number];
  /** 沒有真人的對局：電腦每個決策的固定間隔（P-BOT-05 加速，但留一點讓觀戰者看得懂） */
  allBotStep: number;
  /** 斷線寬限期（P-MATCH-20） */
  graceMs: number;
  /** 所有真人離線多久後中止對局（P-MATCH-24） */
  abandonMs: number;
  /** 每幾個指令寫一次快照（P-MATCH-05） */
  snapshotEvery: number;
}

export const DEFAULT_PACING: PacingSpec = {
  botWindow: [1_200, 2_400],
  botDecision: [700, 1_600],
  allBotStep: 350,
  graceMs: 30_000,
  abandonMs: 10 * 60_000,
  snapshotEvery: 50,
};
