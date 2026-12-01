/**
 * 登入後的導回路徑（ID-04p，design Decision 6）。前端 Email 登入與 OAuth callback 共用，不依賴 zod，前端可直接引入。
 *
 * 只接受以單一 `/` 開頭、第二個字元不是 `/` 或 `\` 的站內路徑，其他一律回首頁 `/`。
 * 另外拒絕含 ASCII 控制字元（含 TAB、CR、LF）的值：瀏覽器解析網址時會去掉它們，
 * `/\t/evil.example` 會變成 `//evil.example` 而導向站外。
 */
export function safeNextPath(value: unknown): string {
  if (typeof value !== 'string') return '/';
  if (value[0] !== '/') return '/';
  if (value[1] === '/' || value[1] === '\\') return '/';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return '/';
  return value;
}
