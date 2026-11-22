import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';

// ─── 時鐘（測試時可替換成假時鐘） ───

export interface TimerHandle {
  cancel(): void;
}

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): TimerHandle;
}

export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout(fn, ms) {
    const h = setTimeout(fn, Math.max(0, ms));
    h.unref?.();
    return { cancel: () => clearTimeout(h) };
  },
};

/** 測試用：手動推進時間 */
export class FakeClock implements Clock {
  t = 1_700_000_000_000;
  private timers: Array<{ at: number; fn: () => void; id: number; dead: boolean }> = [];
  private seq = 0;
  now() {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number): TimerHandle {
    const timer = { at: this.t + Math.max(0, ms), fn, id: this.seq++, dead: false };
    this.timers.push(timer);
    return { cancel: () => void (timer.dead = true) };
  }
  /** 推進時間並依序觸發到期的計時器；每觸發一個就讓出事件迴圈，讓非同步工作跑完 */
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    for (;;) {
      await flush();
      const due = this.timers
        .filter((x) => !x.dead && x.at <= end)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      due.dead = true;
      this.t = Math.max(this.t, due.at);
      due.fn();
    }
    this.t = end;
    await flush();
  }
  pendingTimers(): number {
    return this.timers.filter((x) => !x.dead).length;
  }
}

export async function flush(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setImmediate(r));
}

// ─── 隨機與雜湊 ───

export const uuid = (): string => randomUUID();

export function token(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** 排除容易混淆的字元：0/O、1/I/L（P-ROOM-01） */
export const INVITE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function inviteCode(): string {
  let s = '';
  for (let i = 0; i < 6; i++) s += INVITE_ALPHABET[randomInt(INVITE_ALPHABET.length)];
  return s;
}

export function randomSeed(): Uint8Array {
  return new Uint8Array(randomBytes(32));
}

// ─── seed 加密（SPEC §12：matches.seed 加密存放） ───

export class SeedCipher {
  private key: Buffer;
  constructor(key: string) {
    const raw = /^[0-9a-f]{64}$/i.test(key) ? Buffer.from(key, 'hex') : Buffer.from(key, 'base64');
    if (raw.length !== 32) throw new Error('SEED_ENCRYPTION_KEY must be 32 bytes (64 hex chars or base64)');
    this.key = raw;
  }
  encrypt(seed: Uint8Array): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([c.update(seed), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
  }
  decrypt(text: string): Uint8Array {
    const raw = Buffer.from(text, 'base64');
    const d = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return new Uint8Array(Buffer.concat([d.update(raw.subarray(28)), d.final()]));
  }
}

// ─── 限流 ───

/** token bucket：每 `per` 毫秒最多 `limit` 次 */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(
    private limit: number,
    private per: number,
    private clock: Clock = realClock,
  ) {}
  allow(key: string): boolean {
    const now = this.clock.now();
    const xs = (this.hits.get(key) ?? []).filter((t) => now - t < this.per);
    if (xs.length >= this.limit) {
      this.hits.set(key, xs);
      return false;
    }
    xs.push(now);
    this.hits.set(key, xs);
    if (this.hits.size > 10_000) this.gc(now);
    return true;
  }
  private gc(now: number) {
    for (const [k, xs] of this.hits) if (!xs.some((t) => now - t < this.per)) this.hits.delete(k);
  }
}

// ─── 結構化 log ───

export interface Logger {
  info(msg: string, data?: Record<string, unknown>): void;
  warn(msg: string, data?: Record<string, unknown>): void;
  error(msg: string, data?: Record<string, unknown>): void;
}

export const jsonLogger: Logger = {
  info: (msg, data) => console.log(JSON.stringify({ level: 'info', t: new Date().toISOString(), msg, ...data })),
  warn: (msg, data) => console.warn(JSON.stringify({ level: 'warn', t: new Date().toISOString(), msg, ...data })),
  error: (msg, data) => console.error(JSON.stringify({ level: 'error', t: new Date().toISOString(), msg, ...data })),
};

export const silentLogger: Logger = { info() {}, warn() {}, error() {} };

export function toBase64(b: Uint8Array): string {
  return Buffer.from(b).toString('base64');
}
