import type { RoomSeatState, RoomState } from '@platform/protocol';
import { Badge, Button, Dialog, Drawer, Panel, Spinner } from '@platform/ui-kit';
import { useEffect, useRef, useState } from 'react';
import { ChatPanel } from '../components/ChatPanel';
import { PlayerFieldsForm } from '../components/PlayerFieldsForm';
import { allowedBotLevels, RoomSettingsForm } from '../components/RoomSettingsForm';
import { preloadGame } from '../games';
import { useT } from '../i18n';
import { realtime } from '../lib/realtime';
import { Link, navigate, useLocation } from '../lib/router';
import { toast, useStore } from '../state/store';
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
  const watch = search.get('watch') === '1';
  const autostart = search.get('autostart') === '1';
  const started = useRef(false);
  const [dismissedMatch, setDismissedMatch] = useState<string | null>(null);

  // 進房（含重連後重新加入）；觀戰用 spectator 身分
  useEffect(() => {
    if (conn !== 'open') return;
    realtime.send({ type: 'room.join', roomId, as: watch ? 'spectator' : 'player' });
  }, [conn, roomId, watch]);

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
      />
    );
  }
  return <WaitingRoom room={room} />;
}

function WaitingRoom({ room }: { room: RoomState }) {
  const t = useT();
  const me = useStore((s) => s.me)!;
  const config = useStore((s) => s.config)!;
  const [chat, setChat] = useState(false);
  const isHost = room.hostId === me.id;
  const mySeat = room.seats.find((s) => s.user?.id === me.id);
  const canRanked = me.kind === 'member' && (me.emailVerified || me.credentials.some((c) => c !== 'password'));
  const game = config.games.find((g) => g.id === room.settings.gameId);
  const rs = game?.rulesets.find((r) => r.id === room.settings.rulesetId);
  const send = (msg: Parameters<typeof realtime.send>[0]) => {
    if (!realtime.send(msg)) toast(t('platform.err.network'), 'error');
  };
  const link = `${location.origin}/join/${room.code}`;
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(t('common.copied'), 'ok');
    } catch {
      toast(text);
    }
  };

  return (
    <div className="page room">
      <div className="room__head">
        <div>
          <h1 className="room__title">
            {rs ? t(rs.nameKey) : room.settings.rulesetId}
            <Badge tone={room.settings.ranked ? 'brass' : 'neutral'}>{t(room.settings.ranked ? 'common.ranked' : 'common.casual')}</Badge>
            <Badge>{t(`room.state.${room.state}`)}</Badge>
          </h1>
          <div className="room__code">
            <span className="muted">{t('room.code')}</span>
            <button type="button" className="code-chip" onClick={() => void copy(room.code)} title={t('common.copy')}>
              {room.code}
            </button>
            <Button size="sm" variant="ghost" onClick={() => void copy(link)}>
              {t('room.copyLink')}
            </Button>
          </div>
        </div>
        <div className="row">
          <Button className="only-mobile" onClick={() => setChat(true)}>
            {t('chat.title')}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              send({ type: 'room.leave', roomId: room.id });
              navigate(`/${room.settings.gameId}`);
            }}
          >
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
            <Button size="sm" variant="primary" onClick={() => send({ type: 'room.rematch', roomId: room.id })}>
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
              <SeatRow key={s.seat} room={room} s={s} isHost={isHost} meId={me.id} hasSeat={!!mySeat} send={send} />
            ))}
          </ol>
          {room.spectators.length > 0 && (
            <p className="muted small">
              {t('room.spectators', { n: room.spectators.length })}：{room.spectators.map((u) => u.name).join('、')}
            </p>
          )}
          <div className="room__actions">
            {mySeat && room.state === 'waiting' && !isHost && (
              <Button variant={mySeat.ready ? 'secondary' : 'primary'} onClick={() => send({ type: 'room.ready', roomId: room.id, ready: !mySeat.ready })}>
                {t(mySeat.ready ? 'room.unready' : 'room.ready')}
              </Button>
            )}
            {mySeat && room.state === 'waiting' && (
              <Button variant="ghost" onClick={() => send({ type: 'room.stand', roomId: room.id })}>
                {t('room.stand')}
              </Button>
            )}
            {isHost && room.state === 'waiting' && (
              <Button variant="primary" size="lg" disabled={!!room.blockedKey} onClick={() => send({ type: 'room.start', roomId: room.id })}>
                {t('room.start')}
              </Button>
            )}
          </div>
          {room.state === 'waiting' && room.blockedKey && <p className="muted small">{t(room.blockedKey)}</p>}
          {mySeat && room.state === 'waiting' && <PlayerFieldsForm gameId={room.settings.gameId} />}
        </Panel>

        <Panel title={t('room.settings')}>
          <RoomSettingsForm
            value={room.settings}
            config={config}
            canRanked={canRanked}
            disabled={!isHost || room.state !== 'waiting' || room.quick || !!room.resume}
            onChange={(patch) => send({ type: 'room.settings', roomId: room.id, settings: patch })}
            compact
          />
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
  room,
  s,
  isHost,
  meId,
  hasSeat,
  send,
}: {
  room: RoomState;
  s: RoomSeatState;
  isHost: boolean;
  meId: string;
  hasSeat: boolean;
  send: (m: Parameters<typeof realtime.send>[0]) => void;
}) {
  const t = useT();
  const config = useStore((st) => st.config);
  const game = config?.games.find((g) => g.id === room.settings.gameId);
  const external = !!game?.external;
  const allowedBots = allowedBotLevels(game?.rulesets.find((r) => r.id === room.settings.rulesetId));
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
      <span className="seat-row__actions">
        {waiting && !s.user && !s.bot && canSit && (
          <Button size="sm" onClick={() => send({ type: 'room.sit', roomId: room.id, seat: s.seat })}>
            {t('room.sit')}
          </Button>
        )}
        {waiting && isHost && !locked && !s.user && !room.settings.ranked && !external && (
          <>
            {s.bot ? (
              <Button size="sm" variant="ghost" onClick={() => send({ type: 'room.bot', roomId: room.id, seat: s.seat, level: null })}>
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
            <Button size="sm" variant="ghost" onClick={() => send({ type: 'room.transfer', roomId: room.id, userId: s.user!.id })}>
              {t('room.transfer')}
            </Button>
            {!locked && (
              <Button size="sm" variant="danger" onClick={() => send({ type: 'room.kick', roomId: room.id, userId: s.user!.id })}>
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
                  send({ type: 'room.bot', roomId: room.id, seat: s.seat, level: lv });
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
