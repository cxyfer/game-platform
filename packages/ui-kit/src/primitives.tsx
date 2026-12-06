import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Button, Dialog, Drawer, Field, Segmented, Select, Toggle } from './components';
import type { ChatController, ChatMessageView, Locale, MatchController, ReplayController, RoomController, TableProps } from './game-client';

export interface PlatformHostValue {
  match?: MatchController<any, any, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  room?: RoomController;
  replay?: ReplayController | null;
  chat?: ChatController | null;
  locale: Locale;
  t: TableProps['t'];
  onBack?: () => void;
}

export const PlatformHostContext = createContext<PlatformHostValue | null>(null);

export function usePlatformHost(): PlatformHostValue | null {
  return useContext(PlatformHostContext);
}

/**
 * 浮動可收合平台選單鈕（SDK 6.1）：供 `'immersive'` 與 `'custom'` 模式使用。
 * 內含連線燈號、未讀聊天紅點、聊天/規則/自動略過/暫存/離開等操作。
 */
export function PlatformMenuButton({
  controller,
  position = 'top-right',
  className,
}: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  controller?: MatchController<any, any, any>;
  position?: 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';
  className?: string;
}) {
  const host = usePlatformHost();
  const ctrl = controller ?? host?.match;
  const [open, setOpen] = useState(false);

  if (!ctrl) return null;
  const { t, chat, suspend, seated, actions } = ctrl;
  const unread = chat?.unreadCount ?? 0;

  return (
    <div className={`platform-menu platform-menu--${position}${className ? ` ${className}` : ''}`} data-testid="platform-menu">
      <Button
        size="sm"
        variant="secondary"
        className="platform-menu__trigger"
        aria-expanded={open}
        aria-label={t('nav.menu')}
        onClick={() => setOpen((x) => !x)}
      >
        <span className={`conn conn--${ctrl.connectionState}`} aria-hidden />
        <span>☰</span>
        {unread > 0 && <span className="dot" aria-hidden />}
      </Button>
      {open && (
        <div className="platform-menu__popover" role="menu">
          {chat && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setOpen(false);
                chat.markRead();
                actions.openChat();
              }}
            >
              {t('match.chat')}
              {unread > 0 && <span className="dot" aria-hidden />}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setOpen(false);
              actions.openRules();
            }}
          >
            {t('match.rules')}
          </Button>
          {seated && ctrl.supportsAutopass && (
            <div className="platform-menu__toggle">
              <Toggle checked={ctrl.autopass} onChange={ctrl.setAutopass} label={t('match.autopass')} />
            </div>
          )}
          {suspend.canSuspend && !suspend.proposal && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setOpen(false);
                suspend.propose();
              }}
            >
              {t('match.suspend')}
            </Button>
          )}
          <Button
            size="sm"
            variant="danger"
            onClick={() => {
              setOpen(false);
              if (seated) actions.requestLeave();
              else actions.leave();
            }}
          >
            {t('match.leave')}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * 平台共用聊天抽屜（SDK 6.1）：消費 `ChatController`（含快捷短語、靜音、檢舉）。
 */
