// 登入與登出的 session 處理（ID-07c 前端部分，design Decision 7）。
// 用 e2e/support/smtp-sink.mjs 收信，走真正的 Email 註冊與驗證，建立可登入的會員。
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const MAIL_HTTP = `http://localhost:${process.env.E2E_MAIL_HTTP_PORT ?? 3213}`;

/** 取回寄給某信箱的最新信件裡的連結（等信送達） */
async function mailLink(page: Page, to: string, kind: 'verify' | 'reset'): Promise<string> {
  let link = '';
  await expect
    .poll(async () => {
      const res = await page.request.get(`${MAIL_HTTP}/last?to=${encodeURIComponent(to)}`);
      if (!res.ok()) return '';
      link = new RegExp(`https?://\\S+/${kind}\\?token=\\S+`).exec(await res.text())?.[0] ?? '';
      return link;
    })
    .not.toBe('');
  return link;
}

/** 在同一個瀏覽器註冊並驗證，建立一位已驗證的 Email 會員；結束時頁面在首頁、已登入 */
async function registerMember(page: Page, email: string, password: string) {
  await page.goto('/register');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('密碼').fill(password);
  await page.locator('form').getByRole('button', { name: '註冊' }).click();
  const link = await mailLink(page, email, 'verify');
  await page.goto(new URL(link).pathname + new URL(link).search);
  await expect(page.getByText('Email 已驗證')).toBeVisible();
  await expect(page.locator('.topbar__me .uk-badge')).toHaveText('會員');
}

const shownName = (page: Page) => page.locator('.topbar__me').evaluate((el) => el.firstChild?.textContent ?? '');

async function apiMe(page: Page): Promise<{ id: string; name: string; kind: string } | null> {
  const res = await page.request.get('/api/me');
  return res.ok() ? ((await res.json()) as { user: { id: string; name: string; kind: string } }).user : null;
}

async function sessionCookie(context: BrowserContext): Promise<string> {
  const cookies = await context.cookies();
  // 手機版的頂列把名稱收起來（只在 DOM 裡），所以用文字內容而不是可見性檢查；只有一個 HttpOnly 的 session cookie
  return cookies.find((c) => c.httpOnly)?.value ?? '';
}

/** 記錄這個分頁發出的 POST /api/session 與建立的 WebSocket 數量 */
function watch(page: Page) {
  const counts = { sessions: 0, sockets: 0 };
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/session') counts.sessions++;
  });
  page.on('websocket', () => counts.sockets++);
  return counts;
}

test('[ID-07c] 單一分頁登出後只建立一個 session，cookie 與畫面上的使用者一致', async ({ page, context }) => {
  const email = `logout-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  await registerMember(page, email, 'correct horse');
  await expect(page.locator('.conn--open')).toBeAttached();
  const memberCookie = await sessionCookie(context);

  const counts = watch(page);
  await page.getByRole('button', { name: '登出' }).click();
  await expect(page.getByText('已登出')).toBeVisible();
  await expect(page.locator('.topbar__me .uk-badge')).toHaveText('訪客');
  await expect(page.locator('.conn--open')).toBeAttached();
  // 等一下，讓任何多餘的重新取得 session 都有機會發生
  await page.waitForTimeout(1500);

  expect(counts.sessions).toBe(1);
  // 即時連線只重連一次，沒有重複連線
  expect(counts.sockets).toBe(1);
  const guestCookie = await sessionCookie(context);
  expect(guestCookie).not.toBe(memberCookie);
  const me = await apiMe(page);
  expect(me?.kind).toBe('guest');
  expect(await shownName(page)).toBe(me?.name);
});

test('[ID-07c] 單一分頁以 Email 登入後不再建立多餘的 session，cookie 與畫面上的使用者一致', async ({ page, context }) => {
  const email = `login-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  await registerMember(page, email, 'correct horse');
  await page.getByRole('button', { name: '登出' }).click();
  await expect(page.locator('.topbar__me .uk-badge')).toHaveText('訪客');
  await expect(page.locator('.conn--open')).toBeAttached();
  const guestCookie = await sessionCookie(context);

  const counts = watch(page);
  await page.goto('/login');
  await expect(page.locator('.conn--open')).toBeAttached();
  const base = { ...counts };
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('密碼').fill('correct horse');
  await page.locator('form').getByRole('button', { name: '登入' }).click();
  await expect(page.getByText('登入成功')).toBeVisible();
  await expect(page.locator('.topbar__me .uk-badge')).toHaveText('會員');
  await expect(page.locator('.conn--open')).toBeAttached();
  await page.waitForTimeout(1500);

  // 登入由登入 API 發出新的 session，前端不再另外 POST /api/session
  expect(counts.sessions).toBe(base.sessions);
  // 即時連線以新的 session 重連一次
  expect(counts.sockets - base.sockets).toBe(1);
  expect(await sessionCookie(context)).not.toBe(guestCookie);
  const me = await apiMe(page);
  expect(me?.kind).toBe('member');
  expect(await shownName(page)).toBe(me?.name);
});

test('[ID-07c] 同一瀏覽器的另一個分頁登出時，這個分頁沿用新的訪客 session 並重連', async ({ page, context }) => {
  const email = `tabs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  await registerMember(page, email, 'correct horse');
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.locator('.conn--open')).toBeAttached();
  await expect(other.locator('.topbar__me .uk-badge')).toHaveText('會員');
  const otherCounts = watch(other);

  await page.getByRole('button', { name: '登出' }).click();
  await expect(page.locator('.topbar__me .uk-badge')).toHaveText('訪客');

  // 另一個分頁收到 4001 後等 0～500 毫秒，沿用登出分頁取得的 cookie，變成同一位新訪客並重連
  await expect(other.locator('.topbar__me .uk-badge')).toHaveText('訪客');
  await expect(other.locator('.conn--open')).toBeAttached();
  await other.waitForTimeout(1000);
  expect(otherCounts.sessions).toBeLessThanOrEqual(1);
  const me = await apiMe(other);
  expect(me?.kind).toBe('guest');
  expect(await shownName(other)).toBe(me?.name);
  expect(await shownName(page)).toBe(me?.name);
});
