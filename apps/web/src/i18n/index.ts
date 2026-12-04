import { interpolate, type Locale } from '@platform/ui-kit';
import { useCallback } from 'react';
import { useStore } from '../state/store';
import { TABLES } from './tables';

export function hasTranslation(locale: Locale, key: string): boolean {
  return TABLES[locale][key] !== undefined || TABLES['zh-TW'][key] !== undefined;
}

export function translate(locale: Locale, key: string, params?: Record<string, string | number>): string {
  const text = TABLES[locale][key] ?? TABLES['zh-TW'][key];
  if (text === undefined) {
    // 錯誤碼沒有對應字串時，至少顯示錯誤碼
    return key.startsWith('platform.err.') ? key.slice('platform.err.'.length) : key;
  }
  return interpolate(text, params);
}

export type TFn = (key: string, params?: Record<string, string | number>) => string;

export function useT(): TFn {
  const locale = useStore((s) => s.locale);
  return useCallback((key: string, params?: Record<string, string | number>) => translate(locale, key, params), [locale]);
}

export function useLocale(): Locale {
  return useStore((s) => s.locale);
}
