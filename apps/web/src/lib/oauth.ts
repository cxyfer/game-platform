import type { OAuthStartResponse } from '@platform/protocol';
import { useEffect, useState } from 'react';
import { api } from './http';
import { realtime } from './realtime';

export type OAuthProviderId = 'google' | 'discord';

/** 跳轉後多久頁面還在，就當作跳轉被取消（ms） */
export const OAUTH_NAV_FALLBACK_MS = 10_000;

let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 發起 OAuth（ID-08b，design Decision 8）：以帶 Origin 的 POST 取得 provider 的授權網址，再以 window.location 前往。
 * `next` 是登入成功後要導回的站內路徑，伺服器存進 OAuth 交易 cookie，callback 依 ID-04p 檢查後導回。
 * 失敗時丟出 ApiError，由呼叫端顯示。
 * 跳轉被取消（Esc／停止鈕）時頁面不會卸載，也不會有 pageshow：逾時後恢復即時連線並呼叫 `onStalled`。
 */
export async function startOAuth(
  provider: OAuthProviderId,
  opts: { mode?: 'bind'; next?: string } = {},
  onStalled?: () => void,
): Promise<void> {
  const body: { mode?: 'bind'; next?: string } = {};
  if (opts.mode) body.mode = opts.mode;
  if (opts.next) body.next = opts.next;
  const { url } = await api<OAuthStartResponse>('POST', `/api/auth/oauth/${provider}`, body);
  // 離開頁面前先停止即時連線：callback 會輪換 session，不讓舊連線在跳轉期間被當成 4001 處理（design Decision 7）
  realtime.stop();
  const generation = realtime.generation;
  if (fallbackTimer) clearTimeout(fallbackTimer);
  // 頁面真的離開時計時器跟著消失；進入 bfcache 時被凍結，還原後由 pageshow 處理，start() 重複呼叫無妨。
  // 期間別的流程停止過連線（generation 改變，例如改用表單登入）就不重連，避免在那個操作中途用舊 cookie 連線。
  fallbackTimer = setTimeout(() => {
    fallbackTimer = null;
    if (realtime.generation === generation) realtime.start();
    onStalled?.();
  }, OAUTH_NAV_FALLBACK_MS);
  window.location.assign(url);
}

/**
 * 發起按鈕的狀態：發起中為該 provider，成功時頁面會離開所以維持 busy；失敗時交給 `onError` 並恢復。
 * 從 provider 按上一頁回來、頁面由 bfcache 還原時，以及跳轉被取消而逾時時也恢復，避免按鈕停在 busy。
 */
export function useOAuthStart(onError: (e: unknown) => void) {
  const [busy, setBusy] = useState<OAuthProviderId | null>(null);
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        // 從 provider 按上一頁回來：頁面由 bfcache 還原、session 沒變，恢復即時連線
        setBusy(null);
        realtime.start();
      }
    };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);
  const start = async (p: OAuthProviderId, opts: { mode?: 'bind'; next?: string } = {}) => {
    setBusy(p);
    try {
      await startOAuth(p, opts, () => setBusy(null));
    } catch (e) {
      setBusy(null);
      onError(e);
    }
  };
  return { busy, start };
}
