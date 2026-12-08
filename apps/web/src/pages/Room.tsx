import type { RoomSeatState, RoomState } from '@platform/protocol';
import { Badge, Button, Dialog, Drawer, Panel, PlatformHostContext, Spinner } from '@platform/ui-kit';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ChatPanel } from '../components/ChatPanel';
import { GameErrorBoundary } from '../components/GameErrorBoundary';
import { PlatformSafetyPill, restoreFullGameUi, SafeShellBanner } from '../components/PlatformSafetyPill';
import { PlayerFieldsForm } from '../components/PlayerFieldsForm';
import { RoomSettingsForm } from '../components/RoomSettingsForm';
import { useGameStyles, useRoomController, type WebRoomController } from '../controllers';
import { GAME_CLIENTS, preloadGame } from '../games';
import { useT } from '../i18n';
import { realtime } from '../lib/realtime';
import { Link, navigate, useLocation } from '../lib/router';
import { setState, toast, useStore } from '../state/store';
import { ExternalMatchView } from './ExternalMatch';
import { MatchView } from './Match';

export function RoomPage({ roomId }: { roomId: string }) {
  const t = useT();
  const { search } = useLocation();
  const conn = useStore((s) => s.conn);
  const room = useStore((s) => (s.room?.id === roomId ? s.room : null));
  const closed = useStore((s) => (s.roomClosed?.roomId === roomId ? s.roomClosed : null));
  const match = useStore((s) => s.match);
  const end = useStore((s) => s.end);
  const me = useStore((s) => s.me)!;
  const config = useStore((s) => s.config);
  const forceShell = useStore((s) => s.forceShell);
  const watch = search.get('watch') === '1';
  const autostart = search.get('autostart') === '1';
  const started = useRef(false);
  const [dismissedMatch, setDismissedMatch] = useState<string | null>(null);

  const client = room ? GAME_CLIENTS[room.settings.gameId] : undefined;
  const preset = forceShell ? 'shell' : (client?.ui?.preset ?? 'shell');
  const liftStyles = preset === 'immersive' || preset === 'custom';
  // 當遊戲宣告 immersive/custom 時，於進房階段即掛載樣式並跨 waiting→playing 保持不卸載，避免閃爍
  const stylesReady = useGameStyles(room?.settings.gameId, liftStyles);

  // 進房（含重連後重新加入）；觀戰用 spectator 身分
  useEffect(() => {
    if (conn !== 'open') return;
    realtime.send({ type: 'room.join', roomId, as: watch ? 'spectator' : 'player' });
  }, [conn, roomId, watch]);

  // 離開房間頁時重設 fullbleed 與 forceShell
  useEffect(() => {
    return () => {
      setState({ fullbleed: false, forceShell: false });
    };
  }, [roomId]);

  // 進入房間時非阻塞預載該遊戲的字型與圖像資源
  useEffect(() => {
    if (room?.settings.gameId) void preloadGame(room.settings.gameId);
  }, [room?.settings.gameId]);

  // 練習／觀看電腦對局：建房後自動開始（PRD U5、G4）
  useEffect(() => {
    if (!autostart || started.current || !room || room.state !== 'waiting' || room.hostId !== me.id) return;
    started.current = true;
    if (watch) realtime.send({ type: 'room.stand', roomId });
    realtime.send({ type: 'room.start', roomId });
    navigate(`/room/${roomId}${watch ? '?watch=1' : ''}`, { replace: true });
  }, [autostart, room, me.id, roomId, watch]);

  useEffect(() => {
    if (closed) {
      toast(t(`room.closed.${closed.reason}`) || t('room.closed'));
      navigate('/');
    }
  }, [closed, t]);

  if (!room) return <Spinner label={t('common.loading')} />;
  if (liftStyles && !stylesReady) return <Spinner label={t('common.loading')} />;

  // 外接遊戲：對局在遊戲伺服器上，平台只嵌入它的玩家頁面（EXT-13）
  const externalGame = config?.games.find((g) => g.id === room.settings.gameId)?.external;
  if (externalGame && room.state === 'playing' && room.matchId) return <ExternalMatchView room={room} playUrl={externalGame.playUrl} />;

  const matchHere = match && match.roomId === roomId ? match : null;
  const showMatch = !!matchHere && (room.state === 'playing' || (matchHere.matchId === room.lastMatchId && dismissedMatch !== matchHere.matchId));
  if (showMatch) {
    return (
      <MatchView
        room={room}
        match={matchHere!}
        end={end && end.matchId === matchHere!.matchId ? end : null}
        onDismissEnd={() => setDismissedMatch(matchHere!.matchId)}
        stylesManagedByParent={liftStyles}
      />
    );
  }
  return <WaitingRoom room={room} />;
}

