// 註冊與驗證頁對伺服器少見回應的處理（ID-04c、ID-04f、ID-04r 的前端部分，design Decision 5）。
// 申請註冊走真正的伺服器（收信見 session.spec.ts）；要重現的競態結果（別人搶先完成同一個 Email、舊 session 已被輪換）
// 以 page.route 改寫單一回應，其餘請求照常送到伺服器。
import { expect, test, type Page } from '@playwright/test';

const uniqueEmail = (tag: string) => `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
const TOKEN = 'e2e-token-'.padEnd(40, 'x');

/** 以真正的伺服器申請註冊，停在「等待驗證」 */
async function applyRegister(page: Page, email: string) {
  await page.goto('/register');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('密碼').fill('correct horse');
  await page.locator('form').getByRole('button', { name: '註冊' }).click();
  await expect(page.getByTestId('register-pending')).toBeVisible();
}

/** /api/me 照常送到伺服器，只把 pendingEmail 改成 null（模擬別人搶先完成了同一個 Email 的驗證） */
async function pendingGoneOnMe(page: Page) {
  await page.route('**/api/me', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as { user: Record<string, unknown> };
    await route.fulfill({ response: res, json: { ...body, user: { ...body.user, pendingEmail: null } } });
  });
}

const fail = (status: number, code: string) => ({ status, contentType: 'application/json', body: JSON.stringify({ error: code, messageKey: `platform.err.${code}` }) });

test('[ID-04c] 開啟註冊驗證連結時這個 Email 已被別人搶先完成：驗證頁說明 Email 已被其他帳號註冊，並可回到註冊頁', async ({ page }) => {
  await page.route('**/api/auth/verify', (route) => route.fulfill(fail(409, 'credential-taken')));
  await page.goto(`/verify?token=${TOKEN}`);
  await expect(page.getByText('這個 Email 已經被其他帳號搶先完成註冊')).toBeVisible();
  await expect(page.getByText('這個登入方式已經綁定到其他帳號')).toHaveCount(0);
  await page.getByRole('link', { name: '回到註冊頁' }).click();
  await expect.poll(() => new URL(page.url()).pathname).toBe('/register');
});

test('[ID-04f] 驗證時舊 session 已被輪換（401）：重新同步 session、說明連結還沒使用，按再試一次後完成', async ({ page }) => {
  let verifyCalls = 0;
  await page.route('**/api/auth/verify', (route) => {
    verifyCalls++;
    return verifyCalls === 1 ? route.fulfill(fail(401, 'unauthorized')) : route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  });
  const sessions: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/session') sessions.push(r.url());
  });
  await page.goto(`/verify?token=${TOKEN}`);
  await expect(page.getByText('連結還沒有使用，請再試一次')).toBeVisible();
  // 開機一次＋401 後重新同步一次
  await expect.poll(() => sessions.length).toBe(2);
  await page.getByRole('button', { name: '再試一次' }).click();
  await expect(page.getByText('Email 已驗證')).toBeVisible();
  expect(verifyCalls).toBe(2);
});

test('[ID-04f] 驗證時這個瀏覽器的 session 已失效（401 後取得的是新訪客）：說明要在申請的瀏覽器重開連結或重新申請，不提供再試一次', async ({ page, context }) => {
  await page.route('**/api/auth/verify', async (route) => {
    // 舊 session 已不在：清掉 cookie，之後重新同步會建立新的訪客
    await context.clearCookies();
    await route.fulfill(fail(401, 'unauthorized'));
  });
  await page.goto(`/verify?token=${TOKEN}`);
  await expect(page.getByText('這個瀏覽器原本的登入狀態已失效')).toBeVisible();
  await expect(page.getByRole('link', { name: '回到註冊頁' })).toBeVisible();
  await expect(page.getByRole('button', { name: '再試一次' })).toHaveCount(0);
});

test('[ID-04f] 第二個並發的申請註冊回 401：重新同步 session，提示再送出一次，表單仍可使用', async ({ page }) => {
  await page.route('**/api/auth/register', (route) => route.fulfill(fail(401, 'unauthorized')));
  await page.goto('/register');
  await page.getByLabel('Email').fill(uniqueEmail('reg401'));
  await page.getByLabel('密碼').fill('correct horse');
  await page.locator('form').getByRole('button', { name: '註冊' }).click();
  await expect(page.getByText('登入狀態已變更，請再送出一次')).toBeVisible();
  await expect(page.locator('form').getByRole('button', { name: '註冊' })).toBeEnabled();
  await expect(page.locator('.conn--open')).toBeAttached();
});

test('[ID-04r] 等待驗證時重寄回 nothing-to-verify 且申請已不在：離開等待狀態、說明原因，可以重新申請', async ({ page }) => {
  await applyRegister(page, uniqueEmail('gone'));
  await pendingGoneOnMe(page);
  await page.route('**/api/auth/resend', (route) => route.fulfill(fail(400, 'nothing-to-verify')));
  await page.getByRole('button', { name: '重寄驗證信' }).click();
  await expect(page.getByTestId('register-pending')).toHaveCount(0);
  await expect(page.getByText('目前沒有申請中的註冊')).toBeVisible();
  await expect(page.locator('form').getByRole('button', { name: '註冊' })).toBeVisible();
});

test('[ID-04r] 等待驗證時回到分頁，/api/me 的 pendingEmail 已是 null：離開等待狀態並說明原因', async ({ page }) => {
  await applyRegister(page, uniqueEmail('focus'));
  await pendingGoneOnMe(page);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('register-pending')).toHaveCount(0);
  await expect(page.getByText('目前沒有申請中的註冊')).toBeVisible();
});

test('[ID-04r] 個人頁的申請中 Email 重寄回 nothing-to-verify：重新取得身分，不再顯示等待驗證', async ({ page }) => {
  const email = uniqueEmail('profile');
  await applyRegister(page, email);
  const me = (await (await page.request.get('/api/me')).json()) as { user: { id: string } };
  await page.goto(`/u/${me.user.id}`);
  await expect(page.getByText(`等待驗證：${email}`)).toBeVisible();
  await pendingGoneOnMe(page);
  await page.route('**/api/auth/resend', (route) => route.fulfill(fail(400, 'nothing-to-verify')));
  await page.getByRole('button', { name: '重寄驗證信' }).click();
  await expect(page.getByText('目前沒有申請中的註冊')).toBeVisible();
  await expect(page.getByText(`等待驗證：${email}`)).toHaveCount(0);
  await expect(page.getByRole('link', { name: '設定 Email 與密碼' })).toBeVisible();
});
