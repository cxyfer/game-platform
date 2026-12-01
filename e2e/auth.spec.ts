// 登入後的導回（ID-04p）：Email 登入成功後，前端依登入頁的 `next` 導回站內路徑，不是站內路徑時回首頁。
// 這個檔的 [ID-04p] 測試沒有走真正的登入：以 page.route 讓登入 API 回傳成功，只驗證前端的導回；
// 真正的登入與登出（含收信）見 session.spec.ts，伺服器端的登入由伺服器測試涵蓋。
import { expect, test, type Page } from '@playwright/test';

async function mockLogin(page: Page) {
  // 形狀同 @platform/protocol 的 MeResponse（根目錄不依賴 protocol 套件）
  const me = {
    user: { id: 'e2e-member', name: '測試會員', kind: 'member', role: 'user', emailVerified: true, credentials: ['password'], pendingEmail: null, attributes: {} },
  };
  await page.route('**/api/auth/login', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(me) }));
}

async function loginWithEmail(page: Page, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel('Email').fill('ann@example.com');
  await page.getByLabel('密碼').fill('correct horse');
  await page.locator('form').getByRole('button', { name: '登入' }).click();
}

test('[ID-04p] Email 登入成功後導回 next 指定的站內路徑 /verify?token=x', async ({ page }) => {
  await mockLogin(page);
  await loginWithEmail(page, '/verify?token=x');
  await expect.poll(() => new URL(page.url()).pathname + new URL(page.url()).search).toBe('/verify?token=x');
  await expect(page.getByRole('heading', { name: 'Email 驗證' })).toBeVisible();
});

for (const next of ['//evil.example', '/\\evil.example', 'https://evil.example']) {
  test(`[ID-04p] next 是站外路徑 ${next} 時，Email 登入成功後回到首頁`, async ({ page, baseURL }) => {
    await mockLogin(page);
    await loginWithEmail(page, next);
    await expect(page.getByText('登入成功')).toBeVisible();
    await expect.poll(() => page.url()).toBe(`${baseURL}/`);
  });
}

test('[ID-04o] 忘記密碼頁說明：帳號也綁了 Google／Discord 時請改用它登入後重寄驗證信', async ({ page }) => {
  await page.goto('/forgot');
  await expect(page.getByText('帳號也綁了 Google／Discord 時請改用它登入後重寄驗證信')).toBeVisible();
});
