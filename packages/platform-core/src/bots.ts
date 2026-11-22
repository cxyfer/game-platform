import { makeRng, rngStateFromSeed, type BotLevel, type SeatId } from '@platform/game-sdk';
import type { GameRegistry } from './registry';

export interface BotRequest {
  gameId: string;
  rulesVersion: string;
  level: BotLevel;
  view: unknown;
  seat: SeatId;
  legal: unknown[];
  budgetMs: number;
  /** 由 match 的 seed 衍生，讓電腦的隨機不可被外部預測 */
  rngSeed: number[];
}

/** 電腦玩家的執行環境（P-BOT-01～03）；實作可以是同一執行緒或 worker pool */
export interface BotRunner {
  decide(req: BotRequest): Promise<unknown>;
  close(): Promise<void>;
}

/** 在同一執行緒執行的版本：測試、或沒有 worker 可用時使用 */
export class InlineBotRunner implements BotRunner {
  constructor(private registry: GameRegistry) {}
  async decide(req: BotRequest): Promise<unknown> {
    return runBot(this.registry, req);
  }
  async close() {}
}

export function runBot(registry: GameRegistry, req: BotRequest): unknown {
  const policy = registry.policy(req.gameId, req.rulesVersion, req.level);
  if (!policy) throw new Error(`no bot for ${req.gameId}@${req.rulesVersion}`);
  const rng = makeRng(rngStateFromSeed(new Uint8Array(req.rngSeed)));
  return policy.decide({ view: req.view, seat: req.seat, legal: req.legal, budgetMs: req.budgetMs, rng });
}

/** 各等級的時間預算（D-BOT-04） */
export const BOT_BUDGET_MS: Record<BotLevel, number> = { easy: 50, normal: 200, hard: 1500 };
