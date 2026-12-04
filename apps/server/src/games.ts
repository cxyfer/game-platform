// 遊戲載入器（ADR-0005）：平台的建置產物不含遊戲，啟動時從 GAMES_DIR 載入遊戲套件
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GameRegistry, type Logger } from '@platform/core';
import { REPORT_TEXT_MAX, SDK_VERSION, achievementProblems, gameManifest, isReportText, resumeProblems, rulesetProblems, type GameServerEntry } from '@platform/game-sdk';
import { PLATFORM_PATHS } from '@platform/protocol/routes';
import { DEV_GAMES } from './dev-games';

export interface LoadedGame {
  id: string;
  version: string;
  entry: GameServerEntry;
  reservedNames: string[];
  /** 前端檔案；開發模式直接引用原始碼時沒有（前端由 Vite 自己引用） */
  client: { dir: string; script: string; styles: string[] } | null;
}

/** 開發模式的遊戲：workspace 內的原始碼，不經過遊戲套件 */
export interface DevGame {
  id: string;
  entry: GameServerEntry;
  reservedNames: string[];
}

export interface GameSource {
  /** 遊戲套件目錄；每個子目錄一款遊戲 */
  gamesDir?: string;
  /** production 一律只從 GAMES_DIR 載入，不使用 workspace 原始碼 */
  production: boolean;
}

/**
 * 載入所有遊戲。有 GAMES_DIR 就只讀遊戲套件；沒有的話，開發與測試用 workspace 原始碼，
 * production 則以零款遊戲啟動並警告（D-PLAT-33）。
 */
export async function loadGames(src: GameSource, log: Logger): Promise<LoadedGame[]> {
  if (src.gamesDir) return loadPackages(resolve(src.gamesDir), log);
  if (src.production || !DEV_GAMES) {
    log.warn('GAMES_DIR is not set; starting without any game');
    return [];
  }
  const games = await DEV_GAMES();
  return games.map((g) => ({ ...g, entry: checkServerEntry(g.entry, g.id), version: 'dev', client: null }));
}

/** 一個套件有問題只跳過它，其他遊戲照常載入（D-PLAT-30） */
async function loadPackages(root: string, log: Logger): Promise<LoadedGame[]> {
  if (!existsSync(root)) {
    log.error('GAMES_DIR does not exist; starting without any game', { dir: root });
    return [];
  }
  const out: LoadedGame[] = [];
  for (const name of readdirSync(root).sort()) {
    const dir = join(root, name);
    if (name.startsWith('.') || !statSync(dir).isDirectory()) continue;
    try {
      // 目錄名稱必須等於 id，所以 id 不會重複
      const g = await loadPackage(dir, name);
      out.push(g);
      log.info('game loaded', { id: g.id, version: g.version, rulesVersions: g.entry.modules.map((m) => m.module.rulesVersion) });
    } catch (e) {
      log.error('game package skipped', { dir, error: (e as Error)?.message ?? String(e) });
    }
  }
  if (!out.length) log.warn('no game package found', { dir: root });
  return out;
}

