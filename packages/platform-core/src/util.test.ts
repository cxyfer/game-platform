import { describe, expect, it } from 'vitest';
import { rateLimitKey } from './util';

// design Decision 11：以用戶端位址為鍵的限流共用的鍵函式（ID-09g 的情境測試在 apps/server/test/server.test.ts）
describe('rateLimitKey', () => {
  it('IPv4 用完整位址；不同的 IPv4 不共用鍵（不會全部落進同一個 /64）', () => {
    expect(rateLimitKey('1.2.3.4')).toBe('1.2.3.4');
    expect(rateLimitKey('1.2.3.4')).not.toBe(rateLimitKey('1.2.3.5'));
    expect(rateLimitKey('10.0.0.1')).not.toBe(rateLimitKey('192.168.0.1'));
  });

  it('IPv4-mapped IPv6（點分與十六進位寫法、大小寫）都轉回 IPv4；不同的 mapped IPv4 不共用鍵', () => {
    for (const a of ['::ffff:1.2.3.4', '::FFFF:1.2.3.4', '::ffff:0102:0304', '0:0:0:0:0:ffff:102:304', '0000:0000:0000:0000:0000:ffff:0102:0304']) {
      expect(rateLimitKey(a)).toBe('1.2.3.4');
    }
    expect(rateLimitKey('::ffff:1.2.3.4')).not.toBe(rateLimitKey('::ffff:1.2.3.5'));
    expect(rateLimitKey('::ffff:127.0.0.1')).toBe('127.0.0.1');
  });

  it('其他 IPv6 取 /64 前綴：壓縮與展開的寫法共用鍵，不同的 /64 不共用', () => {
    const k = rateLimitKey('2001:db8:1:2::1');
    expect(rateLimitKey('2001:db8:1:2:0:0:0:ffff')).toBe(k);
    expect(rateLimitKey('2001:0DB8:0001:0002:ffff:ffff:ffff:ffff')).toBe(k);
    expect(rateLimitKey('2001:db8:1:2::ffff')).toBe(k);
    expect(rateLimitKey('fe80::1%eth0')).toBe(rateLimitKey('fe80::2'));
    expect(rateLimitKey('2001:db8:1:3::1')).not.toBe(k);
    expect(rateLimitKey('2001:db8::1')).not.toBe(k);
    // /64 的鍵和任何 IPv4 的鍵形狀不同，不會互相碰撞
    expect(k).toContain('/64');
    expect(rateLimitKey('::1')).not.toBe(rateLimitKey('1.0.0.0'));
  });

  it('不是 IP 的值原樣回傳、不丟錯', () => {
    expect(rateLimitKey('unknown')).toBe('unknown');
    expect(rateLimitKey('')).toBe('');
    expect(rateLimitKey('not:an:ip::zz')).toBe('not:an:ip::zz');
  });
});
