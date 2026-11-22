// 前端共用模組表（ADR-0005 第 4 點）：遊戲建置時把這些 import 改成讀 globalThis.__platformShared，
// 所以整個頁面只有一份 React 與 ui-kit，hooks 與 ui-kit 的 context 才接得起來
import { SHARED_GLOBAL, type SharedModuleId } from '@platform/game-sdk';
import * as UiKit from '@platform/ui-kit';
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as JsxRuntime from 'react/jsx-runtime';

const SHARED: Record<SharedModuleId, unknown> = {
  react: React,
  'react-dom': ReactDOM,
  'react/jsx-runtime': JsxRuntime,
  '@platform/ui-kit': UiKit,
};

export function exposeShared(): void {
  (globalThis as Record<string, unknown>)[SHARED_GLOBAL] = SHARED;
}