function WaitingRoom({ room }: { room: RoomState }) {
  const ctrl = useRoomController(room);
  const forceShell = useStore((s) => s.forceShell);
  const client = GAME_CLIENTS[room.settings.gameId];
  const ui = client?.ui;
  const declaredPreset = ui?.preset ?? 'shell';
  const preset = forceShell ? 'shell' : declaredPreset;
  const [crashed, setCrashed] = useState(false);

  useEffect(() => {
    setCrashed(false);
  }, [room.id]);

  const useCustomRoom = preset === 'custom' && !!ui?.RoomPage && !crashed;
  const canRestoreGameUi = (declaredPreset === 'custom' || declaredPreset === 'immersive') && (forceShell || crashed);
  const handleRestoreGameUi = () => restoreFullGameUi(() => setCrashed(false));

  useEffect(() => {
    setState({ fullbleed: useCustomRoom });
    return () => {
      setState({ fullbleed: false });
    };
  }, [useCustomRoom]);

  const themeStyle = useMemo<CSSProperties | undefined>(() => {
    const theme = !forceShell ? ui?.theme : undefined;
    if (!theme) return undefined;
    return {
      ...(theme.accent ? ({ '--game-accent': theme.accent } as CSSProperties) : {}),
      ...(theme.surface ? ({ '--game-surface': theme.surface } as CSSProperties) : {}),
      ...(theme.fontFamily ? ({ '--game-font-family': theme.fontFamily } as CSSProperties) : {}),
    };
  }, [forceShell, ui?.theme]);

  const hostValue = useMemo(
    () => ({
      room: ctrl,
      chat: ctrl.chat,
      locale: ctrl.locale,
      t: ctrl.t,
    }),
    [ctrl],
  );

  const reportTargets = useMemo(
    () =>
      room.seats
        .filter((s) => s.user && s.user.id !== ctrl.me.id)
        .map((s) => ({ userId: s.user!.id, name: s.user!.name })),
    [room.seats, ctrl.me.id],
  );

  if (useCustomRoom && ui?.RoomPage) {
    const CustomRoomPage = ui.RoomPage;
    return (
      <div className="room-custom" style={themeStyle}>
        <PlatformHostContext.Provider value={hostValue}>
          <GameErrorBoundary
            resetKey={room.id}
            onError={() => {
              setCrashed(true);
              setState({ fullbleed: false });
            }}
            fallback={<ShellWaitingRoom ctrl={ctrl} useImmersiveSlots={false} restoreBanner={<SafeShellBanner crashed onRestore={handleRestoreGameUi} />} />}
          >
            <CustomRoomPage controller={ctrl} />
          </GameErrorBoundary>
        </PlatformHostContext.Provider>
        <PlatformSafetyPill onLeave={ctrl.leaveRoom} reportTargets={reportTargets} />
      </div>
    );
  }

  return (
    <PlatformHostContext.Provider value={hostValue}>
      <div style={themeStyle}>
        <ShellWaitingRoom
          ctrl={ctrl}
          useImmersiveSlots={preset === 'immersive'}
          restoreBanner={canRestoreGameUi ? <SafeShellBanner crashed={crashed} onRestore={handleRestoreGameUi} /> : null}
        />
      </div>
    </PlatformHostContext.Provider>
  );
}

