import type { Clock, Logger, TimerHandle } from './util';

/**
 * 帳號信件的種類：`verify`（升級前留下的憑證）與 `register`（註冊驗證）共用「驗證信」的額度，`reset` 另外計算（design Decision 9）。
 */
export type MailKind = 'verify' | 'register' | 'reset';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 申請者層（ID-09d）：每 60 秒 1 封、每小時 3 封、每 24 小時 5 封 */
const REQUESTER_WINDOWS: ReadonlyArray<readonly [per: number, limit: number]> = [
  [MINUTE, 1],
  [HOUR, 3],
  [DAY, 5],
];
/** 信箱層（ID-09e）：每 24 小時 20 封，不論誰申請 */
const MAILBOX_WINDOWS: ReadonlyArray<readonly [per: number, limit: number]> = [[DAY, 20]];
/** 每層最多保存的鍵數 */
const MAX_KEYS = 100_000;
/** 清理過期鍵的間隔 */
const SWEEP_MS = MINUTE;

/**
 * 信箱正規化（ID-09f）：只用在限流的鍵，不改變存進憑證的 Email。
 * 轉小寫、去空白，去掉 local part 中 `+` 之後的部分；`gmail.com`、`googlemail.com` 再去掉 local part 的點，網域統一成 `gmail.com`。
 */
export function normalizeMailbox(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf('@');
  if (at < 0) return e;
  let local = e.slice(0, at);
  let domain = e.slice(at + 1);
  const plus = local.indexOf('+');
  if (plus >= 0) local = local.slice(0, plus);
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.replace(/\./g, '');
    domain = 'gmail.com';
  }
  return `${local}@${domain}`;
}

/** 一層限流：鍵 → 依時間排序的寄信時間戳，最多保存 `cap` 個（窗口需要的數量） */
class Layer {
  private hits = new Map<string, number[]>();
  readonly windows: ReadonlyArray<readonly [number, number]>;
  readonly cap: number;
  readonly longest: number;
  constructor(
    readonly name: string,
    windows: ReadonlyArray<readonly [number, number]>,
    scale: (n: number) => number,
    private maxKeys: number,
    private onEvict: (layer: string) => void,
  ) {
    this.windows = windows.map(([per, limit]) => [per, scale(limit)] as const);
    this.cap = Math.max(...this.windows.map(([, limit]) => limit));
    this.longest = Math.max(...this.windows.map(([per]) => per));
  }
  /** 只查不記錄 */
  passes(key: string, now: number): boolean {
    const xs = this.hits.get(key);
    if (!xs) return true;
    for (const [per, limit] of this.windows) {
      let n = 0;
      for (let i = xs.length - 1; i >= 0 && now - xs[i]! < per; i--) n++;
      if (n >= limit) return false;
    }
    return true;
  }
  record(key: string, now: number): void {
    let xs = this.hits.get(key);
    if (!xs) {
      // 超過鍵數上限時依插入順序淘汰最舊的（受到淘汰壓力時上限可能少算）
      while (this.hits.size >= this.maxKeys) {
        const oldest = this.hits.keys().next().value as string;
        this.hits.delete(oldest);
        this.onEvict(this.name);
      }
      this.hits.set(key, (xs = []));
    }
    xs.push(now);
    if (xs.length > this.cap) xs.splice(0, xs.length - this.cap);
  }
  /** 刪除最新的時間戳也已超出最長窗口的鍵 */
  sweep(now: number): void {
    for (const [k, xs] of this.hits) if (now - xs[xs.length - 1]! >= this.longest) this.hits.delete(k);
  }
  get size(): number {
    return this.hits.size;
  }
  maxStored(): number {
    let m = 0;
    for (const xs of this.hits.values()) m = Math.max(m, xs.length);
    return m;
  }
}

export interface MailLimiterOptions {
  clock: Clock;
  log: Logger;
  /** `RATE_LIMIT_SCALE`：額度的倍數，取整方式與其他限流相同（至少 1） */
  scale?: number;
  /** 每層最多保存的鍵數（預設 10 萬） */
  maxKeys?: number;
}

/**
 * 帳號信件上限（ID-09d、ID-09e、ID-09f，design Decision 9）：兩層限流，同步地先查所有窗口與兩層（不記錄），
 * 全部通過才一次記錄；查與記錄之間沒有 await，被擋下的請求不消耗任何一層的額度。
 * 存在記憶體，重啟歸零、不跨行程共享，與既有的限流相同。
 */
export class MailLimiter {
  private requester: Layer;
  private mailbox: Layer;
  private clock: Clock;
  private log: Logger;
  private timer: TimerHandle | null;
  /** 上次清理以來淘汰的鍵數；每個清理週期只在第一次淘汰時記一筆 warn，避免洗版 */
  private evicted = 0;

  constructor(opts: MailLimiterOptions) {
    this.clock = opts.clock;
    this.log = opts.log;
    const s = opts.scale ?? 1;
    const scale = (n: number) => Math.max(1, Math.round(n * s));
    const maxKeys = opts.maxKeys ?? MAX_KEYS;
    const onEvict = (layer: string) => {
      if (this.evicted++ === 0) this.log.warn('mail limiter evicted the oldest key: too many keys', { layer, maxKeys });
    };
    this.requester = new Layer('requester', REQUESTER_WINDOWS, scale, maxKeys, onEvict);
    this.mailbox = new Layer('mailbox', MAILBOX_WINDOWS, scale, maxKeys, onEvict);
    this.timer = this.clock.setTimeout(() => this.tick(), SWEEP_MS);
  }

  /**
   * 是否可以寄出這封帳號信件；可以時同時記錄。
   * `requester` 是用戶端位址的限流鍵（ID-09b、ID-09g 的 rateLimitKey），`email` 原樣傳入，在這裡正規化。
   */
  allow(requester: string, email: string, kind: MailKind): boolean {
    const group = kind === 'reset' ? 'reset' : 'verification';
    const box = `${normalizeMailbox(email)}|${group}`;
    const who = `${requester}|${box}`;
    const now = this.clock.now();
    if (!this.requester.passes(who, now) || !this.mailbox.passes(box, now)) return false;
    this.requester.record(who, now);
    this.mailbox.record(box, now);
    return true;
  }

  /** 停止定期清理（伺服器關閉時） */
  close(): void {
    this.timer?.cancel();
    this.timer = null;
  }

  /** 測試用：各層目前的鍵數 */
  size(): { requester: number; mailbox: number } {
    return { requester: this.requester.size, mailbox: this.mailbox.size };
  }

  /** 測試用：各層單一鍵保存的最多時間戳數 */
  maxStoredPerKey(): { requester: number; mailbox: number } {
    return { requester: this.requester.maxStored(), mailbox: this.mailbox.maxStored() };
  }

  private tick(): void {
    // 先排下一次再清理，避免清理出錯時停止排程
    this.timer = this.clock.setTimeout(() => this.tick(), SWEEP_MS);
    const now = this.clock.now();
    this.requester.sweep(now);
    this.mailbox.sweep(now);
    if (this.evicted > 1) this.log.warn('mail limiter evicted keys since the last sweep', { count: this.evicted });
    this.evicted = 0;
  }
}
