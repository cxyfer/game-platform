import { QUICK_PHRASES } from '@platform/protocol/phrases';
import { Button, Dialog, Field } from '@platform/ui-kit';
import { useEffect, useRef, useState } from 'react';
import { GAME_CLIENTS } from '../games';
import { hasTranslation, useLocale, useT } from '../i18n';
import { ApiError, api } from '../lib/http';
import { realtime } from '../lib/realtime';
import { setState, toast, useStore, type ChatMessage } from '../state/store';

const EMPTY: ChatMessage[] = [];

/** 房間聊天（CHAT-01～03）：靜音存在本機、通用與遊戲專屬快捷短語、檢舉 */
export function ChatPanel({ roomId, matchId, gameId }: { roomId: string; matchId?: string | null; gameId?: string }) {
  const t = useT();
  const locale = useLocale();
  const msgs = useStore((s) => s.chat[roomId] ?? EMPTY);
  const muted = useStore((s) => s.muted);
  const me = useStore((s) => s.me);
  const config = useStore((s) => s.config);
  const [text, setText] = useState('');
  const [report, setReport] = useState<ChatMessage | null>(null);
  const listRef = useRef<HTMLOListElement>(null);

  const cfgGame = gameId ? config?.games.find((g) => g.id === gameId) : undefined;
  const clientQuick = gameId ? GAME_CLIENTS[gameId]?.quickPhrases : undefined;
  const phrases: readonly string[] = cfgGame ? (cfgGame.quickPhrases ?? QUICK_PHRASES) : (clientQuick ?? QUICK_PHRASES);
  const phraseText = (p: string) => {
    if (gameId) {
      const gameKey = `${gameId}.phrase.${p}`;
      if (hasTranslation(locale, gameKey)) return t(gameKey);
    }
    return t(`chat.phrase.${p}`);
  };

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [msgs.length]);

  const send = (body: { text?: string; phrase?: string }) => {
    if (!realtime.send({ type: 'chat', roomId, ...body })) toast(t('platform.err.network'), 'error');
  };
  const toggleMute = (userId: string) =>
    setState((s) => ({ muted: s.muted.includes(userId) ? s.muted.filter((x) => x !== userId) : [...s.muted, userId] }));

  return (
    <div className="chat">
      <ol className="chat__list" ref={listRef} aria-live="polite">
        {!msgs.length && <li className="muted small">{t('chat.empty')}</li>}
        {msgs.map((m) => {
          const isMuted = muted.includes(m.userId);
          return (
            <li key={m.id} className={`chat__msg${m.userId === me?.id ? ' is-me' : ''}`}>
              <span className="chat__name">{m.name}</span>
              <span className="chat__text">{isMuted ? <i className="muted">{t('chat.muted')}</i> : m.phrase ? <b>{phraseText(m.phrase)}</b> : m.text}</span>
              {m.userId !== me?.id && (
                <span className="chat__tools">
                  <button type="button" onClick={() => toggleMute(m.userId)}>
                    {t(isMuted ? 'chat.unmute' : 'chat.mute')}
                  </button>
                  <button type="button" onClick={() => setReport(m)}>
                    {t('chat.report')}
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <div className="chat__phrases" role="group" aria-label={t('chat.phrases')}>
        {phrases.map((p) => (
          <button key={p} type="button" className="chat__phrase" onClick={() => send({ phrase: p })}>
            {phraseText(p)}
          </button>
        ))}
      </div>
      <form
        className="chat__form"
        onSubmit={(e) => {
          e.preventDefault();
          const v = text.trim();
          if (!v) return;
          send({ text: v.slice(0, 200) });
          setText('');
        }}
      >
        <input className="uk-input" value={text} maxLength={200} onChange={(e) => setText(e.target.value)} placeholder={t('chat.placeholder')} aria-label={t('chat.placeholder')} />
        <Button type="submit" variant="primary">
          {t('chat.send')}
        </Button>
      </form>
      <ReportDialog target={report} matchId={matchId ?? undefined} onClose={() => setReport(null)} />
    </div>
  );
}

export function ReportDialog({ target, matchId, onClose }: { target: { userId: string; name: string; id?: string } | null; matchId?: string; onClose: () => void }) {
  const t = useT();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setReason(''), [target]);
  const submit = async () => {
    if (!target || !reason.trim()) return;
    setBusy(true);
    try {
      await api('POST', '/api/reports', { targetUserId: target.userId, matchId, messageId: target.id, reason: reason.trim().slice(0, 500) });
      toast(t('report.sent'), 'ok');
      onClose();
    } catch (e) {
      toast(t(e instanceof ApiError ? e.messageKey : 'platform.err.internal'), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={!!target}
      onClose={onClose}
      title={`${t('report.title')}：${target?.name ?? ''}`}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="danger" busy={busy} disabled={!reason.trim()} onClick={() => void submit()}>
            {t('report.send')}
          </Button>
        </>
      }
    >
      <Field label={t('report.reason')}>
        {(id) => <textarea id={id} className="uk-input" rows={4} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('report.reasonPlaceholder')} />}
      </Field>
    </Dialog>
  );
}
