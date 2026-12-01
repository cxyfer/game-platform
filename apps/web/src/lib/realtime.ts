import type { ClientMsg, ServerMsg } from '@platform/protocol';
import type { SendResult } from '@platform/ui-kit';

export type ConnState = 'connecting' | 'open' | 'closed';

type Listener = (msg: ServerMsg) => void;

const PING_MS = 15_000;
/** 伺服器主動撤銷 session 時的關閉代碼（design Decision 7） */
export const SESSION_ENDED_CODE = 4001;
/** 連線還沒開啟就關閉連續幾次後，通知外部檢查 session 是否還有效 */
const UNOPENED_CLOSE_LIMIT = 3;
const CMD_TIMEOUT_MS = 10_000;

function uuid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  // 舊瀏覽器的後備：v4 格式
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/**
 * WebSocket 用戶端：斷線自動重連（指數退避），重連後用 hello.resume 補上錯過的事件（P-MATCH 斷線重連），
 * 用 ping/pong 估計伺服器時鐘差，讓計時環和伺服器一致。
 */
export class Realtime {
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private stateListeners = new Set<(s: ConnState) => void>();
  private pendingCmds = new Map<string, { resolve: (r: SendResult) => void; timer: ReturnType<typeof setTimeout> }>();
  private retry = 0;
  private stopped = true;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** 連續「還沒開啟就關閉」的次數 */
  private unopenedCloses = 0;
  state: ConnState = 'closed';
  /** 每次 stop() 加 1：非同步流程用它判斷自己等待期間是否有別的流程改了連線 */
  generation = 0;
  /** 收到非自己造成的 4001（session 被伺服器撤銷）；這時不自動重連，由外部取得新 session 後再 restart() */
  onSessionEnded: (() => void) | null = null;
  /** 連線連續 3 次還沒開啟就關閉（可能是離線期間 session 失效，upgrade 被回 401，瀏覽器只看得到 1006） */
  onUnstable: (() => void) | null = null;
  /** serverTime − clientTime（ms） */
  offset = 0;
  /** 重連時要補的對局 */
  resume: { matchId: string; lastVersion: number } | null = null;

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  stop() {
    this.stopped = true;
    this.generation++;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    // 已停止的連線之後的任何事件（包含 close）一律忽略，不會觸發重連或 4001 處理
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      ws.close(1000);
    }
    this.failPending();
    this.setState('closed');
  }

  /** 登入身分改變後重連，讓伺服器用新的 session */
  restart() {
    this.stop();
    this.retry = 0;
    this.unopenedCloses = 0;
    this.start();
  }

  now = (): number => Date.now() + this.offset;

  on(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onState(fn: (s: ConnState) => void): () => void {
    this.stateListeners.add(fn);
    return () => this.stateListeners.delete(fn);
  }

  send(msg: ClientMsg): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  /** 送出對局指令；ack＝已結算、queued＝窗口內已收到、reject＝被拒 */
  cmd(matchId: string, expectedVersion: number, payload: unknown): Promise<SendResult> {
    const commandId = uuid();
    return new Promise((resolve) => {
      if (!this.send({ type: 'cmd', commandId, matchId, expectedVersion, payload })) {
        resolve({ ok: false, messageKey: 'platform.err.network' });
        return;
      }
      const timer = setTimeout(() => {
        this.pendingCmds.delete(commandId);
        resolve({ ok: false, messageKey: 'platform.err.timeout' });
      }, CMD_TIMEOUT_MS);
      this.pendingCmds.set(commandId, { resolve, timer });
    });
  }

  private setState(s: ConnState) {
    this.state = s;
    for (const f of this.stateListeners) f(s);
  }

  private failPending() {
    for (const [, p] of this.pendingCmds) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, messageKey: 'platform.err.network' });
    }
    this.pendingCmds.clear();
  }

  private connect() {
    if (this.stopped) return;
    this.setState('connecting');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      this.retry = 0;
      this.unopenedCloses = 0;
      this.setState('open');
      this.send(this.resume ? { type: 'hello', resume: this.resume } : { type: 'hello' });
      this.ping();
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.ping(), PING_MS);
    };
    ws.onmessage = (e) => {
      let msg: ServerMsg;
      try {
        msg = JSON.parse(String(e.data)) as ServerMsg;
      } catch {
        return;
      }
      this.handle(msg);
    };
    ws.onclose = (e) => {
      // 不是目前的連線（已被 stop() 或取代）就忽略
      if (this.ws !== ws || this.stopped) return;
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = null;
      this.ws = null;
      this.failPending();
      this.setState('closed');
      if (e.code === SESSION_ENDED_CODE) {
        // session 已被撤銷：重連只會帶著失效的 cookie，改由外部取得新 session 後重連
        this.retry = 0;
        this.unopenedCloses = 0;
        this.onSessionEnded?.();
        return;
      }
      if (!opened && ++this.unopenedCloses >= UNOPENED_CLOSE_LIMIT) {
        this.unopenedCloses = 0;
        this.onUnstable?.();
      }
      const delay = Math.min(10_000, 500 * 2 ** this.retry++) + Math.random() * 300;
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    };
  }

  private ping() {
    this.send({ type: 'ping', t: Date.now() });
  }

  private handle(msg: ServerMsg) {
    switch (msg.type) {
      case 'pong': {
        const now = Date.now();
        const rtt = now - msg.t;
        // 只採用往返時間合理的樣本
        if (rtt < 5_000) this.offset = msg.serverTime - (msg.t + rtt / 2);
        break;
      }
      case 'welcome':
        this.offset = msg.serverTime - Date.now();
        break;
      case 'view':
        // 追蹤最近在看的對局；結束後就不需要補
        if (msg.status === 'playing') this.resume = { matchId: msg.matchId, lastVersion: msg.version };
        else if (this.resume?.matchId === msg.matchId) this.resume = null;
        break;
      case 'ack':
      case 'queued':
      case 'reject': {
        const p = this.pendingCmds.get(msg.commandId);
        if (p) {
          clearTimeout(p.timer);
          this.pendingCmds.delete(msg.commandId);
          p.resolve(msg.type === 'reject' ? { ok: false, messageKey: msg.messageKey } : { ok: true, queued: msg.type === 'queued' });
        }
        break;
      }
    }
    for (const f of this.listeners) f(msg);
  }
}

export const realtime = new Realtime();