function ShellWaitingRoom({
  ctrl,
  useImmersiveSlots,
  restoreBanner,
}: {
  ctrl: WebRoomController;
  useImmersiveSlots: boolean;
  restoreBanner?: ReactNode;
}) {
  const { room, t, config, isHost, selfSeat: mySeat, canRanked, game, currentRuleset: rs } = ctrl;
  const [chat, setChat] = useState(false);
  const ui = GAME_CLIENTS[room.settings.gameId]?.ui;
  const RoomOptionsPanel = useImmersiveSlots ? ui?.RoomOptionsPanel : undefined;
  const SeatControl = useImmersiveSlots ? ui?.SeatControl : undefined;

  return (
    <div className="page room">
      {restoreBanner}
      <div className="room__head">
        <div>
          <h1 className="room__title">
            {rs ? t(rs.nameKey) : room.settings.rulesetId}
            <Badge tone={room.settings.ranked ? 'brass' : 'neutral'}>{t(room.settings.ranked ? 'common.ranked' : 'common.casual')}</Badge>
            <Badge>{t(`room.state.${room.state}`)}</Badge>
          </h1>
          <div className="room__code">
            <span className="muted">{t('room.code')}</span>
            <button type="button" className="code-chip" onClick={() => void ctrl.copyInviteCode()} title={t('common.copy')}>
              {room.code}
            </button>
            <Button size="sm" variant="ghost" onClick={() => void ctrl.copyInviteLink()}>
              {t('room.copyLink')}
            </Button>
          </div>
        </div>
        <div className="row">
          <Button className="only-mobile" onClick={() => setChat(true)}>
            {t('chat.title')}
          </Button>
          <Button variant="ghost" onClick={ctrl.leaveRoom}>
            {t('room.leave')}
          </Button>
        </div>
      </div>

      {room.resume && room.state === 'waiting' && <div className="notice">{t('room.resume')}</div>}

      {room.state === 'finished' && room.lastMatchId && (
        <div className="notice">
          <span>{t('room.lastMatch')}</span>
          {!game?.external && (
            <Link to={`/replay/${room.lastMatchId}`} className="uk-btn uk-btn--sm">
              {t('room.viewReplay')}
            </Link>
          )}
          {isHost ? (
            <Button size="sm" variant="primary" onClick={ctrl.rematch}>
              {t('room.rematch')}
            </Button>
          ) : (
            <span className="muted">{t('room.waitingRematch')}</span>
          )}
        </div>
      )}

      <div className="room__grid">
        <Panel title={t('room.seats')}>
          <ol className="seat-list">
            {room.seats.map((s) => (
              <SeatRow key={s.seat} ctrl={ctrl} s={s} SeatControl={SeatControl} />
            ))}
          </ol>
          {room.spectators.length > 0 && (
            <p className="muted small">
              {t('room.spectators', { n: room.spectators.length })}：{room.spectators.map((u) => u.name).join('、')}
            </p>
          )}
          <div className="room__actions">
            {mySeat && room.state === 'waiting' && !isHost && (
              <Button variant={mySeat.ready ? 'secondary' : 'primary'} onClick={ctrl.toggleReady}>
                {t(mySeat.ready ? 'room.unready' : 'room.ready')}
              </Button>
            )}
            {mySeat && room.state === 'waiting' && (
              <Button variant="ghost" onClick={ctrl.stand}>
                {t('room.stand')}
              </Button>
            )}
            {isHost && room.state === 'waiting' && (
              <Button variant="primary" size="lg" disabled={!ctrl.canStart} onClick={ctrl.startMatch}>
                {t('room.start')}
              </Button>
            )}
          </div>
          {room.state === 'waiting' && room.blockedKey && <p className="muted small">{t(room.blockedKey)}</p>}
          {mySeat && room.state === 'waiting' && <PlayerFieldsForm gameId={room.settings.gameId} />}
        </Panel>

        <Panel title={t('room.settings')}>
          {RoomOptionsPanel ? (
            <GameErrorBoundary
              resetKey={room.id}
              fallback={
                <RoomSettingsForm
                  value={room.settings}
                  config={config}
                  canRanked={canRanked}
                  disabled={!isHost || room.state !== 'waiting' || room.quick || !!room.resume}
                  onChange={ctrl.setSettings}
                  compact
                />
              }
            >
              <RoomOptionsPanel controller={ctrl} />
            </GameErrorBoundary>
          ) : (
            <RoomSettingsForm
              value={room.settings}
              config={config}
              canRanked={canRanked}
              disabled={!isHost || room.state !== 'waiting' || room.quick || !!room.resume}
              onChange={ctrl.setSettings}
              compact
            />
          )}
        </Panel>

        <Panel title={t('chat.title')} className="room__chat only-desktop">
          <ChatPanel roomId={room.id} gameId={room.settings.gameId} />
        </Panel>
      </div>

      <Drawer open={chat} onClose={() => setChat(false)} title={t('chat.title')} side="bottom">
        <ChatPanel roomId={room.id} gameId={room.settings.gameId} />
      </Drawer>
    </div>
  );
}

