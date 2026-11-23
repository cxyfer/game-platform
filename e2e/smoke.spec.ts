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

/** 從遊戲大廳開一間休閒房（補電腦）並開始對局，回傳時房間已進入牌桌 */
async function startCasualRoom(page: Page, timing: '快速' | '標準' | '從容' | '不計時'): Promise<void> {
  await page.goto('/sample');
  await page.getByRole('button', { name: '開房間' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radiogroup', { name: '計時' }).getByRole('radio', { name: timing }).click();
  await dialog.getByLabel('開始時空位補電腦').selectOption('normal');
  await dialog.getByRole('button', { name: '開房間' }).click();
  await expect(page).toHaveURL(/\/room\/[^?]+$/);
  await page.getByRole('button', { name: '開始對局' }).click();
  await expect(page.locator('.sm-table')).toBeVisible({ timeout: 20_000 });
}

// 同一個訪客一次只能坐一間房，所以對照組與不計時各用一個測試（各自全新的訪客）
test('計時房的牌桌有計時環（MATCH-17d 的對照組，確認下一個測試的斷言抓得到計時環）', async ({ page }) => {
  const errors = collectErrors(page);
  await startCasualRoom(page, '標準');
  await expect(page.getByRole('timer').first()).toBeVisible({ timeout: 20_000 });
  expect(errors).toEqual([]);
});

test('[MATCH-17d] 不計時對局的平台畫面沒有倒數與時間銀行', async ({ page }) => {
  const errors = collectErrors(page);
  await startCasualRoom(page, '不計時');
  // 輪到自己行動（結束回合可按）後再等一段時間，畫面上仍然沒有任何計時環（包括顯示 0 秒）
  await expect(page.locator('.sm-actions .uk-btn--primary:not([disabled])')).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(2_000);
  await expect(page.getByRole('timer')).toHaveCount(0);
  await expect(page.locator('.uk-timer')).toHaveCount(0);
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

test('[ID-11][ID-11c] 訪客可以在個人頁設定遊戲宣告的玩家資料（選填），看得到遊戲的說明與平台的可見範圍提醒，重新整理後保留，也能改回不指定', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/');
  await expect(page.locator('.conn--open')).toBeAttached();
  type Me = { user: { id: string; attributes: Record<string, Record<string, string>> } };
  const me = (await (await page.request.get('/api/me')).json()) as Me;
  expect(me.user.attributes).toEqual({});
  await page.goto(`/u/${me.user.id}`);
  const group = page.getByRole('radiogroup', { name: '性別（選填）' });
  // 預設不指定；欄位旁有遊戲提供的用途說明，以及平台的可見範圍提醒
  await expect(group.getByRole('radio', { name: '不指定' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('只用於部分遊戲的人物技能判定')).toBeVisible();
  await expect(page.getByText('同桌玩家可能看得到（含賽後重播）')).toBeVisible();
  await group.getByRole('radio', { name: '女' }).click();
  await expect(group.getByRole('radio', { name: '女' })).toHaveAttribute('aria-checked', 'true');
  await page.reload();
  await expect(page.getByRole('radiogroup', { name: '性別（選填）' }).getByRole('radio', { name: '女' })).toHaveAttribute('aria-checked', 'true');
  expect(((await (await page.request.get('/api/me')).json()) as Me).user.attributes).toEqual({ sample: { gender: 'female' } });
  await page.getByRole('radiogroup', { name: '性別（選填）' }).getByRole('radio', { name: '不指定' }).click();
  await expect(page.getByRole('radiogroup', { name: '性別（選填）' }).getByRole('radio', { name: '不指定' })).toHaveAttribute('aria-checked', 'true');
  expect(((await (await page.request.get('/api/me')).json()) as Me).user.attributes).toEqual({});
  expect(errors).toEqual([]);
});

test('[RATE-08] 個人頁從結算報告算出戰績：沒有對局時局數與勝場是 0，驗證遊戲沒有宣告類別統計鍵所以沒有任何分項', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/');
  await expect(page.locator('.conn--open')).toBeAttached();
  const me = (await (await page.request.get('/api/me')).json()) as { user: { id: string } };
  const profile = (await (await page.request.get(`/api/users/${me.user.id}`)).json()) as { totals: { games: number; wins: number }; byStat: unknown[]; recent: unknown[] };
  expect(profile).toMatchObject({ totals: { games: 0, wins: 0 }, byStat: [], recent: [] });
  await page.goto(`/u/${me.user.id}`);
  const totals = page.locator('.stats');
  await expect(totals.locator('div', { hasText: '局數' }).locator('dd')).toHaveText('0');
  await expect(totals.locator('div', { hasText: '勝場' }).locator('dd')).toHaveText('0');
  // 沒有分項：依統計宣告產生的分項清單（.mini-stats--wrap）一個都沒有
  await expect(page.locator('.mini-stats--wrap')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('[ACH-09] 個人頁列出平台成就與遊戲宣告的成就，還沒有對局時每個成就都顯示進度 0 與各級門檻', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/');
  await expect(page.locator('.conn--open')).toBeAttached();
  const me = (await (await page.request.get('/api/me')).json()) as { user: { id: string } };
  const profile = (await (await page.request.get(`/api/users/${me.user.id}`)).json()) as { achievements: Array<{ id: string; progress: number; tiers: Array<{ unlockedAt: number | null }> }> };
  expect(profile.achievements.map((a) => a.id)).toEqual(expect.arrayContaining(['platform:games-played', 'platform:active-days', 'sample:winning-streak']));
  expect(profile.achievements.every((a) => a.progress === 0 && a.tiers.every((t) => t.unlockedAt === null))).toBe(true);

  await page.goto(`/u/${me.user.id}`);
  const streak = page.locator('[data-achievement="sample:winning-streak"]');
  await expect(streak).toContainText('連勝');
  await expect(streak).toContainText('進度 0 / 2');
  await expect(streak.locator('.ach__tier')).toHaveCount(3);
  await expect(page.locator('[data-achievement="platform:games-played"]')).toContainText('進度 0 / 1');
  expect(errors).toEqual([]);
});

test('[MATCH-30][MATCH-36][REC-07] 練習局暫存 → 個人頁續玩 → 續玩房開始 → 回到同一場對局的牌桌', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/sample');
  await page.getByRole('button', { name: '開始練習' }).click();
  await expect(page.locator('.sm-table')).toBeVisible({ timeout: 20_000 });
  const logBefore = await page.locator('.sm-log__list li').count();

  // 唯一的真人發起暫存：全員同意，對局暫存、回到首頁
  await page.getByRole('button', { name: '暫存對局' }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });
  type Suspended = Array<{ matchId: string; roomId: string | null; seats: unknown[] }>;
  const list = (await (await page.request.get('/api/me/suspended')).json()) as Suspended;
  expect(list).toHaveLength(1);
  const matchId = list[0]!.matchId;
  // 暫存局不能看重播（seed 不外洩）
  expect((await page.request.get(`/api/matches/${matchId}/replay`)).status()).toBe(404);

  // 個人頁列出暫存局，按續玩進續玩房
  const me = (await (await page.request.get('/api/me')).json()) as { user: { id: string } };
  await page.goto(`/u/${me.user.id}`);
  const item = page.getByTestId('suspended-list').locator('li').first();
  await expect(item).toContainText('前沒有續玩就會作廢');
  await item.getByRole('button', { name: '續玩' }).click();
  await expect(page).toHaveURL(/\/room\/[^?]+$/);
  await expect(page.getByText('續玩房：設定與座位沿用暫存的對局')).toBeVisible();
  // 房間的設定鎖住；房主（也是唯一的真人）直接開始
  await expect(page.getByLabel('開始時空位補電腦')).toBeDisabled();
  await page.getByRole('button', { name: '開始對局' }).click();
  await expect(page.locator('.sm-table')).toBeVisible({ timeout: 20_000 });
  // 同一場對局：紀錄從暫存時的狀態接續，暫存清單清空
  expect(await page.locator('.sm-log__list li').count()).toBeGreaterThanOrEqual(logBefore);
  expect((await (await page.request.get('/api/me/suspended')).json()) as Suspended).toEqual([]);
  expect(errors).toEqual([]);
});
