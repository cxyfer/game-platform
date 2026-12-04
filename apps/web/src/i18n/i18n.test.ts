// PRD G8：繁中與英文完全對等。這裡檢查四件事：
// 1. 平台與遊戲字串表兩種語系的 key 一致
// 2. 同一個 key 在兩種語系的插值參數 {x} 一致
// 3. 程式碼裡寫死的 t('…') key 都存在
// 4. 伺服器、平台核心、規則模組會回傳的錯誤碼都有對應訊息
// 遊戲不寫死：repo 內 games/<id>/bundle/src/client.ts 的每一款遊戲都會被檢查，字串 key 以 `<id>.` 開頭。
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { QUICK_PHRASES } from '@platform/protocol/phrases';
import type { GameClientEntry, Messages } from '@platform/ui-kit';
import { describe, expect, it } from 'vitest';
import { PLATFORM_MESSAGES } from './messages';

const ROOT = fileURLToPath(new URL('../../../..', import.meta.url));
type Table = Record<'zh-TW' | 'en', Messages>;

// 每款遊戲的前端入口；id 取自資料夾名稱，必須與遊戲的 client.id 相同
const GAMES = Object.entries(import.meta.glob<{ default: GameClientEntry }>('../../../../games/*/bundle/src/client.ts', { eager: true })).map(([path, mod]) => ({
  id: path.match(/games\/([^/]+)\/bundle/)![1]!,
  clientId: mod.default.client.id,
  quickPhrases: mod.default.client.quickPhrases,
  messages: mod.default.client.messages as Table,
  rules: mod.default.rules,
}));
const TABLES: Record<string, Table> = { platform: PLATFORM_MESSAGES, ...Object.fromEntries(GAMES.map((g) => [g.id, g.messages])) };
const ALL = {
  'zh-TW': Object.assign({}, ...Object.values(TABLES).map((t) => t['zh-TW'])) as Messages,
  en: Object.assign({}, ...Object.values(TABLES).map((t) => t.en)) as Messages,
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}
const source = (...dirs: string[]) => dirs.flatMap((d) => walk(join(ROOT, d))).map((p) => ({ path: relative(ROOT, p), text: readFileSync(p, 'utf8') }));
// 同一參數在句中出現幾次可以不同（語序差異），只比對集合
const params = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();

