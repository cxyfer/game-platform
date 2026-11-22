import { Worker } from 'node:worker_threads';
import type { BotRequest, BotRunner, Logger } from '@platform/core';
import type { GameSource } from './games';

interface Job {
  id: number;
  req: BotRequest;
  resolve: (cmd: unknown) => void;
  reject: (e: Error) => void;
}

interface Slot {
  worker: Worker;
  busy: Job | null;
}

/**
 * worker thread pool（P-BOT-01）：主執行緒不跑搜尋。
 * 每個 worker 一次只處理一個請求；其餘排隊。worker 異常結束就重建，進行中的請求以錯誤結束，
 * 由對局 actor 改用 onTimeout 指令（P-BOT-03）。
 */
export class WorkerBotPool implements BotRunner {
  private slots: Slot[] = [];
  private queue: Job[] = [];
  private seq = 0;
  private closed = false;
  private entry: URL;

  constructor(
    size: number,
    private log: Logger,
    /** worker 自己載入同一份遊戲清單（ADR-0005） */
    private games: GameSource,
  ) {
    // 開發時跑 .ts（tsx 的 loader 會由 execArgv 傳給 worker）；建置後是同目錄的 .js
    const ext = new URL(import.meta.url).pathname.endsWith('.ts') ? '.ts' : '.js';
    this.entry = new URL(`./bot-worker${ext}`, import.meta.url);
    for (let i = 0; i < size; i++) this.slots.push(this.spawn());
  }

  private spawn(): Slot {
    // 用 tsx 啟動時 execArgv 已帶 loader；在其他 runner（例如 vitest）裡跑 .ts 時自己補上
    // 只比對 tsx loader 本身（…/tsx/dist/…），pnpm 的目錄名稱可能剛好含有 "tsx@x.y.z"
    const hasTsx = process.execArgv.some((a) => a === 'tsx' || a === 'tsx/esm' || /[\\/]tsx[\\/]dist[\\/]/.test(a));
    const needsLoader = this.entry.pathname.endsWith('.ts') && !hasTsx;
    const worker = new Worker(this.entry, {
      workerData: this.games,
      ...(needsLoader ? { execArgv: [...process.execArgv, '--import', 'tsx'] } : {}),
    });
    const slot: Slot = { worker, busy: null };
    worker.on('message', (msg: { id: number; ok: boolean; cmd?: unknown; error?: string }) => {
      const job = slot.busy;
      if (!job || job.id !== msg.id) return;
      slot.busy = null;
      if (msg.ok) job.resolve(msg.cmd);
      else job.reject(new Error(msg.error));
      this.pump();
    });
    worker.on('error', (e) => this.log.error('bot worker error', { error: String(e) }));
    worker.on('exit', (code) => {
      const job = slot.busy;
      slot.busy = null;
      job?.reject(new Error(`bot worker exited (${code})`));
      if (this.closed) return;
      this.log.warn('bot worker restarted', { code });
      const i = this.slots.indexOf(slot);
      if (i >= 0) this.slots[i] = this.spawn();
      this.pump();
    });
    return slot;
  }

  decide(req: BotRequest): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('bot pool closed'));
    return new Promise((resolve, reject) => {
      this.queue.push({ id: ++this.seq, req, resolve, reject });
      this.pump();
    });
  }

  private pump() {
    for (const slot of this.slots) {
      if (slot.busy) continue;
      const job = this.queue.shift();
      if (!job) return;
      slot.busy = job;
      slot.worker.postMessage({ id: job.id, req: job.req });
    }
  }

  stats() {
    return { workers: this.slots.length, busy: this.slots.filter((s) => s.busy).length, queued: this.queue.length };
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const j of this.queue.splice(0)) j.reject(new Error('bot pool closed'));
    await Promise.all(this.slots.map((s) => s.worker.terminate()));
  }
}