export function PlatformChatDrawer({
  open,
  onClose,
  controller,
  meId,
  side = 'right',
}: {
  open: boolean;
  onClose: () => void;
  controller?: ChatController | null;
  meId?: string | null;
  side?: 'right' | 'bottom';
}) {
  const host = usePlatformHost();
  const chat = controller ?? host?.chat ?? host?.match?.chat ?? host?.room?.chat ?? null;
  const t = host?.t ?? ((k: string) => k);
  const currentUserId = meId ?? host?.match?.meId ?? host?.room?.me.id ?? null;
  const [text, setText] = useState('');
  const [reportTarget, setReportTarget] = useState<ChatMessageView | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    if (open && chat) chat.markRead();
  }, [open, chat?.messages.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat?.messages.length]);

  useEffect(() => {
    setReason('');
  }, [reportTarget]);

  if (!chat) return null;

  const phraseText = (p: string) => (chat.phraseText ? chat.phraseText(p) : t(`chat.phrase.${p}`));

  const submitReport = async () => {
    if (!reportTarget || !reason.trim()) return;
    setBusy(true);
    try {
      const ok = await chat.report({ userId: reportTarget.userId, name: reportTarget.name, messageId: reportTarget.id }, reason);
      if (ok) setReportTarget(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer open={open} onClose={onClose} title={t('chat.title')} side={side}>
      <div className="chat">
        <ol className="chat__list" ref={listRef} aria-live="polite">
          {!chat.messages.length && <li className="muted small">{t('chat.empty')}</li>}
          {chat.messages.map((m) => {
            const isMuted = chat.muted.includes(m.userId);
            return (
              <li key={m.id} className={`chat__msg${m.userId === currentUserId ? ' is-me' : ''}`}>
                <span className="chat__name">{m.name}</span>
                <span className="chat__text">{isMuted ? <i className="muted">{t('chat.muted')}</i> : m.phrase ? <b>{phraseText(m.phrase)}</b> : m.text}</span>
                {m.userId !== currentUserId && (
                  <span className="chat__tools">
                    <button type="button" onClick={() => chat.toggleMute(m.userId)}>
                      {t(isMuted ? 'chat.unmute' : 'chat.mute')}
                    </button>
                    <button type="button" onClick={() => setReportTarget(m)}>
                      {t('chat.report')}
                    </button>
                  </span>
                )}
              </li>
            );
          })}
        </ol>
        <div className="chat__phrases" role="group" aria-label={t('chat.phrases')}>
          {chat.quickPhrases.map((p) => (
            <button key={p} type="button" className="chat__phrase" onClick={() => chat.sendPhrase(p)}>
              {phraseText(p)}
            </button>
          ))}
        </div>
        <form
          className="chat__form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            chat.sendText(text);
            setText('');
          }}
        >
          <input className="uk-input" value={text} maxLength={200} onChange={(e) => setText(e.target.value)} placeholder={t('chat.placeholder')} aria-label={t('chat.placeholder')} />
          <Button type="submit" variant="primary">
            {t('chat.send')}
          </Button>
        </form>
        <Dialog
          open={!!reportTarget}
          onClose={() => setReportTarget(null)}
          title={`${t('report.title')}：${reportTarget?.name ?? ''}`}
          footer={
            <>
              <Button onClick={() => setReportTarget(null)}>{t('common.cancel')}</Button>
              <Button variant="danger" busy={busy} disabled={!reason.trim()} onClick={() => void submitReport()}>
                {t('report.send')}
              </Button>
            </>
          }
        >
          <Field label={t('report.reason')}>
            {(id) => <textarea id={id} className="uk-input" rows={4} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('report.reasonPlaceholder')} />}
          </Field>
        </Dialog>
      </div>
    </Drawer>
  );
}

/**
 * 浮動/停靠重播控制列（SDK 6.1）：視角切換、步進、播放/暫停、1x/2x/4x、進度條、暫存紀錄、返回。
 */
