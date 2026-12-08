import {
  Button,
  Dialog,
  Panel,
  PlatformHostContext,
  PlatformReplayBar,
  Segmented,
  Select,
  Spinner,
  type MatchController,
} from '@platform/ui-kit';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { GameErrorBoundary } from '../components/GameErrorBoundary';
import { PlatformSafetyPill, restoreFullGameUi, SafeShellBanner } from '../components/PlatformSafetyPill';
import { useReplayController, type WebReplayController } from '../controllers';
import { Link, navigate } from '../lib/router';
import { setState, useStore } from '../state/store';

/**
 * 賽後重播（P-REC-01～03 + SDK 6.1 3-tier UI presets）：
 * 用 seed＋指令日誌在瀏覽器重算每一步，任選座位視角或全知。
 */
export function Replay({ matchId }: { matchId: string }) {
  const ctrl = useReplayController(matchId);
  return <ReplayView matchId={matchId} ctrl={ctrl} />;
}

export function ReplayView({ matchId, ctrl }: { matchId: string; ctrl: WebReplayController }) {
  const forceShell = useStore((s) => s.forceShell);
  const [crashed, setCrashed] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const { status, data, client, locale, t, replay, tableProps } = ctrl;

  const ui = client?.ui;
  const declaredPreset = ui?.preset ?? 'shell';
  const preset = forceShell || crashed ? 'shell' : declaredPreset;
  const isFullbleed = status === 'ready' && (preset === 'immersive' || preset === 'custom');
  const canRestoreGameUi = (declaredPreset === 'custom' || declaredPreset === 'immersive') && (forceShell || crashed);
  const handleRestoreGameUi = () => restoreFullGameUi(() => setCrashed(false));

  useEffect(() => {
    setCrashed(false);
    return () => {
      setState({ fullbleed: false, forceShell: false });
    };
  }, [matchId]);

  useEffect(() => {
    setState({ fullbleed: isFullbleed });
    return () => {
      setState({ fullbleed: false });
    };
  }, [isFullbleed]);

  const goHome = () => navigate('/');

  const replayMatchController: MatchController | null = useMemo(() => {
    if (!data || !tableProps) return null;
    const noop = () => {};
    return {
      ...tableProps,
      matchId: data.matchId,
      roomId: '',
      gameId: data.gameId,
      rulesetId: data.rulesetId,
      rulesVersion: data.rulesVersion,
      status: data.status === 'aborted' ? 'aborted' : 'finished',
      ranked: false,
      isHost: false,
      seated: false,
      meId: null,
      connectionState: 'open',
      autopass: false,
      supportsAutopass: false,
      setAutopass: noop,
      suspend: {
        canSuspend: false,
        proposal: null,
        nameOf: () => '?',
        propose: noop,
        agree: noop,
        decline: noop,
        cancel: noop,
      },
      chat: null,
      replay,
      end: null,
      actions: {
        leave: goHome,
        requestLeave: goHome,
        openRules: () => setRulesOpen(true),
        openChat: noop,
        reportPlayer: noop,
        rematch: noop,
        openReplay: noop,
        returnToLobby: goHome,
        dismissResults: noop,
      },
    };
  }, [data, tableProps, replay]);

  const hostValue = useMemo(
    () => ({
      match: replayMatchController ?? undefined,
      replay,
      chat: null,
      locale,
      t,
      onBack: goHome,
    }),
    [replayMatchController, replay, locale, t],
  );

  if (status === 'loading') return <Spinner label={t('common.loading')} />;
  if (status === 'missing') return <p className="page">{t('replay.unavailable')}</p>;
  if (status === 'version-mismatch' && data) return <p className="page">{t('replay.version', { v: data.rulesVersion })}</p>;
  if (!client || !data || !tableProps || !replayMatchController) return <Spinner label={t('common.loading')} />;

  // Level 2 ('custom') with MatchPage override
  if (preset === 'custom' && ui?.MatchPage) {
    const CustomMatchPage = ui.MatchPage;
    return (
      <PlatformHostContext.Provider value={hostValue}>
        <div className="match-custom">
          <GameErrorBoundary
            resetKey={matchId}
            onError={() => {
              setCrashed(true);
              setState({ fullbleed: false });
            }}
            fallback={<ShellReplay ctrl={ctrl} restoreBanner={<SafeShellBanner crashed onRestore={handleRestoreGameUi} />} />}
          >
            <CustomMatchPage controller={replayMatchController} />
          </GameErrorBoundary>
          {!ui.handlesReplayControls && <PlatformReplayBar controller={replay} onBack={goHome} />}
          <Dialog open={rulesOpen} onClose={() => setRulesOpen(false)} title={t('match.rules')} wide>
            <client.RulesHelp locale={locale} t={t} />
          </Dialog>
          <PlatformSafetyPill onLeave={goHome} />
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
          <div className="match-immersive__table">
            <GameErrorBoundary
              resetKey={`${matchId}:${replay.viewerKey}`}
              fallback={<div className="notice notice--danger">{t('platform.err.internal')}</div>}
            >
              <Table key={replay.viewerKey} {...tableProps} />
            </GameErrorBoundary>
          </div>
          <PlatformReplayBar controller={replay} onBack={goHome} />
          {preset === 'custom' && <PlatformSafetyPill onLeave={goHome} />}
        </div>
      </PlatformHostContext.Provider>
    );
  }

  return (
    <ShellReplay
      ctrl={ctrl}
      restoreBanner={canRestoreGameUi ? <SafeShellBanner crashed={crashed} onRestore={handleRestoreGameUi} /> : null}
    />
  );
}

