import type { GameModule, ResumeLevel } from './types';

/** 遊戲實際生效的續玩層級：沒有宣告就是不支援（SDK-09）。`substitute` 在載入時已被拒絕，不會走到這裡 */
export function resumeLevelOf(module: Pick<GameModule<any, any, any, any>, 'resume'>): 'none' | 'suspend' {
  return module.resume === 'suspend' ? 'suspend' : 'none';
}

/** 續玩層級宣告的問題；空陣列表示合格（SDK-09、SDK-09a） */
export function resumeProblems(level: unknown): string[] {
  if (level === undefined || level === 'none' || level === 'suspend') return [];
  if (level === 'substitute') return ['resume level "substitute" is reserved and cannot be declared'];
  return [`resume must be "none" or "suspend", got ${JSON.stringify(level)}`];
}

export type { ResumeLevel };
