import type { Locale, Messages } from '@platform/ui-kit';
import { PLATFORM_MESSAGES } from './messages';

/** 平台字串＋已載入遊戲的字串合併成一張表；遊戲在開機時註冊（ADR-0005） */
export const TABLES: Record<Locale, Record<string, string>> = {
  'zh-TW': { ...PLATFORM_MESSAGES['zh-TW'] },
  en: { ...PLATFORM_MESSAGES.en },
};

export function registerMessages(messages: Record<Locale, Messages>): void {
  Object.assign(TABLES['zh-TW'], messages['zh-TW']);
  Object.assign(TABLES.en, messages.en);
}
