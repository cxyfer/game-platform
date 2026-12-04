import type { GameModule } from '@platform/game-sdk';
import type { PublicConfig } from '@platform/protocol';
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
const GAME_STYLES: Record<string, string[]> = {};

/** 篩選至少有一個可計分規則組的遊戲（RATE-03c） */
export function rankedGames<T extends { rulesets: ReadonlyArray<{ rankedEligible: boolean }> }>(games: readonly T[]): T[] {
  return games.filter((g) => g.rulesets.some((r) => r.rankedEligible));
}

/** 檢查某款遊戲是否有登記外部樣式表 URL（PKG-06） */
export function hasGameStyles(gameId: string): boolean {
  return (GAME_STYLES[gameId]?.length ?? 0) > 0;
}

/** 登記遊戲樣式表路徑，供對局與重播頁面按需掛載（PKG-06） */
export function registerGameStyles(gameId: string, styles: readonly string[]): void {
  GAME_STYLES[gameId] = [...styles];
}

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

/** 進入特定遊戲的對局或重播時掛載該遊戲的樣式表，等待載入完成避免 FOUC（PKG-06） */
export async function mountGameStyles(gameId: string): Promise<void> {
  const styles = GAME_STYLES[gameId] ?? [];
  if (!styles.length || typeof document === 'undefined') return;
  const attachListeners = (el: HTMLLinkElement, done: () => void) => {
    if (typeof el.addEventListener === 'function') {
      el.addEventListener('load', done, { once: true });
      el.addEventListener('error', done, { once: true });
    } else {
      el.onload = done;
      el.onerror = done;
    }
  };
  await Promise.all(
    styles.map(
      (href) =>
        new Promise<void>((resolve) => {
          const existing = document.querySelector(`link[rel="stylesheet"][data-game-style="${CSS.escape(gameId)}"][href="${CSS.escape(href)}"]`) as HTMLLinkElement | null;
          if (existing) {
            if (existing.dataset.loaded === '1' || ('sheet' in existing && existing.sheet)) {
              existing.dataset.loaded = '1';
              resolve();
              return;
            }
            let settled = false;
            const done = () => {
              if (settled) return;
              settled = true;
              existing.dataset.loaded = '1';
              resolve();
            };
            attachListeners(existing, done);
            return;
          }
          const link = document.createElement('link');
          link.rel = 'stylesheet';
          link.href = href;
          link.dataset.gameStyle = gameId;
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            link.dataset.loaded = '1';
            resolve();
          };
          attachListeners(link, done);
          document.head.append(link);
          // 已經有快取或非瀏覽器測試環境（沒有載入事件）時避免永久掛住
          if ('sheet' in link && link.sheet) done();
        }),
    ),
  );
}

/** 離開特定遊戲的對局或重播時卸載其樣式表（PKG-06） */
export function unmountGameStyles(gameId: string): void {
  if (typeof document === 'undefined') return;
  const links = document.querySelectorAll(`link[rel="stylesheet"][data-game-style="${CSS.escape(gameId)}"]`);
  for (const el of links) el.remove();
}

/**
 * 開機時載入所有遊戲的 JS 入口，完成後才畫畫面。一款遊戲載入失敗不影響其他遊戲與平台頁面；
 * 樣式表 URL 只登記於 GAME_STYLES，待進入該遊戲對局或重播時才掛載（PKG-06）。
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
        registerGameStyles(g.id, g.styles);
        const mod = (await import(/* @vite-ignore */ g.script)) as { default: GameClientEntry };
        registerGame(mod.default);
      } catch (e) {
        console.error(`failed to load game ${g.id}@${g.version}`, e);
      }
    }),
  );
}
