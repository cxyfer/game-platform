import type { Outcome } from '@platform/game-sdk';
import type { RoomState } from '@platform/protocol';
import {
  Button,
  Dialog,
  Drawer,
  PlatformHostContext,
  PlatformMenuButton,
  PlatformStatusBanner,
  Spinner,
  Toggle,
  type MatchController,
  type MatchEndInfo,
} from '@platform/ui-kit';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChatPanel, ReportDialog } from '../components/ChatPanel';
import { GameErrorBoundary } from '../components/GameErrorBoundary';
import { PlatformSafetyPill, restoreFullGameUi, SafeShellBanner } from '../components/PlatformSafetyPill';
import { ResultsDialog } from '../components/ResultsDialog';
import { useMatchController, type WebMatchController } from '../controllers';
import { setState, useStore, type MatchEnd, type MatchState } from '../state/store';

/** 對局外殼（GAME_MODULE §6 + SDK 6.1 3-tier UI presets） */
export function MatchView({
  room,
  match,
  end,
  onDismissEnd,
  stylesManagedByParent = false,
}: {
  room: RoomState;
  match: MatchState;
  end: MatchEnd | null;
  onDismissEnd: () => void;
  stylesManagedByParent?: boolean;
}) {
  const ctrl = useMatchController({ room, match, end, onDismissEnd, mountStyles: !stylesManagedByParent });
  const forceShell = useStore((s) => s.forceShell);
  const config = useStore((s) => s.config);
  const [chatOpen, setChatOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [reportTarget, setReportTarget] = useState<{ userId: string; name: string } | null>(null);
  const [crashed, setCrashed] = useState(false);

  useEffect(() => {
    setCrashed(false);
  }, [match.matchId]);

  const { t, locale, client, stylesReady, seated, suspend, chat, actions } = ctrl;
  const ui = client?.ui;
  const declaredPreset = ui?.preset ?? 'shell';
  const preset = forceShell || crashed ? 'shell' : declaredPreset;
  const isFullbleed = preset === 'immersive' || preset === 'custom';
  const canRestoreGameUi = (declaredPreset === 'custom' || declaredPreset === 'immersive') && (forceShell || crashed);
  const handleRestoreGameUi = () => restoreFullGameUi(() => setCrashed(false));

  useEffect(() => {
    setState({ fullbleed: isFullbleed });
    return () => {
      setState({ fullbleed: false });
    };
  }, [isFullbleed]);

  const endInfo: MatchEndInfo | null = useMemo(
    () =>
      end
        ? {
            matchId: end.matchId,
            status: end.status,
            outcome: (end.outcome as Outcome | null) ?? null,
            ratings: end.ratings,
            achievements: end.achievements,
            view: match.view,
          }
        : null,
    [end, match.view],
  );

  const matchController: MatchController = useMemo(
    () => ({
      view: ctrl.view,
      viewer: ctrl.viewer,
      legal: ctrl.legal,
      pending: ctrl.pending,
      deadlines: ctrl.deadlines,
      banks: ctrl.banks,
      timeBankMs: ctrl.timeBankMs,
      events: ctrl.events,
      eventSeq: ctrl.eventSeq,
      queued: ctrl.queued,
      seats: ctrl.seats,
      locale: ctrl.locale,
      t: ctrl.t,
      serverNow: ctrl.serverNow,
      send: ctrl.send,
      mode: 'live',
      matchId: ctrl.matchId,
      roomId: ctrl.roomId,
      gameId: ctrl.gameId,
      rulesetId: ctrl.rulesetId,
      rulesVersion: ctrl.rulesVersion,
      status: ctrl.status,
      ranked: ctrl.ranked,
      isHost: ctrl.isHost,
      seated: ctrl.seated,
      meId: ctrl.meId,
      connectionState: ctrl.connectionState,
      autopass: ctrl.autopass,
      supportsAutopass: ctrl.supportsAutopass,
      setAutopass: ctrl.setAutopass,
      suspend: ctrl.suspend,
      chat: ctrl.chat,
      replay: null,
      end: endInfo,
      actions: {
        leave: actions.leave,
        requestLeave: () => setLeaving(true),
        openRules: () => setRulesOpen(true),
        openChat: () => {
          setChatOpen(true);
          chat.markRead();
        },
        reportPlayer: (target) => setReportTarget(target),
        rematch: actions.rematch,
        openReplay: actions.openReplay,
        returnToLobby: actions.returnToLobby,
        dismissResults: actions.dismissResults,
      },
    }),
    [ctrl, endInfo, actions, chat],
  );

  const hostValue = useMemo(
    () => ({
      match: matchController,
      chat: ctrl.chat,
      locale,
      t,
    }),
    [matchController, ctrl.chat, locale, t],
  );

  const reportTargets = useMemo(
    () =>
      match.seats
        .filter((s) => s.userId && s.userId !== ctrl.meId)
        .map((s) => ({ userId: s.userId!, name: s.name })),
    [match.seats, ctrl.meId],
  );

  if (!client) return <p>{match.gameId}</p>;
  if (!stylesReady) return <Spinner label={t('common.loading')} />;

  const statKeys = config?.games.find((g) => g.id === match.gameId)?.statKeys ?? [];

  const renderResults = () => {
    if (!end || !endInfo) return null;
    const defaultDialog = <ResultsDialog end={end} match={match} isHost={ctrl.isHost} onClose={actions.dismissResults} onRematch={actions.rematch} />;
    if (preset === 'custom' && ui?.ResultsPage) {
      const CustomResultsPage = ui.ResultsPage;
      return (
        <div className="results-custom-overlay">
          <GameErrorBoundary resetKey={end.matchId} fallback={defaultDialog}>
            <CustomResultsPage
              end={endInfo}
              outcome={endInfo.outcome}
              seats={match.seats}
              view={match.view}
              isHost={ctrl.isHost}
              meId={ctrl.meId}
              statKeys={statKeys}
              locale={locale}
              t={t}
              onRematch={ctrl.isHost ? actions.rematch : undefined}
              onReplay={actions.openReplay}
              onReturnToLobby={actions.returnToLobby}
              onLeaveRoom={actions.leave}
            />
          </GameErrorBoundary>
        </div>
      );
    }
    return defaultDialog;
  };

  const sharedOverlays = (
    <>
      <Drawer open={chatOpen} onClose={() => setChatOpen(false)} title={t('chat.title')}>
        <ChatPanel roomId={room.id} matchId={match.matchId} gameId={match.gameId} />
      </Drawer>
      <Dialog open={rulesOpen} onClose={() => setRulesOpen(false)} title={t('match.rules')} wide>
        <client.RulesHelp locale={locale} t={t} />
      </Dialog>
      <Dialog
        open={leaving}
        onClose={() => setLeaving(false)}
        title={t('match.leave')}
        footer={
          <>
            <Button onClick={() => setLeaving(false)}>{t('common.cancel')}</Button>
            <Button variant="danger" onClick={actions.leave}>
              {t('room.leave')}
            </Button>
          </>
        }
      >
        <p>{t('room.leaveConfirm')}</p>
      </Dialog>
      <ReportDialog target={reportTarget} matchId={match.matchId} onClose={() => setReportTarget(null)} />
      {renderResults()}
    </>
  );

  // Level 2 ('custom') with MatchPage override
  if (preset === 'custom' && ui?.MatchPage) {
    const CustomMatchPage = ui.MatchPage;
    return (
      <PlatformHostContext.Provider value={hostValue}>
        <div className="match-custom">
          <GameErrorBoundary
            resetKey={match.matchId}
            onError={() => {
              setCrashed(true);
              setState({ fullbleed: false });
            }}
            fallback={
              <ShellMatchView
                ctrl={ctrl}
                chatOpen={chatOpen}
                onOpenChat={() => {
                  setChatOpen(true);
                  chat.markRead();
                }}
                onOpenRules={() => setRulesOpen(true)}
                onRequestLeave={() => (seated ? setLeaving(true) : actions.leave())}
                restoreBanner={<SafeShellBanner crashed onRestore={handleRestoreGameUi} />}
              />
            }
          >
            <CustomMatchPage controller={matchController} />
          </GameErrorBoundary>
          {sharedOverlays}
          <PlatformSafetyPill onLeave={() => (seated ? setLeaving(true) : actions.leave())} matchId={match.matchId} reportTargets={reportTargets} />
        </div>
      </PlatformHostContext.Provider>
    );
  }

  // Level 1 ('immersive') or Level 2 ('custom') with omitted MatchPage
  if (preset === 'immersive' || preset === 'custom') {
    const Table = client.Table;
    return (
      <PlatformHostContext.Provider value={hostValue}>
        <div className="match-immersive">
          <PlatformStatusBanner controller={matchController} />
          <div className="match-immersive__table">
            <GameErrorBoundary
              resetKey={match.matchId}
              fallback={<div className="notice notice--danger">{t('platform.err.internal')}</div>}
            >
              <Table
                view={ctrl.view}
                viewer={ctrl.viewer}
                legal={ctrl.legal}
                pending={ctrl.pending}
                deadlines={ctrl.deadlines}
                banks={ctrl.banks}
                timeBankMs={ctrl.timeBankMs}
                events={ctrl.events}
                eventSeq={ctrl.eventSeq}
                queued={ctrl.queued}
                seats={ctrl.seats}
                locale={locale}
                t={t}
                serverNow={ctrl.serverNow}
                send={ctrl.send}
                mode="live"
              />
            </GameErrorBoundary>
          </div>
          <PlatformMenuButton controller={matchController} />
          {sharedOverlays}
          {preset === 'custom' && (
            <PlatformSafetyPill onLeave={() => (seated ? setLeaving(true) : actions.leave())} matchId={match.matchId} reportTargets={reportTargets} />
          )}
        </div>
      </PlatformHostContext.Provider>
    );
  }

  // Level 0 ('shell')
  return (
    <div className="match">
      <ShellMatchView
        ctrl={ctrl}
        chatOpen={chatOpen}
        onOpenChat={() => {
          setChatOpen(true);
          chat.markRead();
        }}
        onOpenRules={() => setRulesOpen(true)}
        onRequestLeave={() => (seated ? setLeaving(true) : actions.leave())}
        restoreBanner={canRestoreGameUi ? <SafeShellBanner crashed={crashed} onRestore={handleRestoreGameUi} /> : null}
      />
      {sharedOverlays}
    </div>
  );
}

function ShellMatchView({
  ctrl,
  chatOpen,
  onOpenChat,
  onOpenRules,
  onRequestLeave,
  restoreBanner,
}: {
  ctrl: WebMatchController;
  chatOpen: boolean;
  onOpenChat: () => void;
  onOpenRules: () => void;
  onRequestLeave: () => void;
  restoreBanner?: ReactNode;
}) {
  const { t, locale, client, summary, seated, suspend, chat } = ctrl;
  if (!client) return null;
  const Table = client.Table;
  const proposal = suspend.proposal;

  return (
    <>
      <div className="match__bar">
        <div className="match__summary">
          {summary && (
            <>
              <b>{summary.title}</b>
              <span className="muted">{summary.detail}</span>
            </>
          )}
          {ctrl.viewer.kind === 'spectator' && <span className="uk-badge">{t('match.spectating')}</span>}
          {ctrl.ranked && <span className="uk-badge uk-badge--brass">{t('common.ranked')}</span>}
          {ctrl.connectionState !== 'open' && <span className="uk-badge uk-badge--danger">{t(`conn.${ctrl.connectionState}`)}</span>}
        </div>
        <div className="match__tools">
          {seated && ctrl.supportsAutopass && (
            <span title={t('match.autopassHint')}>
              <Toggle checked={ctrl.autopass} onChange={ctrl.setAutopass} label={t('match.autopass')} />
            </span>
          )}
          <Button size="sm" onClick={onOpenChat}>
            {t('match.chat')}
            {chat.unreadCount > 0 && !chatOpen && <span className="dot" aria-hidden />}
          </Button>
          <Button size="sm" onClick={onOpenRules}>
            {t('match.rules')}
          </Button>
          {suspend.canSuspend && !proposal && (
            <span title={t('match.suspend.hint')}>
              <Button size="sm" onClick={suspend.propose}>
                {t('match.suspend')}
              </Button>
            </span>
          )}
          <Button size="sm" variant="ghost" onClick={onRequestLeave}>
            {t('match.leave')}
          </Button>
        </div>
      </div>
      {restoreBanner}
      {suspend.canSuspend && proposal && (
        <div className="notice" role="status" data-testid="suspend-proposal">
          <span>{t('match.suspend.proposal', { name: suspend.nameOf(proposal.proposedBy), agreed: proposal.agreed.length, total: proposal.required.length })}</span>
          {proposal.proposedBy === ctrl.meId ? (
            <>
              <span className="muted">{t('match.suspend.waiting')}</span>
              <Button size="sm" onClick={suspend.cancel}>
                {t('match.suspend.cancel')}
              </Button>
            </>
          ) : proposal.required.includes(ctrl.meId) && !proposal.agreed.includes(ctrl.meId) ? (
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
      {ctrl.status === 'paused' && <div className="notice notice--danger">{t('match.paused')}</div>}
      {ctrl.status === 'aborted' && <div className="notice notice--danger">{t('match.aborted')}</div>}

      <div className="match__table">
        <Table
          view={ctrl.view}
          viewer={ctrl.viewer}
          legal={ctrl.legal}
          pending={ctrl.pending}
          deadlines={ctrl.deadlines}
          banks={ctrl.banks}
          timeBankMs={ctrl.timeBankMs}
          events={ctrl.events}
          eventSeq={ctrl.eventSeq}
          queued={ctrl.queued}
          seats={ctrl.seats}
          locale={locale}
          t={t}
          serverNow={ctrl.serverNow}
          send={ctrl.send}
          mode="live"
        />
      </div>
    </>
  );
}