describe('i18n 對等（G8）', () => {
  for (const [name, table] of Object.entries(TABLES)) {
    it(`${name}：兩種語系的 key 完全一致`, () => {
      const zh = Object.keys(table['zh-TW']).sort();
      const en = Object.keys(table.en).sort();
      expect(en.filter((k) => !zh.includes(k)), 'en 多出的 key').toEqual([]);
      expect(zh.filter((k) => !en.includes(k)), 'en 缺少的 key').toEqual([]);
    });

    it(`${name}：插值參數一致、沒有空字串`, () => {
      const bad: string[] = [];
      for (const [k, zh] of Object.entries(table['zh-TW'])) {
        const en = table.en[k];
        if (en === undefined) continue;
        if (!zh.trim() || !en.trim()) bad.push(`${k}: 空字串`);
        if (params(zh).join() !== params(en).join()) bad.push(`${k}: {${params(zh)}} ≠ {${params(en)}}`);
      }
      expect(bad).toEqual([]);
    });
  }

  it('repo 內至少有一款遊戲，資料夾名稱與遊戲 id 一致，字串 key 都以 <id>. 開頭', () => {
    expect(GAMES.length).toBeGreaterThan(0);
    for (const g of GAMES) {
      expect(g.clientId).toBe(g.id);
      const stray = Object.keys(g.messages['zh-TW']).filter((k) => !k.startsWith(`${g.id}.`));
      expect(stray, `${g.id} 的字串 key 要有前綴`).toEqual([]);
    }
  });

  it('平台與遊戲字串沒有互相覆蓋', () => {
    for (const g of GAMES) {
      const clash = Object.keys(PLATFORM_MESSAGES['zh-TW']).filter((k) => k in g.messages['zh-TW']);
      expect(clash, g.id).toEqual([]);
    }
  });

  it('[SDK-06] 遊戲宣告的玩家資料欄位，標題、用途說明與每個選項都有繁中與英文字串', () => {
    let fields = 0;
    for (const g of GAMES) {
      for (const f of g.rules.at(-1)?.playerFields ?? []) {
        fields++;
        const keys = [f.labelKey, f.hintKey, ...f.options.map((o) => `${f.labelKey}.${o}`)];
        for (const locale of ['zh-TW', 'en'] as const) expect(keys.filter((k) => !(k in g.messages[locale])), `${g.id} ${f.key} ${locale}`).toEqual([]);
      }
    }
    // 驗證遊戲至少宣告一個欄位，這個檢查才有意義
    expect(fields).toBeGreaterThan(0);
  });

  it('[SDK-07] 遊戲宣告的統計鍵，顯示名稱都有繁中與英文字串', () => {
    let keys = 0;
    for (const g of GAMES) {
      for (const k of g.rules.at(-1)?.statKeys ?? []) {
        keys++;
        for (const locale of ['zh-TW', 'en'] as const) expect(k.labelKey in g.messages[locale], `${g.id} ${k.key} ${locale}`).toBe(true);
      }
    }
    expect(keys).toBeGreaterThan(0);
  });

  it('[SDK-08] 遊戲宣告的成就，名稱與說明都有繁中與英文字串', () => {
    let defs = 0;
    for (const g of GAMES) {
      for (const a of g.rules.at(-1)?.achievements ?? []) {
        defs++;
        for (const locale of ['zh-TW', 'en'] as const) for (const key of [a.nameKey, a.descriptionKey]) expect(key in g.messages[locale], `${g.id} ${a.id} ${key} ${locale}`).toBe(true);
      }
    }
    expect(defs).toBeGreaterThan(0);
  });

  it('[ACH-08] 平台成就的名稱與說明都有繁中與英文字串（key 是 ach.platform.<id> 與 ach.platform.<id>.desc）', () => {
    // 平台成就定義在平台核心；前端不依賴伺服器套件，所以從原始碼取出識別字
    const text = readFileSync(join(ROOT, 'packages/platform-core/src/achievements.ts'), 'utf8');
    const ids = [...text.matchAll(/\bplatform\('([a-z][a-z-]*)',/g)].map((m) => m[1]!);
    expect(ids.length).toBeGreaterThanOrEqual(4);
    for (const id of ids) for (const locale of ['zh-TW', 'en'] as const) for (const key of [`ach.platform.${id}`, `ach.platform.${id}.desc`]) expect(key in PLATFORM_MESSAGES[locale], `${key} ${locale}`).toBe(true);
  });

  it('程式碼裡寫死的 key 都有字串', () => {
    const files = source('apps/web/src', ...GAMES.map((g) => `games/${g.id}/client/src`));
    const missing: string[] = [];
    for (const f of files) {
      // t('a.b') / tt('a.b') / translate(locale, 'a.b') / messageKey: 'a.b' / labelKey: 'a.b'
      const re = /(?:\b(?:t|tt)\(|translate\([^,]+,\s*|(?:messageKey|labelKey|nameKey):\s*)'([a-z][\w-]*(?:\.[\w-]+)+)'/g;
      for (const m of f.text.matchAll(re)) {
        const key = m[1]!;
        if (!(key in ALL['zh-TW'])) missing.push(`${f.path}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('伺服器會回的錯誤碼都有 platform.err.* 字串', () => {
    const files = source('apps/server/src', 'packages/platform-core/src');
    const codes = new Set<string>();
    const re = /(?:HttpError\(\d+,\s*|LobbyError\(|IdentityError\(|ERR\(|fail\(c,\s*\d+,\s*|\bcode:\s*)'([a-z][a-z-]+)'/g;
    for (const f of files) for (const m of f.text.matchAll(re)) codes.add(m[1]!);
    // 由遊戲模組自己翻譯（messageKey 是 <gameId>.err.*）
    for (const c of ['bad-command', 'illegal']) codes.delete(c);
    expect(codes.size).toBeGreaterThan(20);
    const missing = [...codes].filter((c) => !(`platform.err.${c}` in ALL['zh-TW'])).sort();
    expect(missing).toEqual([]);
  });

  it('規則模組會回的錯誤碼都有 <id>.err.* 字串', () => {
    for (const g of GAMES) {
      const codes = new Set<string>();
      for (const f of source(`games/${g.id}/rules/src`)) for (const m of f.text.matchAll(/\berr\('([a-z][a-z-]+)'/g)) codes.add(m[1]!);
      expect(codes.size, `${g.id} 的規則模組沒有回任何錯誤碼？`).toBeGreaterThan(0);
      const missing = [...codes].filter((c) => !(`${g.id}.err.${c}` in ALL['zh-TW'])).sort();
      expect(missing, g.id).toEqual([]);
    }
  });

  it('[CHAT-02a] 平台預設快捷短語不含特定遊戲專用語，且遊戲自訂短語都有 <id>.phrase.* 雙語字串', () => {
    for (const p of QUICK_PHRASES) {
      for (const locale of ['zh-TW', 'en'] as const) {
        expect(`chat.phrase.${p}` in PLATFORM_MESSAGES[locale], `chat.phrase.${p} ${locale}`).toBe(true);
      }
    }
    expect(PLATFORM_MESSAGES['zh-TW']['chat.phrase.trust']).toBeUndefined();
    expect(PLATFORM_MESSAGES['zh-TW']['chat.phrase.suspect']).toBeUndefined();
    for (const g of GAMES) {
      const serverPhrases = g.rules.at(-1)?.quickPhrases;
      if (g.quickPhrases !== undefined && serverPhrases !== undefined) {
        expect([...g.quickPhrases], `${g.id} quickPhrases 須與規則模組一致`).toEqual([...serverPhrases]);
      } else if (g.quickPhrases !== undefined) {
        expect(serverPhrases, `${g.id} 規則模組缺少對應 quickPhrases`).toBeDefined();
      }
      const phrases = new Set([...(serverPhrases ?? []), ...(g.quickPhrases ?? [])]);
      for (const p of phrases) {
        for (const locale of ['zh-TW', 'en'] as const) {
          expect(`${g.id}.phrase.${p}` in g.messages[locale], `${g.id}.phrase.${p} ${locale}`).toBe(true);
        }
      }
    }
  });
});
