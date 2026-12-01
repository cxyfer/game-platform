import type { OAuthStartResponse } from '@platform/protocol';
import { useEffect, useState } from 'react';
import { api } from './http';
import { realtime } from './realtime';

export type OAuthProviderId = 'google' | 'discord';

/**
 * 發起 OAuth（ID-08b，design Decision 8）：以帶 Origin 的 POST 取得 provider 的授權網址，再以 window.location 前往。
 * `next` 是登入成功後要導回的站內路徑，伺服器存進 OAuth 交易 cookie，callback 依 ID-04p 檢查後導回。
 * 失敗時丟出 ApiError，由呼叫端顯示。
 */
export async function startOAuth(provider: OAuthProviderId, opts: { mode?: 'bind'; next?: string } = {}): Promise<void> {
  const body: { mode?: 'bind'; next?: string } = {};
  if (opts.mode) body.mode = opts.mode;
  if (opts.next) body.next = opts.next;
  const { url } = await api<OAuthStartResponse>('POST', `/api/auth/oauth/${provider}`, body);
  // 離開頁面前先停止即時連線：callback 會輪換 session，不讓舊連線在跳轉期間被當成 4001 處理（design Decision 7）
  realtime.stop();
  window.location.assign(url);
}

/**
 * 發起按鈕的狀態：發起中為該 provider，成功時頁面會離開所以維持 busy；失敗時交給 `onError` 並恢復。
 * 從 provider 按上一頁回來、頁面由 bfcache 還原時也恢復，避免按鈕停在 busy。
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
      await startOAuth(p, opts);
    } catch (e) {
      setBusy(null);
      onError(e);
    }
  };
  return { busy, start };
}
