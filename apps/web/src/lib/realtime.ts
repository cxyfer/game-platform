import type { ClientMsg, ServerMsg } from '@platform/protocol';
import type { SendResult } from '@platform/ui-kit';

export type ConnState = 'connecting' | 'open' | 'closed';

type Listener = (msg: ServerMsg) => void;

const PING_MS = 15_000;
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
  state: ConnState = 'closed';
  /** serverTime − clientTime（ms） */
  offset = 0;
  /** 重連時要補的對局 */
  resume: { matchId: string; lastVersion: number } | null = null;

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close(1000);
    this.ws = null;
    this.setState('closed');
  }

  /** 登入身分改變後重連，讓伺服器用新的 session */
  restart() {
    this.stop();
    this.retry = 0;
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

  private connect() {
    if (this.stopped) return;
    this.setState('connecting');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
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
    ws.onclose = () => {
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = null;
      if (this.ws === ws) this.ws = null;
      for (const [, p] of this.pendingCmds) {
        clearTimeout(p.timer);
        p.resolve({ ok: false, messageKey: 'platform.err.network' });
      }
      this.pendingCmds.clear();
      if (this.stopped) return;
      this.setState('closed');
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
