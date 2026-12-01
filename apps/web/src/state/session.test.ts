// 前端的 session 重新取得與即時連線的搭配（ID-07c 前端部分，design Decision 7）：
// 以假的 WebSocket 與 fetch 驗證 4001 處理、single-flight 與連續失敗檢查。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeWS {
  static OPEN = 1;
  static all: FakeWS[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  closedByClient = false;
  constructor(readonly url: string) {
    FakeWS.all.push(this);
  }
  send() {}
  close() {
    this.closedByClient = true;
  }
  open() {
    this.readyState = FakeWS.OPEN;
    this.onopen?.();
  }
  /** 模擬伺服器或網路關閉；已被 stop() 卸下處理器的連線不會有任何作用，和瀏覽器一致 */
  serverClose(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

interface Call {
  method: string;
  path: string;
}
let calls: Call[];
let meStatus: number;
const user = (id: string) => ({ id, name: id, kind: 'guest', role: 'user', emailVerified: false, credentials: [], pendingEmail: null, attributes: {} });
let sessionSeq: number;
/** 設定時 POST /api/session 回這個 id（cookie 仍有效、伺服器沿用目前的使用者）；null 表示每次建立新訪客 */
let sessionSameId: string | null;

async function load() {
  vi.resetModules();
  const session = await import('./session');
  const { realtime } = await import('../lib/realtime');
  const { getState, setState } = await import('./store');
  return { ...session, realtime, getState, setState };
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeWS.all = [];
  calls = [];
  meStatus = 200;
  sessionSeq = 0;
  sessionSameId = null;
  vi.stubGlobal('WebSocket', FakeWS);
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: { method?: string }) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, path });
      if (method === 'GET' && path === '/api/me') {
        return meStatus === 200
          ? new Response(JSON.stringify({ user: user('current') }), { status: 200 })
          : new Response(JSON.stringify({ error: 'unauthorized', messageKey: 'platform.err.unauthorized' }), { status: meStatus });
      }
      if (method === 'POST' && path === '/api/session') {
        // 模擬網路往返，讓同時進行的呼叫有機會重疊
        await new Promise((r) => setTimeout(r, 20));
        return new Response(JSON.stringify({ user: user(sessionSameId ?? `guest${++sessionSeq}`) }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    }),
  );
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const posts = () => calls.filter((c) => c.method === 'POST' && c.path === '/api/session').length;
const gets = () => calls.filter((c) => c.method === 'GET' && c.path === '/api/me').length;

