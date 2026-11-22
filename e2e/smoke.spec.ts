// 冒煙測試：訪客進站 → 練習賽開局 → 輪到自己時能操作；另外檢查語系切換與規則頁。
// 遊戲用 repo 內的驗證遊戲（games/sample），走建置後的遊戲套件載入路徑。
import { expect, test, type Page } from '@playwright/test';

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

test('訪客自動建立帳號，從平台首頁進入遊戲大廳', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/');
  // 平台首頁（D-PLAT-37）：標題是平台名稱，列出安裝的遊戲
  await expect(page.getByRole('heading', { name: 'DDDDD', level: 1 })).toBeVisible();
  await expect(page).toHaveTitle('DDDDD');
  await expect(page.getByText(/歡迎，訪客\d+/)).toBeVisible();
  await expect(page.locator('.conn--open')).toBeAttached();
  await page.locator('.game-list__item', { hasText: '範例牌局' }).getByRole('link', { name: '前往大廳' }).click();
  await expect(page).toHaveURL(/\/sample$/);
  await expect(page.getByRole('heading', { name: '範例牌局', level: 1 })).toBeVisible();
  expect(errors).toEqual([]);
});

test('練習賽：開局、輪到自己時可以送出指令', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/sample');
  await page.getByRole('button', { name: '開始練習' }).click();
  await expect(page).toHaveURL(/\/room\/[^?]+$/);
  await expect(page.locator('.sm-table')).toBeVisible({ timeout: 20_000 });

  // 座位 0 先手：等到輪到自己（結束回合按鈕可按）
  const endTurn = page.locator('.sm-actions .uk-btn--primary:not([disabled])');
  await expect(endTurn).toBeVisible({ timeout: 20_000 });
  const before = await page.locator('.sm-log__list li').count();
  // 先出一張牌，會開回應窗口；窗口結算後（電腦與自己回應完）再結束回合
  const card = page.locator('.sm-hand .sm-card.is-legal:not([disabled])').first();
  if (await card.count()) {
    await card.click();
    // 自己也在窗口裡：能擋就略過，不能擋時伺服器會自動略過
    const pass = page.locator('.sm-actions .uk-btn--secondary:not([disabled])');
    await expect(pass.or(endTurn)).toBeVisible({ timeout: 30_000 });
    if (await pass.isVisible()) await pass.click();
  }
  await expect(endTurn).toBeVisible({ timeout: 30_000 });
  await endTurn.click();
  // 日誌增加＝指令被伺服器接受並套用；結束回合後輪到下一位
  await expect.poll(() => page.locator('.sm-log__list li').count(), { timeout: 30_000 }).toBeGreaterThan(before);
  await expect(page.locator('.sm-log__list li', { hasText: '輪到' }).first()).toBeVisible({ timeout: 30_000 });
  expect(errors).toEqual([]);
});

test('語系切換與規則頁', async ({ page }) => {
  await page.goto('/sample/rules');
  await expect(page.getByRole('heading', { name: '勝利條件' })).toBeVisible();
  await page.getByRole('button', { name: '設定' }).click();
  await page.getByLabel('語言').selectOption('en');
  // 關閉鈕的 aria-label 跟著語系（× 與底部按鈕同名）
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
  await expect(page.getByRole('heading', { name: 'How to win' })).toBeVisible();
  // 偏好存在 localStorage：重新整理後仍是英文
  await page.reload();
  await expect(page.getByRole('heading', { name: 'How to win' })).toBeVisible();
});

test('訪客可以在個人頁設定性別（選填），重新整理後保留，也能改回不指定', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/');
  await expect(page.locator('.conn--open')).toBeAttached();
  const me = (await (await page.request.get('/api/me')).json()) as { user: { id: string; gender: string | null } };
  expect(me.user.gender).toBeNull();
  await page.goto(`/u/${me.user.id}`);
  const group = page.getByRole('radiogroup', { name: '性別（選填）' });
  // 預設不指定；文案說明用途與可見範圍
  await expect(group.getByRole('radio', { name: '不指定' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('只用於部分遊戲的人物技能判定')).toBeVisible();
  await group.getByRole('radio', { name: '女' }).click();
  await expect(group.getByRole('radio', { name: '女' })).toHaveAttribute('aria-checked', 'true');
  await page.reload();
  await expect(page.getByRole('radiogroup', { name: '性別（選填）' }).getByRole('radio', { name: '女' })).toHaveAttribute('aria-checked', 'true');
  expect(((await (await page.request.get('/api/me')).json()) as { user: { gender: string } }).user.gender).toBe('female');
  await page.getByRole('radiogroup', { name: '性別（選填）' }).getByRole('radio', { name: '不指定' }).click();
  await expect(page.getByRole('radiogroup', { name: '性別（選填）' }).getByRole('radio', { name: '不指定' })).toHaveAttribute('aria-checked', 'true');
  expect(errors).toEqual([]);
});
