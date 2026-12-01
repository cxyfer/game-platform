import { describe, expect, it } from 'vitest';
import { MailLimiter, normalizeMailbox } from './mail-limit';
import { FakeClock, type Logger } from './util';

const MIN = 60_000;
const HOUR = 3600_000;
const DAY = 24 * HOUR;

function recordingLog() {
  const warns: Array<{ msg: string; data?: Record<string, unknown> }> = [];
  const log: Logger = { info() {}, warn: (msg, data) => void warns.push({ msg, data }), error() {} };
  return { log, warns };
}

function limiter(opts: { scale?: number; maxKeys?: number } = {}) {
  const clock = new FakeClock();
  const { log, warns } = recordingLog();
  const rl = new MailLimiter({ clock, log, ...opts });
  return { clock, rl, warns };
}

describe('帳號信件上限的元件（design Decision 9）', () => {
  it('信箱正規化只用在鍵：大小寫、空白、+ 標籤；gmail.com 與 googlemail.com 另去掉點並統一網域', () => {
    expect(normalizeMailbox('  Victim@Example.com ')).toBe('victim@example.com');
    expect(normalizeMailbox('victim+1@example.com')).toBe('victim@example.com');
    expect(normalizeMailbox('Victim+1@gmail.com')).toBe('victim@gmail.com');
    expect(normalizeMailbox('v.ictim@gmail.com')).toBe('victim@gmail.com');
    expect(normalizeMailbox('V.ict.im+x+y@GoogleMail.com')).toBe('victim@gmail.com');
    // 其他網域的點號不去掉
    expect(normalizeMailbox('v.ictim@example.com')).toBe('v.ictim@example.com');
    // 沒有 @ 的值只轉小寫、去空白
    expect(normalizeMailbox(' Weird ')).toBe('weird');
  });

  it('申請者層：每 60 秒 1 封、每小時 3 封、每 24 小時 5 封；不同位址、不同信箱、不同種類分開', () => {
    const { clock, rl } = limiter();
    expect(rl.allow('1.1.1.1', 'a@example.com', 'reset')).toBe(true);
    clock.t += 10_000;
    expect(rl.allow('1.1.1.1', 'a@example.com', 'reset')).toBe(false);
    expect(rl.allow('2.2.2.2', 'a@example.com', 'reset')).toBe(true);
    expect(rl.allow('1.1.1.1', 'b@example.com', 'reset')).toBe(true);
    expect(rl.allow('1.1.1.1', 'a@example.com', 'verify')).toBe(true);
    // 每小時 3 封
    clock.t += MIN;
    expect(rl.allow('1.1.1.1', 'a@example.com', 'reset')).toBe(true);
    clock.t += MIN;
    expect(rl.allow('1.1.1.1', 'a@example.com', 'reset')).toBe(true);
    clock.t += MIN;
    expect(rl.allow('1.1.1.1', 'a@example.com', 'reset')).toBe(false);
    // 每 24 小時 5 封
    clock.t += HOUR;
    expect(rl.allow('1.1.1.1', 'a@example.com', 'reset')).toBe(true);
    clock.t += 2 * MIN;
    expect(rl.allow('1.1.1.1', 'a@example.com', 'reset')).toBe(true);
    clock.t += HOUR;
    expect(rl.allow('1.1.1.1', 'a@example.com', 'reset')).toBe(false);
    // 第一封滿 24 小時後再放行一封
    clock.t += DAY - 2 * HOUR - 4 * MIN - 10_000;
    expect(rl.allow('1.1.1.1', 'a@example.com', 'reset')).toBe(true);
  });

  it('register 與 verify 共用「驗證信」的額度，reset 另外計算；鍵以正規化後的信箱計算', () => {
    const { rl } = limiter();
    expect(rl.allow('1.1.1.1', 'victim@gmail.com', 'verify')).toBe(true);
    expect(rl.allow('1.1.1.1', 'Victim+1@gmail.com', 'register')).toBe(false);
    expect(rl.allow('1.1.1.1', 'v.ictim@googlemail.com', 'verify')).toBe(false);
    expect(rl.allow('1.1.1.1', 'victim@gmail.com', 'reset')).toBe(true);
  });

  it('[ID-09e] 信箱層：不論位址，每 24 小時 20 封；窗口結束前一分鐘仍擋下', () => {
    const { clock, rl } = limiter();
    const out: boolean[] = [];
    for (let i = 0; i < 30; i++) out.push(rl.allow(`10.0.0.${i}`, 'a@example.com', 'reset'));
    expect(out.filter(Boolean)).toHaveLength(20);
    expect(out.slice(0, 20).every(Boolean)).toBe(true);
    expect(rl.allow('10.0.1.1', 'a@example.com', 'verify')).toBe(true);
    // 窗口短於 24 小時時這裡會放行
    clock.t += DAY - MIN;
    expect(rl.allow('10.0.1.3', 'a@example.com', 'reset')).toBe(false);
    clock.t += MIN;
    expect(rl.allow('10.0.1.2', 'a@example.com', 'reset')).toBe(true);
  });

  it('先查兩層所有窗口、全部通過才記錄：被擋下的請求不消耗任何一層的額度', () => {
    const { clock, rl } = limiter();
    // 申請者層擋下（冷卻中反覆申請）不會吃掉信箱層的 20 封
    expect(rl.allow('1.1.1.1', 'a@example.com', 'reset')).toBe(true);
    for (let i = 0; i < 50; i++) expect(rl.allow('1.1.1.1', 'a@example.com', 'reset')).toBe(false);
    const others: boolean[] = [];
    for (let i = 0; i < 25; i++) others.push(rl.allow(`10.0.0.${i}`, 'a@example.com', 'reset'));
    expect(others.filter(Boolean)).toHaveLength(19);
    // 信箱層擋下也不會吃掉申請者層：信箱層的窗口過去之後，第一次申請立即放行（沒有冷卻）
    const { clock: c2, rl: rl2 } = limiter();
    for (let i = 0; i < 20; i++) expect(rl2.allow(`10.0.0.${i}`, 'b@example.com', 'reset')).toBe(true);
    c2.t += HOUR;
    for (let i = 0; i < 5; i++) {
      expect(rl2.allow('9.9.9.9', 'b@example.com', 'reset')).toBe(false);
      c2.t += 2 * MIN;
    }
    c2.t += DAY - HOUR;
    expect(rl2.allow('9.9.9.9', 'b@example.com', 'reset')).toBe(true);
    void clock;
  });

  it('額度乘上 RATE_LIMIT_SCALE（與既有限流相同的取整，至少 1）', () => {
    const { clock, rl } = limiter({ scale: 50 });
    const out: boolean[] = [];
    for (let i = 0; i < 60; i++) out.push(rl.allow('1.1.1.1', 'a@example.com', 'verify'));
    expect(out.filter(Boolean)).toHaveLength(50);
    clock.t += MIN;
    expect(rl.allow('1.1.1.1', 'a@example.com', 'verify')).toBe(true);
    const low = limiter({ scale: 0.1 });
    expect(low.rl.allow('1.1.1.1', 'a@example.com', 'verify')).toBe(true);
    expect(low.rl.allow('1.1.1.1', 'a@example.com', 'verify')).toBe(false);
    // 信箱層 20 × 0.1 = 2
    expect(low.rl.allow('2.2.2.2', 'a@example.com', 'verify')).toBe(true);
    expect(low.rl.allow('3.3.3.3', 'a@example.com', 'verify')).toBe(false);
  });

  it('儲存有上限：每層的鍵數超過上限時依插入順序淘汰最舊的並記 warn', () => {
    const { rl, warns } = limiter({ maxKeys: 3 });
    for (const m of ['a', 'b', 'c']) expect(rl.allow('1.1.1.1', `${m}@example.com`, 'reset')).toBe(true);
    expect(warns).toEqual([]);
    expect(rl.allow('1.1.1.1', 'd@example.com', 'reset')).toBe(true);
    expect(rl.size()).toEqual({ requester: 3, mailbox: 3 });
    expect(warns.length).toBeGreaterThan(0);
    // 最舊的 a 被淘汰（受到淘汰壓力時上限可能少算），b 仍在冷卻中
    expect(rl.allow('1.1.1.1', 'a@example.com', 'reset')).toBe(true);
    expect(rl.allow('1.1.1.1', 'c@example.com', 'reset')).toBe(false);
  });

  it('每個鍵只存窗口需要的時間戳數：反覆被擋下或放行都不會無限成長', () => {
    const { clock, rl } = limiter();
    for (let i = 0; i < 100; i++) {
      for (let j = 0; j < 3; j++) rl.allow(`10.${j}.${i >> 8}.${i & 255}`, 'a@example.com', 'reset');
      rl.allow('1.1.1.1', 'b@example.com', 'reset');
      clock.t += 2 * HOUR;
    }
    expect(rl.maxStoredPerKey()).toEqual({ requester: 5, mailbox: 20 });
  });

  it('過期的鍵以 clock.setTimeout 每分鐘清一次，不在每次呼叫時掃描；close 後不再排程', async () => {
    const { clock, rl } = limiter();
    rl.allow('1.1.1.1', 'a@example.com', 'reset');
    expect(rl.size()).toEqual({ requester: 1, mailbox: 1 });
    expect(clock.pendingTimers()).toBe(1);
    // 不到 24 小時不清
    await clock.advance(DAY - MIN);
    expect(rl.size()).toEqual({ requester: 1, mailbox: 1 });
    await clock.advance(2 * MIN);
    expect(rl.size()).toEqual({ requester: 0, mailbox: 0 });
    expect(clock.pendingTimers()).toBe(1);
    rl.close();
    expect(clock.pendingTimers()).toBe(0);
  });
});
