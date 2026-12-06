import { QUICK_PHRASES } from '@platform/protocol/phrases';
import { useCallback, useMemo, useState } from 'react';
import { GAME_CLIENTS } from '../games';
import { hasTranslation, useLocale, useT } from '../i18n';
import { ApiError, api } from '../lib/http';
import { realtime } from '../lib/realtime';
import { setState, toast, useStore, type ChatMessage } from '../state/store';

const EMPTY_CHAT: ChatMessage[] = [];

export interface WebChatController {
  messages: readonly ChatMessage[];
  unreadCount: number;
  markRead(): void;
  quickPhrases: readonly string[];
  phraseText(phrase: string): string;
  sendText(text: string): void;
  sendPhrase(phrase: string): void;
  muted: readonly string[];
  toggleMute(userId: string): void;
  report(target: { userId: string; name: string; messageId?: string }, reason: string): Promise<boolean>;
}

export function useChatController(roomId: string, gameId?: string, matchId?: string | null): WebChatController {
  const t = useT();
  const locale = useLocale();
  const messages = useStore((s) => s.chat[roomId] ?? EMPTY_CHAT);
  const muted = useStore((s) => s.muted);
  const config = useStore((s) => s.config);
  const [seenCount, setSeenCount] = useState(0);

  const quickPhrases = useMemo<readonly string[]>(() => {
    const cfgGame = gameId ? config?.games.find((g) => g.id === gameId) : undefined;
    const clientQuick = gameId ? GAME_CLIENTS[gameId]?.quickPhrases : undefined;
    return cfgGame ? (cfgGame.quickPhrases ?? QUICK_PHRASES) : (clientQuick ?? QUICK_PHRASES);
  }, [config, gameId]);

  const phraseText = useCallback(
    (phrase: string) => {
      if (gameId) {
        const gameKey = `${gameId}.phrase.${phrase}`;
        if (hasTranslation(locale, gameKey)) return t(gameKey);
      }
      return t(`chat.phrase.${phrase}`);
    },
    [gameId, locale, t],
  );

  const sendText = useCallback(
    (raw: string) => {
      const text = raw.trim().slice(0, 200);
      if (!text) return;
      if (!realtime.send({ type: 'chat', roomId, text })) toast(t('platform.err.network'), 'error');
    },
    [roomId, t],
  );

  const sendPhrase = useCallback(
    (phrase: string) => {
      if (!realtime.send({ type: 'chat', roomId, phrase })) toast(t('platform.err.network'), 'error');
    },
    [roomId, t],
  );

  const toggleMute = useCallback((userId: string) => {
    setState((s) => ({ muted: s.muted.includes(userId) ? s.muted.filter((x) => x !== userId) : [...s.muted, userId] }));
  }, []);

  const markRead = useCallback(() => {
    setSeenCount(messages.length);
  }, [messages.length]);

  const report = useCallback(
    async (target: { userId: string; name: string; messageId?: string }, reason: string): Promise<boolean> => {
      const clean = reason.trim().slice(0, 500);
      if (!clean) return false;
      try {
        await api('POST', '/api/reports', { targetUserId: target.userId, matchId: matchId ?? undefined, messageId: target.messageId, reason: clean });
        toast(t('report.sent'), 'ok');
        return true;
      } catch (e) {
        toast(t(e instanceof ApiError ? e.messageKey : 'platform.err.internal'), 'error');
        return false;
      }
    },
    [matchId, t],
  );

  return {
    messages,
    unreadCount: Math.max(0, messages.length - seenCount),
    markRead,
    quickPhrases,
    phraseText,
    sendText,
    sendPhrase,
    muted,
    toggleMute,
    report,
  };
}
