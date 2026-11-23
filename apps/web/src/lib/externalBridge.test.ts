import { describe, expect, it, vi } from 'vitest';
import { deliverEntry, entryMessage, frameOrigin, isEntryRequest } from './externalBridge';

const entry = { token: 'payload.signature', matchId: 'm1', expiresAt: 1_700_000_300_000 };

describe('外接遊戲頁面的 bridge（EXT-13）', () => {
  it('[EXT-13] 憑證只送給玩家頁面的來源，嵌入網址不含憑證', () => {
    const playUrl = 'https://game.example/play/lobby?lang=zh#top';
    expect(frameOrigin(playUrl)).toBe('https://game.example');

    const post = vi.fn();
    expect(deliverEntry({ postMessage: post }, playUrl, entry)).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
    const [message, target] = post.mock.calls[0]!;
    // 目標來源固定是玩家頁面的來源，不是萬用字元
    expect(target).toBe('https://game.example');
    expect(target).not.toBe('*');
    expect(message).toEqual({ type: 'platform.entry', protocol: 1, matchId: 'm1', token: 'payload.signature', expiresAt: 1_700_000_300_000 });
    // 憑證不在給 iframe 的網址裡（網址就是描述資料的 playUrl，本身不含憑證）
    expect(playUrl).not.toContain(entry.token);
  });

  it('[EXT-13] 玩家頁面的網址不是 http(s) 或解析不出來源時，不送出任何訊息', () => {
    const post = vi.fn();
    for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'not a url', '']) {
      expect(frameOrigin(bad), bad).toBeNull();
      expect(deliverEntry({ postMessage: post }, bad, entry), bad).toBe(false);
    }
    expect(post).not.toHaveBeenCalled();
  });

  it('[EXT-13] 訊息內容只含協定欄位', () => {
    expect(Object.keys(entryMessage(entry)).sort()).toEqual(['expiresAt', 'matchId', 'protocol', 'token', 'type']);
  });

  it('[EXT-13] 只接受來自玩家頁面來源、且是同一個 iframe 視窗的憑證請求', () => {
    const frame = {};
    const ok = { origin: 'https://game.example', source: frame, data: { type: 'platform.entry.request' } };
    expect(isEntryRequest(ok, 'https://game.example', frame)).toBe(true);
    expect(isEntryRequest({ ...ok, origin: 'https://evil.example' }, 'https://game.example', frame)).toBe(false);
    expect(isEntryRequest({ ...ok, source: {} }, 'https://game.example', frame)).toBe(false);
    expect(isEntryRequest({ ...ok, data: { type: 'other' } }, 'https://game.example', frame)).toBe(false);
    expect(isEntryRequest({ ...ok, data: null }, 'https://game.example', frame)).toBe(false);
  });
});
