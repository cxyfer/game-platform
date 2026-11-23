import { achievementProblems, isReportText, REPORT_TEXT_MAX } from '@platform/game-sdk';
import { externalGameDescriptor, type ExternalGameDescriptor } from '@platform/protocol';
import { PLATFORM_PATHS } from '@platform/protocol/routes';
import { z } from 'zod';
import type { AnyModule } from './registry';
import type { Logger } from './util';

/** 一款已註冊的外接遊戲：描述資料加上從環境變數取得的共用密鑰（EXT-01） */
export interface ExternalGame {
  descriptor: ExternalGameDescriptor;
  secret: string;
}

export interface LoadExternalOptions {
  /** 保存密鑰的環境變數；密鑰不進描述資料檔，也不進資料庫（設計第 1 點） */
  env: Record<string, string | undefined>;
  /** 已被佔用的遊戲 id（託管遊戲） */
  reservedIds: ReadonlySet<string>;
  /** 開發環境允許 http://localhost 與 127.0.0.1 */
  allowLocalhostHttp: boolean;
  log: Logger;
}

export const MIN_SECRET_LENGTH = 32;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function checkUrl(name: string, value: string, allowLocalhostHttp: boolean): void {
  const url = new URL(value);
  if (url.protocol === 'https:') return;
  if (url.protocol === 'http:' && allowLocalhostHttp && LOCAL_HOSTS.has(url.hostname)) return;
  throw new Error(`${name} must be https`);
}

/** 描述資料的語意檢查（形狀已經由 zod 檢查過）：任何問題都丟出錯誤，由呼叫端整款跳過 */
function check(d: ExternalGameDescriptor, opts: LoadExternalOptions, taken: Set<string>): string {
  if (opts.reservedIds.has(d.id) || taken.has(d.id)) throw new Error(`game id "${d.id}" is already taken`);
  if ((PLATFORM_PATHS as readonly string[]).includes(d.id)) throw new Error(`game id "${d.id}" is reserved by the platform`);
  const secret = opts.env[d.secretEnv];
  if (!secret || secret.length < MIN_SECRET_LENGTH) throw new Error(`secret in ${d.secretEnv} is missing or shorter than ${MIN_SECRET_LENGTH} characters`);
  checkUrl('startUrl', d.startUrl, opts.allowLocalhostHttp);
  checkUrl('playUrl', d.playUrl, opts.allowLocalhostHttp);

  const rulesetIds = new Set<string>();
  for (const r of d.rulesets) {
    if (rulesetIds.has(r.id)) throw new Error(`duplicate ruleset id "${r.id}"`);
    rulesetIds.add(r.id);
  }
  const statKeys = new Set<string>();
  for (const k of d.statKeys) {
    if (!isReportText(k.key)) throw new Error(`statKeys key must be 1 to ${REPORT_TEXT_MAX} characters`);
    if (statKeys.has(k.key)) throw new Error(`duplicate stat key "${k.key}"`);
    statKeys.add(k.key);
  }
  const problems = achievementProblems(d.achievements, d.statKeys);
  if (problems.length) throw new Error(`invalid achievements: ${problems.join('; ')}`);

  // 外接遊戲沒有前端 bundle，字串由描述資料帶來：用到的每個 key 兩種語系都要有，而且只能是這款遊戲自己的 key，
  // 否則描述資料可以蓋掉平台的字串（例如把平台的按鈕文字換掉）
  const needed = [...d.rulesets.map((r) => r.nameKey), ...d.statKeys.map((k) => k.labelKey), ...d.achievements.flatMap((a) => [a.nameKey, a.descriptionKey])];
  for (const locale of ['zh-TW', 'en'] as const) {
    const table = d.messages[locale];
    const missing = needed.filter((k) => typeof table[k] !== 'string');
    if (missing.length) throw new Error(`messages.${locale} is missing: ${missing.join(', ')}`);
    const foreign = Object.keys(table).filter((k) => !k.startsWith(`${d.id}.`));
    if (foreign.length) throw new Error(`messages.${locale} keys must have the prefix "${d.id}.": ${foreign.join(', ')}`);
  }
  return secret;
}

/**
 * 載入外接遊戲的描述資料（EXT-01、EXT-01a）：`raw` 是描述資料檔解析後的 JSON，必須是陣列；
 * 每款遊戲各自檢查，不合法的整款跳過並記錄錯誤，其他照常。錯誤訊息不含密鑰。
 */
export function loadExternalGames(raw: unknown, opts: LoadExternalOptions): ExternalGame[] {
  if (!Array.isArray(raw)) {
    opts.log.error('external games file must contain an array; no external game loaded');
    return [];
  }
  const out: ExternalGame[] = [];
  const taken = new Set<string>();
  for (const item of raw) {
    const id = typeof (item as { id?: unknown } | null)?.id === 'string' ? (item as { id: string }).id : null;
    try {
      const parsed = externalGameDescriptor.safeParse(item);
      if (!parsed.success) throw new Error(`invalid descriptor: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
      const secret = check(parsed.data, opts, taken);
      taken.add(parsed.data.id);
      out.push({ descriptor: parsed.data, secret });
      opts.log.info('external game loaded', { id: parsed.data.id, rulesVersion: parsed.data.rulesVersion });
    } catch (e) {
      opts.log.error('external game skipped', { id, error: (e as Error).message });
    }
  }
  return out;
}

const noRules = (id: string) => (): never => {
  throw new Error(`external game "${id}" has no rules on the platform`);
};

/**
 * 外接遊戲在註冊表裡的樣子：只有宣告（規則組、統計鍵、成就、規則版本）的模組，沒有規則。
 * 房間、遊戲清單、玩家資料、個人頁、成就目錄與統計鍵驗證都讀註冊表，所以不必知道外接遊戲的存在；
 * 規則函式一律丟錯：外接遊戲不會有對局 actor，走到那裡是 bug，要立刻暴露。
 */
export function externalModule(game: ExternalGame): AnyModule {
  const { descriptor: d } = game;
  const fail = noRules(d.id);
  return {
    id: d.id,
    rulesVersion: d.rulesVersion,
    rulesets: d.rulesets.map((r) => ({ id: r.id, family: r.family, nameKey: r.nameKey, seats: r.seats, options: z.strictObject({}), rankedEligible: false })),
    statKeys: d.statKeys,
    achievements: d.achievements,
    commandSchema: z.never(),
    setup: fail,
    pending: fail,
    apply: fail,
    view: fail,
    redact: fail,
    legal: fail,
    onTimeout: fail,
    outcome: fail,
    hiddenFacts: () => [],
  } as AnyModule;
}
