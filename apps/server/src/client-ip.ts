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
 * 有些代理附加的是「位址:埠」（例如 Azure Application Gateway），取出的項目先去掉連接埠，換來源埠不會得到新的限流鍵。
 */
export function clientIp(headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>, remote: string | undefined, opts: ProxyTrust): string {
  if (opts.trustProxy) {
    const raw = headers['x-forwarded-for'];
    // 多行標頭通常由 Node 合併成逗號分隔；若以陣列傳入，也依序串起來
    const joined = Array.isArray(raw) ? raw.join(',') : raw;
    const list = (joined ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const picked = list[list.length - opts.hops];
    if (list.length >= opts.hops && picked) return stripPort(picked);
  }
  return remote ?? 'unknown';
}

/** 去掉 X-Forwarded-For 項目的連接埠：`[v6]:埠` 與 `[v6]` 取括號內，`v4:埠` 取位址；不帶括號的 IPv6（多個冒號）不動 */
export function stripPort(v: string): string {
  const bracketed = v.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketed) return bracketed[1]!;
  const v4 = v.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  if (v4) return v4[1]!;
  return v;
}