function ShellReplay({ ctrl, restoreBanner }: { ctrl: WebReplayController; restoreBanner?: ReactNode }) {
  const { data, client, locale, t, replay, tableProps } = ctrl;
  if (!client || !data || !tableProps) return null;
  const Table = client.Table;

  return (
    <div className="match replay">
      <div className="match__bar">
        <div className="match__summary">
          <b>{t('replay.title')}</b>
          <span className="muted">{t('replay.step', { i: replay.step, n: replay.maxStep })}</span>
          {data.status === 'aborted' && <span className="uk-badge uk-badge--danger">{t('profile.status.aborted')}</span>}
        </div>
        <div className="match__tools">
          <Select aria-label={t('replay.viewer')} value={replay.viewerKey} onChange={(e) => replay.setViewerKey(e.target.value)} className="select-sm">
            {replay.viewerOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
          <Link to="/" className="uk-btn uk-btn--sm uk-btn--ghost">
            {t('common.back')}
          </Link>
        </div>
      </div>
      {restoreBanner}
      {replay.suspensions.length > 0 && (
        <div className="notice" data-testid="replay-suspensions">
          <span>{t('replay.suspensions', { n: replay.suspensions.length })}</span>
          <ul className="mini-stats">
            {replay.suspensions.map((x) => (
              <li key={x.suspendedAt}>
                {t('replay.suspension', {
                  from: new Date(x.suspendedAt).toLocaleString(locale),
                  reason: t(`replay.suspension.${x.reason}`),
                  to: x.resumedAt === null ? t('replay.suspension.never') : new Date(x.resumedAt).toLocaleString(locale),
                })}
              </li>
            ))}
          </ul>
        </div>
      )}
      <Panel className="replay__controls">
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
        <input
          type="range"
          className="replay__scrub"
          min={0}
          max={replay.maxStep}
          value={replay.step}
          onChange={(e) => replay.seek(Number(e.target.value))}
          aria-label={t('replay.step', { i: replay.step, n: replay.maxStep })}
        />
      </Panel>
      <div className="match__table">
        <Table key={replay.viewerKey} {...tableProps} />
      </div>
    </div>
  );
}