async function loadPackage(dir: string, name: string): Promise<LoadedGame> {
  const manifestPath = join(dir, 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error('manifest.json is missing');
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    throw new Error('manifest.json is not valid JSON');
  }
  const parsed = gameManifest.safeParse(raw);
  if (!parsed.success) throw new Error(`invalid manifest: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  const m = parsed.data;
  if (m.format !== SDK_VERSION) throw new Error(`unsupported package format ${m.format} (platform supports ${SDK_VERSION})`);
  if (m.id !== name) throw new Error(`directory name "${name}" does not match game id "${m.id}"`);
  // 遊戲放在 /<gameId>，不能跟平台自己的路徑撞名（D-PLAT-37）
  if ((PLATFORM_PATHS as readonly string[]).includes(m.id)) throw new Error(`game id "${m.id}" is reserved by the platform`);
  const clientDir = join(dir, 'client');
  for (const f of [m.client.script, ...m.client.styles]) {
    if (!existsSync(join(clientDir, f))) throw new Error(`client file is missing: ${f}`);
  }
  const serverFile = join(dir, 'server', m.server);
  if (!existsSync(serverFile)) throw new Error(`server entry is missing: ${m.server}`);
  const mod = (await import(pathToFileURL(serverFile).href)) as { default?: unknown };
  return {
    id: m.id,
    version: m.version,
    entry: checkServerEntry(mod.default, m.id),
    reservedNames: m.reservedNames,
    client: { dir: clientDir, script: m.client.script, styles: m.client.styles },
  };
}

const MODULE_FNS = ['setup', 'pending', 'apply', 'view', 'redact', 'onTimeout', 'outcome'] as const;

/**
 * 規則版本、規則組與統計鍵的識別字會進入結算報告，必須符合報告契約的長度限制（SDK-07c）；成就宣告也在這裡檢查（SDK-08a）：
 * 載入時擋下，避免對局終局時才發現報告不合法。統計鍵不能重複，否則統計的種類不明確。
 */
function checkIdentifiers(module: GameServerEntry['modules'][number]['module']): void {
  if (!isReportText(module.rulesVersion)) throw new Error(`module.rulesVersion must be 1 to ${REPORT_TEXT_MAX} characters`);
  for (const r of module.rulesets) {
    if (!isReportText(r?.id)) throw new Error(`ruleset id must be 1 to ${REPORT_TEXT_MAX} characters`);
    if (!isReportText(r?.family)) throw new Error(`ruleset family of "${r.id}" must be 1 to ${REPORT_TEXT_MAX} characters`);
    const rsProblems = rulesetProblems(r);
    if (rsProblems.length) throw new Error(`invalid ruleset: ${rsProblems.join('; ')}`);
  }
  if (module.statKeys !== undefined) {
    if (!Array.isArray(module.statKeys)) throw new Error('module.statKeys must be an array');
    const seen = new Set<string>();
    for (const k of module.statKeys) {
      if (!isReportText(k?.key)) throw new Error(`statKeys key must be 1 to ${REPORT_TEXT_MAX} characters`);
      if (seen.has(k.key)) throw new Error(`statKeys has duplicate key "${k.key}"`);
      seen.add(k.key);
    }
  }
  // 成就的計算不能丟錯（會使結算交易回滾），不合法的宣告在這裡擋下（SDK-08a）
  const problems = achievementProblems(module.achievements, module.statKeys);
  if (problems.length) throw new Error(`invalid achievements: ${problems.join('; ')}`);
  // 續玩層級：補位續玩是保留的名稱，不能宣告（SDK-09a）
  const resume = resumeProblems(module.resume);
  if (resume.length) throw new Error(`invalid resume: ${resume.join('; ')}`);
  // 快捷短語（CHAT-02a）：若宣告須為非空陣列、無重複、每項長度 1～32 字元
  if (module.quickPhrases !== undefined) {
    if (!Array.isArray(module.quickPhrases) || module.quickPhrases.length === 0) {
      throw new Error('module.quickPhrases must be a non-empty array');
    }
    const seen = new Set<string>();
    for (const p of module.quickPhrases) {
      if (typeof p !== 'string' || p.length === 0 || p.length > 32) {
        throw new Error('module.quickPhrases items must be 1 to 32 characters');
      }
      if (seen.has(p)) throw new Error(`module.quickPhrases has duplicate phrase "${p}"`);
      seen.add(p);
    }
  }
}

/** 入口的形狀檢查：型別在執行期不存在，載入陌生套件時至少確認合約的骨架 */
export function checkServerEntry(x: unknown, id: string): GameServerEntry {
  const e = x as Partial<GameServerEntry> | undefined;
  if (!e || !Array.isArray(e.modules) || e.modules.length === 0) throw new Error('server entry must export default { modules: [...] }');
  for (const { module, bots } of e.modules) {
    if (!module || module.id !== id) throw new Error(`module id must be "${id}"`);
    if (typeof module.rulesVersion !== 'string' || !Array.isArray(module.rulesets) || !module.rulesets.length) {
      throw new Error('module needs rulesVersion and rulesets');
    }
    for (const fn of MODULE_FNS) if (typeof module[fn] !== 'function') throw new Error(`module.${fn} is not a function`);
    if (module.legal !== undefined && typeof module.legal !== 'function') throw new Error('module.legal must be a function');
    if (module.sampleCommand !== undefined && typeof module.sampleCommand !== 'function') throw new Error('module.sampleCommand must be a function');
    if (typeof module.legal !== 'function' && typeof module.sampleCommand !== 'function') {
      throw new Error('module needs legal or sampleCommand');
    }
    if (typeof module.commandSchema?.safeParse !== 'function') throw new Error('module.commandSchema must be a zod schema');
    if (!bots || bots.gameId !== id || typeof bots.policies !== 'object') throw new Error(`bots.gameId must be "${id}"`);
    checkIdentifiers(module);
  }
  return e as GameServerEntry;
}

/** 依載入順序註冊；同一款遊戲的最後一個版本是新對局用的版本 */
export function buildRegistry(games: LoadedGame[]): GameRegistry {
  const r = new GameRegistry();
  for (const g of games) for (const { module, bots } of g.entry.modules) r.register(module, bots);
  return r;
}
