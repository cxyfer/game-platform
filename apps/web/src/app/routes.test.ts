// 遊戲放在 /<gameId>（D-PLAT-37）：外殼的頂層路由都要登記在 PLATFORM_PATHS，伺服器才會拒絕撞名的遊戲套件
import { readFileSync } from 'node:fs';
import { PLATFORM_PATHS } from '@platform/protocol/routes';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8');

describe('外殼路由與遊戲 id 不撞名', () => {
  it('[PKG-04] App.tsx 的頂層路徑都在 PLATFORM_PATHS 裡', () => {
    const literal = [...source.matchAll(/(?:path === |match\()'\/([a-z-]+)/g)].map((m) => m[1]!);
    expect(literal.length).toBeGreaterThan(10);
    const missing = [...new Set(literal)].filter((seg) => !(PLATFORM_PATHS as readonly string[]).includes(seg));
    expect(missing).toEqual([]);
  });
});