export function PlatformReplayBar({
  controller,
  onBack,
  className,
}: {
  controller?: ReplayController | null;
  onBack?: () => void;
  className?: string;
}) {
  const host = usePlatformHost();
  const replay = controller ?? host?.replay ?? host?.match?.replay ?? null;
  const t = host?.t ?? ((k: string) => k);
  const back = onBack ?? host?.onBack;

  if (!replay) return null;

  return (
    <div className={`platform-replay-bar${className ? ` ${className}` : ''}`} data-testid="platform-replay-bar">
      <div className="platform-replay-bar__row">
        <span className="platform-replay-bar__step muted">{t('replay.step', { i: replay.step, n: replay.maxStep })}</span>
        <div className="row">
          <Button size="sm" onClick={replay.first} disabled={replay.step === 0}>
            « {t('replay.first')}
          </Button>
          <Button size="sm" onClick={replay.prev} disabled={replay.step === 0}>
            ◀ {t('replay.prev')}
          </Button>
          <Button size="sm" variant="primary" onClick={replay.togglePlay}>
            {replay.playing ? `❚❚ ${t('replay.pause')}` : `▶ ${t('replay.play')}`}
          </Button>
          <Button size="sm" onClick={replay.next} disabled={replay.step >= replay.maxStep}>
            {t('replay.next')} ▶
          </Button>
          <Button size="sm" onClick={replay.last} disabled={replay.step >= replay.maxStep}>
            {t('replay.last')} »
          </Button>
          <Segmented
            label={t('replay.speed')}
            value={String(replay.speed)}
            onChange={(v) => replay.setSpeed(Number(v))}
            options={['1', '2', '4'].map((v) => ({ value: v, label: `${v}×` }))}
          />
        </div>
        <div className="row">
          <Select aria-label={t('replay.viewer')} value={replay.viewerKey} onChange={(e) => replay.setViewerKey(e.target.value)} className="select-sm">
            {replay.viewerOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
          {back && (
            <Button size="sm" variant="ghost" onClick={back}>
              {t('common.back')}
            </Button>
          )}
        </div>
      </div>
      <input
        type="range"
        className="replay__scrub"
        min={0}
        max={replay.maxStep}
        value={replay.step}
        onChange={(e) => replay.seek(Number(e.target.value))}
        aria-label={t('replay.step', { i: replay.step, n: replay.maxStep })}
      />
    </div>
  );
}

/**
 * 平台狀態橫幅（SDK 6.1）：斷線重連、暫停中、作廢、旁觀中、暫存投票條。
 */
export function PlatformStatusBanner({
  controller,
  className,
}: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  controller?: MatchController<any, any, any>;
  className?: string;
}) {
  const host = usePlatformHost();
  const ctrl = controller ?? host?.match;
  if (!ctrl) return null;

  const { t, suspend, status, connectionState, viewer, meId, mode } = ctrl;
  const proposal = suspend.proposal;
  const showSpectating = mode === 'live' && viewer.kind === 'spectator';
  const showDisconnected = mode === 'live' && connectionState !== 'open';
  const showPaused = status === 'paused';
  const showAborted = status === 'aborted';
  const showSuspend = suspend.canSuspend && !!proposal;

  if (!showSpectating && !showDisconnected && !showPaused && !showAborted && !showSuspend) return null;

  return (
    <div className={`platform-status-banner${className ? ` ${className}` : ''}`} data-testid="platform-status-banner">
      {showDisconnected && <div className="notice notice--danger">{t(`conn.${connectionState}`)}</div>}
      {showSpectating && <div className="notice">{t('match.spectating')}</div>}
      {showPaused && <div className="notice notice--danger">{t('match.paused')}</div>}
      {showAborted && <div className="notice notice--danger">{t('match.aborted')}</div>}
      {showSuspend && proposal && (
        <div className="notice" role="status" data-testid="suspend-proposal">
          <span>{t('match.suspend.proposal', { name: suspend.nameOf(proposal.proposedBy), agreed: proposal.agreed.length, total: proposal.required.length })}</span>
          {proposal.proposedBy === meId ? (
            <>
              <span className="muted">{t('match.suspend.waiting')}</span>
              <Button size="sm" onClick={suspend.cancel}>
                {t('match.suspend.cancel')}
              </Button>
            </>
          ) : meId && proposal.required.includes(meId) && !proposal.agreed.includes(meId) ? (
            <>
              <Button size="sm" variant="primary" onClick={suspend.agree}>
                {t('match.suspend.agree')}
              </Button>
              <Button size="sm" onClick={suspend.decline}>
                {t('match.suspend.decline')}
              </Button>
            </>
          ) : (
            <span className="muted">{t('match.suspend.waiting')}</span>
          )}
        </div>
      )}
    </div>
  );
}
