import type { AchievementNotice, MeResponse, PublicConfig, RatingChange, RoomState, ServerMsg, SuspendProposal } from '@platform/protocol';
import type { Locale, ToastItem } from '@platform/ui-kit';
import { useSyncExternalStore } from 'react';
import { realtime, type ConnState } from '../lib/realtime';

export type ViewMsg = Extract<ServerMsg, { type: 'view' }>;
export type ChatMessage = Extract<ServerMsg, { type: 'chat' }>['message'];

export interface MatchState extends ViewMsg {
  /** 隨這次 view 一起到的事件（只用來播動畫與寫日誌） */
  events: unknown[];
  eventSeq: number;
}

export interface MatchEnd {
  matchId: string;
  status: 'finished' | 'aborted';
  outcome: unknown | null;
  ratings: RatingChange[] | null;
  /** 本人在這場對局解鎖的成就（ACH-10） */
  achievements: AchievementNotice[];
}

/** 暫存提議的最新狀態（MATCH-31）；`reason` 是提議被取消的原因，`seq` 讓同一個原因連續出現時畫面也會反應 */
export interface SuspendState {
  matchId: string;
  proposal: SuspendProposal | null;
  reason?: 'declined' | 'withdrawn' | 'expired' | 'absent';
  seq: number;
}

export interface AppState {
  me: MeResponse['user'] | null;
  config: PublicConfig | null;
  conn: ConnState;
  activeMatch: { matchId: string; roomId: string } | null;
  room: RoomState | null;
  roomClosed: { roomId: string; reason: string } | null;
  queue: { queued: boolean; gameId?: string; rulesetId?: string; ranked?: boolean; since?: number };
  match: MatchState | null;
  end: MatchEnd | null;
  suspend: SuspendState | null;
  chat: Record<string, ChatMessage[]>;
  toasts: ToastItem[];
  locale: Locale;
  reduceMotion: boolean;
  muted: string[];
  /** SDK 6.1：immersive / custom 模式隱藏頂欄、滿版呈現 */
  fullbleed: boolean;
  /** SDK 6.1：安全出口緊急切換回平台預設 'shell' 外殼 */
  forceShell: boolean;
}

const PREFS_KEY = 'platform.prefs';

function loadPrefs(): Pick<AppState, 'locale' | 'reduceMotion' | 'muted'> {
  const fallback: Locale = navigator.language?.toLowerCase().startsWith('zh') ? 'zh-TW' : navigator.language ? 'en' : 'zh-TW';
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<AppState>;
    return {
      locale: raw.locale === 'en' || raw.locale === 'zh-TW' ? raw.locale : fallback,
      reduceMotion: !!raw.reduceMotion,
      muted: Array.isArray(raw.muted) ? raw.muted.filter((x) => typeof x === 'string') : [],
    };
  } catch {
    return { locale: fallback, reduceMotion: false, muted: [] };
  }
}

let state: AppState = {
  me: null,
  config: null,
  conn: 'closed',
  activeMatch: null,
  room: null,
  roomClosed: null,
  queue: { queued: false },
  match: null,
  end: null,
  suspend: null,
  chat: {},
  toasts: [],
  fullbleed: false,
  forceShell: false,
  ...loadPrefs(),
};

const subs = new Set<() => void>();

export function getState(): AppState {
  return state;
}

export function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)): void {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p };
  if ('locale' in p || 'reduceMotion' in p || 'muted' in p) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ locale: state.locale, reduceMotion: state.reduceMotion, muted: state.muted }));
    } catch {
      // 無痕模式等情況存不了，不影響使用
    }
  }
  for (const f of subs) f();
}

export function useStore<T>(sel: (s: AppState) => T): T {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => sel(state),
    () => sel(state),
  );
}

let toastSeq = 0;
export function toast(text: string, tone: ToastItem['tone'] = 'info'): void {
  const id = ++toastSeq;
  setState((s) => ({ toasts: [...s.toasts, { id, text, tone }].slice(-4) }));
  setTimeout(() => dismissToast(id), tone === 'error' ? 6000 : 3500);
}

export function dismissToast(id: number): void {
  setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

// ─── 把伺服器訊息套進 store ───

/** 先到的 events 暫存，跟著下一個 view 一起交給牌桌（伺服器保證先送 events 再送 view） */
let pendingEvents: unknown[] = [];

export type ErrorHandler = (messageKey: string) => void;
let onError: ErrorHandler = () => {};
export function setErrorHandler(fn: ErrorHandler) {
  onError = fn;
}

realtime.onState((conn) => setState({ conn }));

realtime.on((msg) => {
  switch (msg.type) {
    case 'welcome':
      setState((s) => ({ activeMatch: msg.activeMatch, me: s.me ? { ...s.me, ...msg.user } : s.me }));
      break;
    case 'room.state':
      setState((s) => ({ room: msg.room, roomClosed: s.roomClosed?.roomId === msg.room.id ? null : s.roomClosed }));
      break;
    case 'room.closed':
      setState((s) => ({ roomClosed: { roomId: msg.roomId, reason: msg.reason }, ...(s.room?.id === msg.roomId ? { room: { ...s.room, state: 'closed' as const } } : {}) }));
      break;
    case 'queue.state':
      setState({ queue: msg });
      break;
    case 'events':
      pendingEvents.push(...msg.events);
      break;
    case 'view': {
      const events = pendingEvents;
      pendingEvents = [];
      setState((s) => {
        const same = s.match?.matchId === msg.matchId;
        return {
          match: { ...msg, events, eventSeq: (same ? s.match!.eventSeq : 0) + (events.length ? 1 : 0) },
          end: same || !s.end || s.end.matchId === msg.matchId ? s.end : null,
          activeMatch: msg.status === 'playing' && msg.viewer.kind === 'seat' ? { matchId: msg.matchId, roomId: msg.roomId } : s.activeMatch?.matchId === msg.matchId ? null : s.activeMatch,
        };
      });
      break;
    }
    case 'presence':
      setState((s) => (s.match?.matchId === msg.matchId ? { match: { ...s.match, presence: msg.seats, events: [] } } : {}));
      break;
    case 'match.end':
      setState((s) => ({ end: msg, activeMatch: s.activeMatch?.matchId === msg.matchId ? null : s.activeMatch }));
      break;
    case 'match.suspend.state':
      setState((s) => ({ suspend: { matchId: msg.matchId, proposal: msg.proposal, reason: msg.reason, seq: (s.suspend?.seq ?? 0) + 1 } }));
      break;
    case 'match.suspended':
      setState((s) => ({ suspend: null, activeMatch: s.activeMatch?.matchId === msg.matchId ? null : s.activeMatch }));
      break;
    case 'chat':
      setState((s) => ({ chat: { ...s.chat, [msg.roomId]: [...(s.chat[msg.roomId] ?? []), msg.message].slice(-200) } }));
      break;
    case 'reject':
      if (msg.resync) {
        const m = getState().match;
        if (m) realtime.send({ type: 'match.watch', matchId: m.matchId });
      }
      break;
    case 'error':
      onError(msg.messageKey);
      break;
  }
});
