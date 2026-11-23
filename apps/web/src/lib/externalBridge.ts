// 外接遊戲的玩家頁面與平台之間的 bridge（EXT-13）。純函式，不碰 DOM，方便測試。
// 入場憑證只經 postMessage 交給嵌入的頁面，目標來源固定為玩家頁面的來源；憑證不會出現在任何網址裡。

/** 平台送給玩家頁面的訊息的協定版本（與外接協定版本無關，只描述這個 bridge 的訊息形狀） */
export const BRIDGE_PROTOCOL = 1;

export interface EntryGrant {
  token: string;
  matchId: string;
  expiresAt: number;
}

export interface EntryMessage extends EntryGrant {
  type: 'platform.entry';
  protocol: typeof BRIDGE_PROTOCOL;
}

/** 玩家頁面的來源（scheme + host + port）；不是 http(s) 或解析失敗時回傳 null，呼叫端不得送出任何訊息 */
export function frameOrigin(playUrl: string): string | null {
  try {
    const u = new URL(playUrl);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
  } catch {
    return null;
  }
}

export function entryMessage(grant: EntryGrant): EntryMessage {
  return { type: 'platform.entry', protocol: BRIDGE_PROTOCOL, matchId: grant.matchId, token: grant.token, expiresAt: grant.expiresAt };
}

/** 把憑證送給 iframe；目標來源固定為 `playUrl` 的來源，來源不合法就不送（絕不使用 `*`） */
export function deliverEntry(target: { postMessage: (message: unknown, targetOrigin: string) => void }, playUrl: string, grant: EntryGrant): boolean {
  const origin = frameOrigin(playUrl);
  if (!origin) return false;
  target.postMessage(entryMessage(grant), origin);
  return true;
}

/** 玩家頁面請求新的憑證（例如憑證到期後）：只接受來自玩家頁面來源、且是同一個 iframe 視窗的訊息 */
export function isEntryRequest(event: { origin: string; source: unknown; data: unknown }, origin: string, frame: unknown): boolean {
  if (event.origin !== origin || event.source !== frame) return false;
  return typeof event.data === 'object' && event.data !== null && (event.data as { type?: unknown }).type === 'platform.entry.request';
}
