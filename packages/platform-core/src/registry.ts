import type { BotLevel, BotProvider, GameModule } from '@platform/game-sdk';

// 平台只依賴 GameModule 介面，不 import 任何遊戲型別（SPEC §2）
export type AnyModule = GameModule<any, any, any, any>;

export interface RegisteredGame {
  module: AnyModule;
  bots: BotProvider<any, any>;
}

/** 依 (id, rulesVersion) 查找遊戲模組（GAME_MODULE §8） */
export class GameRegistry {
  private games = new Map<string, Map<string, RegisteredGame>>();
  private latest = new Map<string, string>();

  register(module: AnyModule, bots: BotProvider<any, any>): void {
    if (bots.gameId !== module.id) throw new Error(`bot provider ${bots.gameId} does not match ${module.id}`);
    const versions = this.games.get(module.id) ?? new Map();
    versions.set(module.rulesVersion, { module, bots });
    this.games.set(module.id, versions);
    this.latest.set(module.id, module.rulesVersion);
  }

  /** 新對局用最新版本 */
  current(id: string): RegisteredGame | null {
    const v = this.latest.get(id);
    return v ? (this.games.get(id)?.get(v) ?? null) : null;
  }

  /** 進行中與重播的對局固定在開局版本（P-MATCH-06）；沒有就回 null */
  get(id: string, rulesVersion: string): RegisteredGame | null {
    return this.games.get(id)?.get(rulesVersion) ?? null;
  }

  list(): AnyModule[] {
    return [...this.latest.entries()].map(([id, v]) => this.games.get(id)!.get(v)!.module);
  }

  ruleset(gameId: string, rulesetId: string) {
    return this.current(gameId)?.module.rulesets.find((r) => r.id === rulesetId) ?? null;
  }

  policy(gameId: string, rulesVersion: string, level: BotLevel) {
    const g = this.get(gameId, rulesVersion);
    if (!g) return null;
    return g.bots.policies[level] ?? g.bots.policies.normal ?? g.bots.policies.easy ?? null;
  }
}
