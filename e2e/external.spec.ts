// 外接遊戲（ADR-0002 方式二）的端到端：兩位玩家在平台開房、開局，嵌入的遊戲頁面經 postMessage 收到有效的入場憑證；
// 遊戲伺服器送出簽章報告後房間回到可再來一局，沒有重播連結。遊戲伺服器是 e2e/support/fake-external-game.mjs。
import { expect, test } from '@playwright/test';

const EXT_PORT = Number(process.env.E2E_EXT_PORT ?? 3211);

test('[EXT-13][EXT-10] 外接遊戲：憑證經 bridge 交給嵌入頁面（不在網址裡）；報告結算後個人頁沒有重播連結', async ({ browser, baseURL }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', '兩位玩家用兩個獨立的瀏覽器環境，桌面版跑一次即可');
  const host = await browser.newContext({ baseURL, locale: 'zh-TW' });
  const guest = await browser.newContext({ baseURL, locale: 'zh-TW' });
  const a = await host.newPage();
  const b = await guest.newPage();
  const errors: string[] = [];
  for (const p of [a, b]) p.on('pageerror', (e) => errors.push(e.message));

  // 外接遊戲出現在遊戲清單，大廳沒有快速配對與練習（它們需要平台執行的規則）
  await a.goto('/arena');
  await expect(a.getByRole('heading', { name: 'arena', level: 1 })).toBeVisible();
  await expect(a.getByRole('button', { name: '開始練習' })).toHaveCount(0);
  await a.getByRole('button', { name: '開房間' }).first().click();
  const dialog = a.getByRole('dialog');
  // 外接遊戲的房間設定沒有電腦補位
  await expect(dialog.getByLabel('開始時空位補電腦')).toHaveCount(0);
  await dialog.getByRole('button', { name: '開房間' }).click();
  await expect(a).toHaveURL(/\/room\/[^?]+$/);

  await b.goto(a.url());
  await b.getByRole('button', { name: '準備' }).click();
  await expect(a.getByRole('button', { name: '開始對局' })).toBeEnabled({ timeout: 15_000 });
  await a.getByRole('button', { name: '開始對局' }).click();

  // 兩位玩家的頁面都嵌入了遊戲頁面；憑證不在 iframe 的網址裡，頁面收到並驗證通過
  for (const p of [a, b]) {
    const frame = p.locator('iframe.external-frame');
    await expect(frame).toHaveAttribute('src', `http://localhost:${EXT_PORT}/play`);
    await expect(p.frameLocator('iframe.external-frame').locator('#status')).toHaveText(/^entry ok seat=[01] match=\S+$/, { timeout: 15_000 });
  }

  // 遊戲伺服器送出簽章報告：平台結算並結束對局，房間回到等待下一局，且沒有重播連結（EXT-10）
  const done = await fetch(`http://localhost:${EXT_PORT}/finish`, { method: 'POST' });
  expect(done.status).toBe(200);
  expect(await done.json()).toMatchObject({ ok: true, duplicate: false });
  await expect(a.getByText('上一局')).toBeVisible({ timeout: 15_000 });
  await expect(a.getByRole('button', { name: '再來一局' })).toBeVisible();
  await expect(a.getByRole('link', { name: '觀看重播' })).toHaveCount(0);

  // 個人頁的最近對局列出這一場（規則組名稱來自遊戲自帶的字串），沒有重播連結
  await a.goto('/profile');
  await expect(a.getByRole('cell', { name: '混戰' })).toBeVisible();
  await expect(a.getByRole('link', { name: '重播' })).toHaveCount(0);
  expect(errors).toEqual([]);
  await host.close();
  await guest.close();
});
