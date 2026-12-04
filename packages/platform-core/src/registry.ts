import { resolveBotLevel, type BotLevel, type BotProvider, type GameModule } from '@platform/game-sdk';
import { externalModule, type ExternalGame } from './external';

// 平台只依賴 GameModule 介面，不 import 任何遊戲型別（SPEC §2）
export type AnyModule = GameModule<any, any, any, any>;

export interface RegisteredGame {
  module: AnyModule;
  bots: BotProvider<any, any>;
  /** 外接遊戲（EXT-01）：模組只有宣告、沒有規則，對局由遊戲伺服器執行 */
  external?: ExternalGame;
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

  /** 註冊外接遊戲（EXT-01）：沒有電腦，規則組都不是積分資格 */
  registerExternal(game: ExternalGame): void {
    const module = externalModule(game);
    const versions = this.games.get(module.id) ?? new Map();
    versions.set(module.rulesVersion, { module, bots: { gameId: module.id, policies: {} }, external: game });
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

  policy(gameId: string, rulesVersion: string, level: BotLevel, rulesetId?: string) {
    const g = this.get(gameId, rulesVersion);
    if (!g) return null;
    const allowed = rulesetId ? g.module.rulesets.find((r) => r.id === rulesetId)?.botLevels : undefined;
    if (allowed) {
      const first = resolveBotLevel(level, allowed);
      const order: BotLevel[] = [first, ...(['normal', 'easy'] as const).filter((x) => x !== first && allowed.includes(x))];
      for (const l of order) if (g.bots.policies[l]) return g.bots.policies[l]!;
      return null;
    }
    return g.bots.policies[level] ?? g.bots.policies.normal ?? g.bots.policies.easy ?? null;
  }
}
