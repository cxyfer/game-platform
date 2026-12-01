// 發起 OAuth 後跳轉被取消（Esc／停止鈕）時的恢復（ID-08b 前端部分，design Decision 7、8）：
// 頁面沒有卸載也不會有 pageshow，逾時後要恢復即時連線與按鈕。
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

class FakeWS {
  static all: FakeWS[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeWS.all.push(this);
  }
  send() {}
  close() {}
}

let assign: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  FakeWS.all = [];
  assign = vi.fn();
  vi.stubGlobal('WebSocket', FakeWS);
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost', assign });
  vi.stubGlobal('window', { location: { assign } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ url: 'https://accounts.example.com/auth' }), { status: 200 })),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function load() {
  vi.resetModules();
  const oauth = await import('./oauth');
  const { realtime } = await import('./realtime');
  return { ...oauth, realtime };
}

it('[ID-08b] 跳轉被取消、頁面留在原處：逾時後恢復即時連線並清掉 busy', async () => {
  const { startOAuth, realtime, OAUTH_NAV_FALLBACK_MS } = await load();
  realtime.start();
  const onStalled = vi.fn();

  await startOAuth('google', {}, onStalled);
  expect(assign).toHaveBeenCalledWith('https://accounts.example.com/auth');
  // 跳轉期間連線維持停止
  expect(realtime.isStopped).toBe(true);
  await vi.advanceTimersByTimeAsync(OAUTH_NAV_FALLBACK_MS - 1);
  expect(realtime.isStopped).toBe(true);
  expect(onStalled).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(1);
  expect(realtime.isStopped).toBe(false);
  expect(FakeWS.all).toHaveLength(2);
  expect(onStalled).toHaveBeenCalledTimes(1);
});

it('[ID-08b] 逾時前別的流程停止了連線（例如改用表單登入）：逾時只清掉 busy，不在那個操作中途重連', async () => {
  const { startOAuth, realtime, OAUTH_NAV_FALLBACK_MS } = await load();
  realtime.start();
  const onStalled = vi.fn();

  await startOAuth('discord', { mode: 'bind' }, onStalled);
  // 登入操作先停止連線，回應還沒回來
  realtime.stop();
  await vi.advanceTimersByTimeAsync(OAUTH_NAV_FALLBACK_MS);
  expect(realtime.isStopped).toBe(true);
  expect(FakeWS.all).toHaveLength(1);
  expect(onStalled).toHaveBeenCalledTimes(1);
});

it('[ID-08b] 發起失敗時不排逾時恢復，錯誤交給呼叫端', async () => {
  const { startOAuth, realtime, OAUTH_NAV_FALLBACK_MS } = await load();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ error: 'rate-limited', messageKey: 'platform.err.rate-limited' }), { status: 429 })),
  );
  realtime.start();
  const onStalled = vi.fn();
  await expect(startOAuth('google', {}, onStalled)).rejects.toThrow();
  expect(realtime.isStopped).toBe(false);
  await vi.advanceTimersByTimeAsync(OAUTH_NAV_FALLBACK_MS);
  expect(onStalled).not.toHaveBeenCalled();
  expect(FakeWS.all).toHaveLength(1);
});
