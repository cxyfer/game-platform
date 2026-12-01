import type { IncomingHttpHeaders } from 'node:http';

export interface ProxyTrust {
  /** `TRUST_PROXY`：是否信任 X-Forwarded-For */
  trustProxy: boolean;
  /** `TRUSTED_PROXY_HOPS`：信任的反向代理層數 N */
  hops: number;
}

/**
 * 用戶端位址（ID-09b，design Decision 11），HTTP 與即時連線共用：
 * 信任代理時，X-Forwarded-For 以逗號分開、去掉空白與空值，取由右往左第 N 個；
 * 位址數不足 N 或不信任代理時，用連線的來源位址。回傳完整位址（log 用它），限流鍵另外經過 rateLimitKey。
 */
export function clientIp(headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>, remote: string | undefined, opts: ProxyTrust): string {
  if (opts.trustProxy) {
    const raw = headers['x-forwarded-for'];
    // 多行標頭通常由 Node 合併成逗號分隔；若以陣列傳入，也依序串起來
    const joined = Array.isArray(raw) ? raw.join(',') : raw;
    const list = (joined ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const picked = list[list.length - opts.hops];
    if (list.length >= opts.hops && picked) return picked;
  }
  return remote ?? 'unknown';
}