function SeatRow({
  ctrl,
  s,
  SeatControl,
}: {
  ctrl: WebRoomController;
  s: RoomSeatState;
  SeatControl?: NonNullable<NonNullable<typeof GAME_CLIENTS[string]>['ui']>['SeatControl'];
}) {
  const { room, t, isHost, me, game, botLevelsForCurrentRuleset: allowedBots } = ctrl;
  const meId = me.id;
  const external = !!game?.external;
  const [botMenu, setBotMenu] = useState(false);
  const waiting = room.state === 'waiting';
  // 續玩房（MATCH-36）：座位保留給原本的使用者；設定、電腦與踢人都鎖住
  const reservedFor = room.resume?.reserved.find((x) => x.seat === s.seat) ?? null;
  const locked = !!room.resume;
  const canSit = !reservedFor || reservedFor.userId === meId;
  return (
    <li className={`seat-row${s.user?.id === meId ? ' is-me' : ''}`}>
      <span className="seat-row__no">{s.seat + 1}</span>
      <span className="seat-row__who">
        {s.user ? (
          <>
            <b>{s.user.name}</b>
            {s.user.id === room.hostId && <Badge tone="brass">{t('room.host')}</Badge>}
            {s.user.kind === 'member' && <Badge>{t('common.member')}</Badge>}
            {!s.connected && <Badge tone="danger">{t('room.offline')}</Badge>}
            {waiting && s.user.id !== room.hostId && <Badge tone={s.ready ? 'ok' : 'neutral'}>{t(s.ready ? 'room.isReady' : 'room.notReady')}</Badge>}
          </>
        ) : s.bot ? (
          <b>{t(`bot.${s.bot}`)}</b>
        ) : (
          <span className="muted">
            {reservedFor ? t('room.reservedFor', { name: reservedFor.name }) : room.settings.botFill ? `${t('room.empty')}（${t(`bot.${room.settings.botFill}`)}）` : t('room.empty')}
          </span>
        )}
      </span>
      {SeatControl && (s.user || s.bot) && (
        <span className="seat-row__custom">
          <GameErrorBoundary resetKey={`${room.id}:${s.seat}`} fallback={null}>
            <SeatControl seat={s} controller={ctrl} />
          </GameErrorBoundary>
        </span>
      )}
      <span className="seat-row__actions">
        {waiting && !s.user && !s.bot && canSit && (
          <Button size="sm" onClick={() => ctrl.sit(s.seat)}>
            {t('room.sit')}
          </Button>
        )}
        {waiting && isHost && !locked && !s.user && !room.settings.ranked && !external && (
          <>
            {s.bot ? (
              <Button size="sm" variant="ghost" onClick={() => ctrl.removeBot(s.seat)}>
                {t('room.removeBot')}
              </Button>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setBotMenu(true)}>
                {t('room.addBot')}
              </Button>
            )}
          </>
        )}
        {waiting && isHost && s.user && s.user.id !== meId && (
          <>
            <Button size="sm" variant="ghost" onClick={() => ctrl.transferHost(s.user!.id)}>
              {t('room.transfer')}
            </Button>
            {!locked && (
              <Button size="sm" variant="danger" onClick={() => ctrl.kick(s.user!.id)}>
                {t('room.kick')}
              </Button>
            )}
          </>
        )}
      </span>
      {botMenu && (
        <Dialog open onClose={() => setBotMenu(false)} title={t('room.addBot')}>
          <div className="row">
            {allowedBots.map((lv) => (
              <Button
                key={lv}
                onClick={() => {
                  ctrl.addBot(s.seat, lv);
                  setBotMenu(false);
                }}
              >
                {t(`bot.${lv}`)}
              </Button>
            ))}
          </div>
        </Dialog>
      )}
    </li>
  );
}
