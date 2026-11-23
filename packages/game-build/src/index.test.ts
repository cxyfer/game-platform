import { SHARED_GLOBAL, SHARED_MODULES } from '@platform/game-sdk';
import { describe, expect, it } from 'vitest';
import { sharedModulesPlugin } from './index';

type Hooks = { resolveId: (id: string) => string | null; load: (id: string) => string | null };
const hooks = sharedModulesPlugin() as unknown as Hooks;

/** 執行外掛為共用模組產生的程式碼，`table` 是平台提供的全域表 */
function runShared(id: string, table: Record<string, unknown> | undefined): unknown {
  const virtual = hooks.resolveId(id)!;
  const code = hooks.load(virtual)!;
  const module = { exports: undefined as unknown };
  new Function('module', 'globalThis', code)(module, table === undefined ? {} : { [SHARED_GLOBAL]: table });
  return module.exports;
}

describe('前端共用模組由平台提供（PKG-05）', () => {
  it('[PKG-05] 每個共用模組在建置時被改成讀平台提供的那一份，一般相依套件不受影響', () => {
    expect([...SHARED_MODULES].sort()).toEqual(['@platform/ui-kit', 'react', 'react-dom', 'react/jsx-runtime']);
    const table = Object.fromEntries(SHARED_MODULES.map((m) => [m, { id: m }]));
    for (const id of SHARED_MODULES) expect(runShared(id, table)).toBe(table[id]);
    // 不是共用模組：外掛不處理，交給遊戲自己打包
    for (const id of ['lodash', 'react-router', 'react-dom/client', './local']) expect(hooks.resolveId(id)).toBeNull();
    expect(hooks.load('some-other-module')).toBeNull();
  });

  it('[PKG-05] 平台沒有提供共用模組時，載入遊戲前端會明確報錯而不是各自打包一份', () => {
    expect(() => runShared('react', undefined)).toThrow(/platform shared module is missing: react/);
    expect(() => runShared('react', { 'react-dom': {} })).toThrow(/platform shared module is missing: react/);
  });
});
