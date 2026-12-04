import type { GameModule } from '@platform/game-sdk';
import type { GameClientEntry, GameClientModule, Locale } from '@platform/ui-kit';
import { registerMessages } from './i18n/tables';
import { exposeShared } from './shared';

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyClient = GameClientModule<any, any, any>;
type AnyRules = GameModule<any, any, any, any>;
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * 前端可用的遊戲：GameClientModule（畫面）＋ GameModule（只用 legal 與重播，D-PLAT-14）。
 * 平台外殼只透過這兩個介面接觸遊戲；遊戲在開機時載入（ADR-0005），之後這兩張表不再變動。
 */
export const GAME_CLIENTS: Record<string, AnyClient> = {};
/** 每款遊戲的最新規則版本 */
export const GAME_RULES: Record<string, AnyRules> = {};
const RULES_BY_VERSION = new Map<string, AnyRules>();
const PRELOADED = new Map<string, Promise<void>>();

/** 對局與重播固定在開局版本（P-MATCH-06）；前端沒有那個版本時回 undefined */
export function rulesFor(gameId: string, rulesVersion: string): AnyRules | undefined {
  return RULES_BY_VERSION.get(`${gameId}@${rulesVersion}`);
}

/** 在前端計算合法指令；省略 `legal` 的模組安全回傳空陣列（SDK-10） */
export function legalCommands(rulesModule: AnyRules | undefined, view: unknown, seat: number): unknown[] {
  if (!rulesModule?.legal) return [];
  try {
    return rulesModule.legal(view, seat) as unknown[];
  } catch {
    return [];
  }
}

/** 預先載入遊戲的字型與圖像（不阻塞渲染，同一款遊戲只觸發一次） */
export function preloadGame(gameId: string): Promise<void> {
  const existing = PRELOADED.get(gameId);
  if (existing) return existing;
  const client = GAME_CLIENTS[gameId];
  if (!client?.preload) return Promise.resolve();
  const task = Promise.resolve()
    .then(() => client.preload?.())
    .catch((e) => {
      console.warn(`failed to preload game ${gameId}`, e);
    });
  PRELOADED.set(gameId, task);
  return task;
}

/** 依指定 gameId 選擇遊戲，無效或未指定時安全退回第一款（0 款時回 undefined） */
export function pickGame<T extends { id: string }>(games: readonly T[], preferredId?: string | null): T | undefined {
  if (!games.length) return undefined;
  if (preferredId) {
    const found = games.find((g) => g.id === preferredId);
    if (found) return found;
  }
  return games[0];
}

/** 依序嘗試指定遊戲與已安裝遊戲的 formatStat，無遊戲或無對應翻譯時原樣回傳 */
export function formatGameStat(
  games: ReadonlyArray<{ id: string }>,
  key: string,
  value: string,
  locale: Locale,
  preferredIds: ReadonlyArray<string | null | undefined> = [],
): string {
  const order: string[] = [];
  for (const id of preferredIds) {
    if (id && !order.includes(id)) order.push(id);
  }
  for (const g of games) {
    if (!order.includes(g.id)) order.push(g.id);
  }
  for (const id of order) {
    const formatted = GAME_CLIENTS[id]?.formatStat?.(key, value, locale);
    if (formatted !== undefined && formatted !== value) return formatted;
  }
  return value;
}

/** 伺服器注入 index.html 的遊戲清單（D-PLAT-32） */
interface GameAsset {
  id: string;
  version: string;
  script: string;
  styles: string[];
}

export function registerGame(entry: GameClientEntry): void {
  const { client, rules } = entry;
  if (!client?.id || !client.Table || !Array.isArray(rules) || !rules.length) throw new Error('invalid game client entry');
  GAME_CLIENTS[client.id] = client;
  PRELOADED.delete(client.id);
  for (const r of rules) RULES_BY_VERSION.set(`${r.id}@${r.rulesVersion}`, r);
  GAME_RULES[client.id] = rules[rules.length - 1]!;
  registerMessages(client.messages);
}

function readGameList(): GameAsset[] {
  const text = document.getElementById('platform-games')?.textContent;
  if (!text) return [];
  try {
    return JSON.parse(text) as GameAsset[];
  } catch {
    return [];
  }
}

/** 伺服器沒注入樣式連結時（例如前端放在別處）自己補上 */
function ensureStyle(href: string): void {
  if (document.querySelector(`link[rel="stylesheet"][href="${CSS.escape(href)}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.append(link);
}

/**
 * 開機時載入所有遊戲，完成後才畫畫面。一款遊戲載入失敗不影響其他遊戲與平台頁面；
 * 開發模式（Vite 直接提供 index.html，沒有注入清單）改用 workspace 內的原始碼。
 */
export async function loadGames(): Promise<void> {
  exposeShared();
  const list = readGameList();
  if (!list.length && import.meta.env.DEV) {
    const { DEV_GAMES } = await import('./dev-games');
    for (const e of DEV_GAMES) registerGame(e);
    return;
  }
  await Promise.all(
    list.map(async (g) => {
      try {
        for (const s of g.styles) ensureStyle(s);
        const mod = (await import(/* @vite-ignore */ g.script)) as { default: GameClientEntry };
        registerGame(mod.default);
      } catch (e) {
        console.error(`failed to load game ${g.id}@${g.version}`, e);
      }
    }),
  );
}
