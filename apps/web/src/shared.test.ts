import { SHARED_GLOBAL, SHARED_MODULES } from '@platform/game-sdk';
import { describe, expect, it } from 'vitest';
import { exposeShared } from './shared';

describe('平台頁面提供前端共用模組（PKG-05）', () => {
  it('[PKG-05] 頁面在全域表裡提供每一個共用模組，整個頁面只有同一份', () => {
    exposeShared();
    const table = (globalThis as unknown as Record<string, Record<string, unknown>>)[SHARED_GLOBAL]!;
    for (const id of SHARED_MODULES) expect(table[id], id).toBeTruthy();
    exposeShared();
    expect((globalThis as unknown as Record<string, Record<string, unknown>>)[SHARED_GLOBAL]!.react).toBe(table.react);
  });
});