describe('即時連線與 session 重新取得', () => {
  it('[ID-07c] 已停止的連線的 close 事件被忽略：自己登出不會觸發 4001 處理，也不會多出一條連線', async () => {
    const { realtime, sessionChanged } = await load();
    realtime.start();
    const first = FakeWS.all[0]!;
    first.open();

    // 登出：先停止，伺服器隨即以 4001 關閉舊連線，之後由 sessionChanged 重連
    realtime.stop();
    first.serverClose(4001);
    const p = sessionChanged();
    await vi.advanceTimersByTimeAsync(1000);
    await p;
    // 再等過任何可能的重連與 4001 等待時間
    await vi.advanceTimersByTimeAsync(20_000);

    expect(posts()).toBe(1);
    expect(gets()).toBe(0);
    // 只有一條新連線（原本一條＋重連一條）
    expect(FakeWS.all).toHaveLength(2);
  });

  it('[ID-07c] 停止後重新啟動，舊連線遲到的 close 不會排出多餘的重連', async () => {
    const { realtime } = await load();
    realtime.start();
    const old = FakeWS.all[0]!;
    realtime.restart();
    old.serverClose(1006);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(FakeWS.all).toHaveLength(2);
  });

  it('[ID-07c] 非自己造成的 4001：等 0～500ms 後 GET /api/me，cookie 有效就沿用、不 POST /api/session，並重連', async () => {
    const { realtime, getState } = await load();
    realtime.start();
    FakeWS.all[0]!.open();

    FakeWS.all[0]!.serverClose(4001);
    // 等待期間還沒有任何請求（Math.random = 0.5，等 250ms）
    await vi.advanceTimersByTimeAsync(200);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);

    expect(gets()).toBe(1);
    expect(posts()).toBe(0);
    expect(FakeWS.all).toHaveLength(2);
    expect(getState().me?.id).toBe('current');
  });

  it('[ID-07c] 非自己造成的 4001 且 cookie 已失效（401）：只 POST /api/session 一次，再重連', async () => {
    const { realtime, getState } = await load();
    meStatus = 401;
    realtime.start();
    FakeWS.all[0]!.open();

    FakeWS.all[0]!.serverClose(4001);
    await vi.advanceTimersByTimeAsync(1000);

    expect(gets()).toBe(1);
    expect(posts()).toBe(1);
    expect(FakeWS.all).toHaveLength(2);
    expect(getState().me?.id).toBe('guest1');
  });

  it('[ID-07c] 4001 處理與 sessionChanged() 重疊時共用同一個進行中的 POST /api/session', async () => {
    const { realtime, sessionChanged, getState } = await load();
    meStatus = 401;
    realtime.start();
    FakeWS.all[0]!.open();

    // 另一個分頁造成的 4001，等待 250ms；同時本分頁正好有一個 sessionChanged()（POST 要 20ms）
    FakeWS.all[0]!.serverClose(4001);
    await vi.advanceTimersByTimeAsync(240);
    const p = sessionChanged();
    await vi.advanceTimersByTimeAsync(15);
    // 4001 處理的等待結束時 POST 仍在進行：共用它，不另外 GET 也不再 POST
    await vi.advanceTimersByTimeAsync(5000);
    await p;

    expect(posts()).toBe(1);
    expect(getState().me?.id).toBe('guest1');
    // 兩邊都重連過，最後只剩一條有效連線（其餘都已被停止）
    const live = FakeWS.all.filter((w) => !w.closedByClient && w.readyState !== 3);
    expect(live).toHaveLength(1);
  });

  it('[ID-07c] 連線連續 3 次還沒開啟就關閉：GET /api/me，回 401 才重新取得 session 並重連', async () => {
    const { realtime, getState } = await load();
    meStatus = 401;
    realtime.start();
    for (let i = 0; i < 2; i++) {
      FakeWS.all[i]!.serverClose(1006);
      await vi.advanceTimersByTimeAsync(11_000);
    }
    // 還不到 3 次：沒有檢查
    expect(gets()).toBe(0);
    FakeWS.all[2]!.serverClose(1006);
    await vi.advanceTimersByTimeAsync(100);

    expect(gets()).toBe(1);
    expect(posts()).toBe(1);
    expect(getState().me?.id).toBe('guest1');
    const live = FakeWS.all.filter((w) => !w.closedByClient && w.readyState !== 3);
    expect(live).toHaveLength(1);
  });

  it('[ID-07c] 連續 3 次還沒開啟就關閉但 cookie 仍有效：不 POST /api/session，繼續退避重連', async () => {
    const { realtime } = await load();
    realtime.start();
    for (let i = 0; i < 3; i++) {
      FakeWS.all[i]!.serverClose(1006);
      await vi.advanceTimersByTimeAsync(11_000);
    }
    expect(gets()).toBe(1);
    expect(posts()).toBe(0);
    // 仍在重連
    expect(FakeWS.all.length).toBeGreaterThanOrEqual(4);
  });

  describe('登入與進行中的 4001 重新取得 session 重疊', () => {
    // 模擬瀏覽器的 cookie：回應產生時就寫入 Set-Cookie，和前端是否採用回應無關
    let cookie: string;
    let loginOk: boolean;
    let loginMs: number;
    beforeEach(() => {
      cookie = 'revoked';
      vi.stubGlobal(
        'fetch',
        vi.fn(async (path: string, init?: { method?: string }) => {
          const method = init?.method ?? 'GET';
          calls.push({ method, path });
          if (method === 'GET' && path === '/api/me') {
            return cookie === 'revoked'
              ? new Response(JSON.stringify({ error: 'unauthorized', messageKey: 'platform.err.unauthorized' }), { status: 401 })
              : new Response(JSON.stringify({ user: user(cookie) }), { status: 200 });
          }
          if (method === 'POST' && path === '/api/session') {
            await new Promise((r) => setTimeout(r, 20));
            // 伺服器收到失效的 cookie：建立新訪客
            cookie = `guest${++sessionSeq}`;
            return new Response(JSON.stringify({ user: user(cookie) }), { status: 200 });
          }
          if (method === 'POST' && path === '/api/auth/login') {
            await new Promise((r) => setTimeout(r, loginMs));
            if (!loginOk) {
              return new Response(JSON.stringify({ error: 'bad-credentials', messageKey: 'platform.err.bad-credentials' }), { status: 401 });
            }
            cookie = 'member';
            return new Response(JSON.stringify({ user: { ...user('member'), kind: 'member' } }), { status: 200 });
          }
          return new Response('{}', { status: 200 });
        }),
      );
    });

    async function overlap() {
      const s = await load();
      const { api } = await import('../lib/http');
      s.setState({ me: { ...user('oldMember'), kind: 'member', credentials: ['password'] } as never });
      s.realtime.start();
      FakeWS.all[0]!.open();
      // 別的裝置按了登出其他裝置：等 250ms 後 GET /api/me 回 401，開始 POST /api/session
      FakeWS.all[0]!.serverClose(4001);
      await vi.advanceTimersByTimeAsync(255);
      expect(posts()).toBe(1);
      const p = s.changeSession(() => api('POST', '/api/auth/login', { email: 'a@example.com', password: 'p' }));
      return { s, p };
    }

    it('[ID-07c] 登入失敗：畫面上的使用者與 cookie 都是重新取得的訪客', async () => {
      loginOk = false;
      loginMs = 50;
      const { s, p } = await overlap();
      const failed = p.then(
        () => null,
        (e: unknown) => e,
      );
      await vi.advanceTimersByTimeAsync(1000);
      expect(await failed).toBeInstanceOf(Error);
      expect(cookie).toBe('guest1');
      expect(s.getState().me?.id).toBe(cookie);
      expect(s.getState().me?.kind).toBe('guest');
      expect(s.realtime.isStopped).toBe(false);
    });

    it('[ID-07c] 登入成功且回應比 POST /api/session 早到：cookie 與畫面上的使用者都是登入的會員', async () => {
      loginOk = true;
      loginMs = 1;
      const { s, p } = await overlap();
      await vi.advanceTimersByTimeAsync(1000);
      await p;
      expect(cookie).toBe('member');
      expect(s.getState().me?.id).toBe(cookie);
      expect(posts()).toBe(1);
    });
  });

  it('[ID-07c] 曾經開啟過的連線被關閉不計入連續失敗', async () => {
    const { realtime } = await load();
    realtime.start();
    for (let i = 0; i < 4; i++) {
      FakeWS.all[i]!.open();
      FakeWS.all[i]!.serverClose(1006);
      await vi.advanceTimersByTimeAsync(11_000);
    }
    expect(gets()).toBe(0);
  });

  describe('API 回 unauthorized 後重新同步 session（驗證頁、註冊頁）', () => {
    const room = { id: 'r1' } as never;

    it('[ID-04f] cookie 仍有效：POST /api/session 沿用目前的使用者，只更新身分、保留房間，並重連', async () => {
      const { realtime, resyncSession, getState, setState } = await load();
      sessionSameId = 'current';
      setState({ me: user('current') as never, room });
      realtime.start();
      FakeWS.all[0]!.open();

      const p = resyncSession();
      await vi.advanceTimersByTimeAsync(100);
      expect(await p).toBe(false);

      expect(posts()).toBe(1);
      expect(getState().me?.id).toBe('current');
      expect(getState().room).toBe(room);
      expect(realtime.isStopped).toBe(false);
      expect(FakeWS.all).toHaveLength(2);
      expect(FakeWS.all[0]!.closedByClient).toBe(true);
    });

    it('[ID-04f] session 已失效：取得新的訪客、清掉舊身分的房間，回傳身分已變更', async () => {
      const { realtime, resyncSession, getState, setState } = await load();
      setState({ me: user('old') as never, room });
      realtime.start();

      const p = resyncSession();
      await vi.advanceTimersByTimeAsync(100);
      expect(await p).toBe(true);

      expect(posts()).toBe(1);
      expect(getState().me?.id).toBe('guest1');
      expect(getState().room).toBeNull();
      expect(realtime.isStopped).toBe(false);
    });

    it('[ID-04f] 與進行中的 4001 重新取得 session 重疊時共用同一個 POST /api/session', async () => {
      const { realtime, resyncSession, getState, setState } = await load();
      meStatus = 401;
      setState({ me: user('old') as never });
      realtime.start();
      FakeWS.all[0]!.open();
      // 4001 處理等 250ms 後 GET /api/me 回 401、開始 POST（要 20ms）
      FakeWS.all[0]!.serverClose(4001);
      await vi.advanceTimersByTimeAsync(255);
      expect(posts()).toBe(1);

      const p = resyncSession();
      await vi.advanceTimersByTimeAsync(5000);
      expect(await p).toBe(true);

      expect(posts()).toBe(1);
      expect(getState().me?.id).toBe('guest1');
      const live = FakeWS.all.filter((w) => !w.closedByClient && w.readyState !== 3);
      expect(live).toHaveLength(1);
    });

    it('[ID-04f] 重新取得 session 失敗：仍以目前的 cookie 重連，錯誤交給呼叫端', async () => {
      const { realtime, resyncSession, getState, setState } = await load();
      setState({ me: user('old') as never });
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(JSON.stringify({ error: 'rate-limited', messageKey: 'platform.err.rate-limited' }), { status: 429 })),
      );
      realtime.start();
      await expect(resyncSession()).rejects.toThrow();
      expect(getState().me?.id).toBe('old');
      expect(realtime.isStopped).toBe(false);
    });
  });
});
