import type { BotLevel } from '@platform/game-sdk';
import type { RoomSettings, RoomSummary } from '@platform/protocol';
import { Badge, Button, DecoRule, Dialog, Field, Panel, Segmented, Select, TextInput } from '@platform/ui-kit';
import { useCallback, useEffect, useState } from 'react';
import { Greeting } from '../components/Greeting';
import { allowedBotLevels, defaultSettings, fallbackBotLevel, RoomSettingsForm, RulesetSelectOptions } from '../components/RoomSettingsForm';
import { GAME_CLIENTS } from '../games';
import { useT } from '../i18n';
import { ApiError, api } from '../lib/http';
import { realtime } from '../lib/realtime';
import { Link, navigate } from '../lib/router';
import { toast, useStore } from '../state/store';

/** 遊戲大廳（/<gameId>，D-PLAT-37）：快速配對、開房、練習與房間列表 */
export function GameHome({ gameId }: { gameId: string }) {
  const t = useT();
  const me = useStore((s) => s.me)!;
  const config = useStore((s) => s.config)!;
  const queue = useStore((s) => s.queue);
  const room = useStore((s) => s.room);
  const [rooms, setRooms] = useState<RoomSummary[] | null>(null);
  const [filter, setFilter] = useState<string>('');
  const [creating, setCreating] = useState(false);
  const [code, setCode] = useState('');
  // 路由只在 config.games 有這款遊戲時才進來
  const game = config.games.find((g) => g.id === gameId)!;
  const client = GAME_CLIENTS[gameId];
  const qRulesets = game.rulesets.filter((r) => r.quickMatchEligible !== false);
  const [qRuleset, setQRuleset] = useState(qRulesets[0]?.id ?? '');
  const [qRanked, setQRanked] = useState(false);
  const [pRuleset, setPRuleset] = useState(game.rulesets[0]!.id);
  const selectedQ = qRulesets.find((r) => r.id === qRuleset) ?? qRulesets[0];
  const selectedP = game.rulesets.find((r) => r.id === pRuleset) ?? game.rulesets[0]!;
  const pAllowedBots = allowedBotLevels(selectedP);
  const [pLevel, setPLevel] = useState<BotLevel>(() => (pAllowedBots.includes('normal') ? 'normal' : pAllowedBots[0]!));
  const [busy, setBusy] = useState(false);
  const canRanked = me.kind === 'member' && (me.emailVerified || me.credentials.some((c) => c !== 'password'));
  const anyQuickRanked = qRulesets.some((r) => r.rankedEligible);
  const effectiveQRanked = qRanked && canRanked && !!selectedQ?.rankedEligible;
  const effectivePLevel = fallbackBotLevel(pLevel, pAllowedBots) ?? pAllowedBots[0]!;

  const load = useCallback(() => {
    const q = new URLSearchParams({ gameId });
    if (filter) q.set('rulesetId', filter);
    api<RoomSummary[]>('GET', `/api/rooms?${q}`)
      .then(setRooms)
      .catch(() => setRooms([]));
  }, [filter, gameId]);
  useEffect(() => {
    load();
    const h = setInterval(load, 10_000);
    return () => clearInterval(h);
  }, [load]);

  // 快速配對成桌後，伺服器會推 room.state；直接進房間
  useEffect(() => {
    if (room && room.quick && room.state === 'playing') navigate(`/room/${room.id}`);
  }, [room]);

  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!queue.queued) return;
    const h = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(h);
  }, [queue.queued]);

  const createRoom = async (settings: RoomSettings, after?: string) => {
    setBusy(true);
    try {
      const r = await api<{ roomId: string; code: string }>('POST', '/api/rooms', { settings });
      navigate(`/room/${r.roomId}${after ?? ''}`);
    } catch (e) {
      toast(t(e instanceof ApiError ? e.messageKey : 'platform.err.internal'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const practice = () => {
    const rs = selectedP;
    void createRoom(defaultSettings(config, { gameId, rulesetId: rs.id, seats: Math.min(rs.seats.max, Math.max(rs.seats.min, 5)), visibility: 'private', botFill: effectivePLevel, windowMode: 'standard' }), '?autostart=1');
  };
  const watch = () => {
    const rs = selectedP;
    void createRoom(defaultSettings(config, { gameId, rulesetId: rs.id, seats: Math.min(rs.seats.max, Math.max(rs.seats.min, 6)), visibility: 'private', botFill: effectivePLevel }), '?autostart=1&watch=1');
  };

  const joinCode = async () => {
    const c = code.trim().toUpperCase();
    if (c.length !== 6) return;
    try {
      const r = await api<{ roomId: string }>('GET', `/api/rooms/by-code/${encodeURIComponent(c)}`);
      navigate(`/room/${r.roomId}`);
    } catch {
      toast(t('home.joinNotFound'), 'error');
    }
  };

  return (
    <div className="page home">
      <section className="hero">
        <div className="hero__deco" aria-hidden>
          <span>{gameId.toUpperCase()}</span>
        </div>
        <h1 className="hero__title">{client ? t(client.nameKey) : gameId}</h1>
        {client?.taglineKey && <p className="hero__tagline">{t(client.taglineKey)}</p>}
        <Greeting />
        {!game.external && (
          <p className="hero__links">
            <Link to={`/${gameId}/rules`} className="link">
              {t('home.rulesLink')}
            </Link>
          </p>
        )}
      </section>

      <div className="home__grid">
        {/* 外接遊戲與無快速配對規則組的遊戲不顯示快速配對（EXT-03a、ROOM-11e） */}
        {!game.external && qRulesets.length > 0 && (
          <Panel title={t('home.quick')}>
            <p className="muted">{t('home.quickHint')}</p>
            <Field label={t('home.ruleset')}>
              {(id) => (
                <Select
                  id={id}
                  value={selectedQ?.id ?? ''}
                  disabled={queue.queued}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setQRuleset(nextId);
                    const nextRs = qRulesets.find((r) => r.id === nextId);
                    if (nextRs && !nextRs.rankedEligible) setQRanked(false);
                  }}
                >
                  <RulesetSelectOptions rulesets={qRulesets} />
                </Select>
              )}
            </Field>
            {anyQuickRanked ? (
              <div className="row">
                <Segmented
                  label={t('home.mode')}
                  value={effectiveQRanked ? 'ranked' : 'casual'}
                  onChange={(v) => setQRanked(v === 'ranked')}
                  options={[
                    { value: 'casual', label: t('common.casual'), disabled: queue.queued },
                    { value: 'ranked', label: t('common.ranked'), disabled: queue.queued || !canRanked || !selectedQ?.rankedEligible },
                  ]}
                />
              </div>
            ) : (
              <p className="muted small">{t('home.rankedUnavailable')}</p>
            )}
            {queue.queued ? (
              <div className="row">
                <span className="pulse">{t('home.queued', { s: Math.max(0, Math.floor((now - (queue.since ?? now)) / 1000)) })}</span>
                <Button onClick={() => realtime.send({ type: 'queue.leave' })}>{t('home.queueLeave')}</Button>
              </div>
            ) : (
              <Button variant="primary" size="lg" onClick={() => selectedQ && realtime.send({ type: 'queue.join', gameId: game.id, rulesetId: selectedQ.id, ranked: effectiveQRanked })}>
                {t('home.queue')}
              </Button>
            )}
          </Panel>
        )}

        <Panel title={t('home.create')}>
          <p className="muted">{t('home.createHint')}</p>
          <Button variant="primary" size="lg" onClick={() => setCreating(true)}>
            {t('home.create')}
          </Button>
          <DecoRule />
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void joinCode();
            }}
          >
            <TextInput
              aria-label={t('home.join')}
              placeholder={t('home.joinPlaceholder')}
              value={code}
              maxLength={6}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
              className="code-input"
            />
            <Button type="submit" disabled={code.length !== 6}>
              {t('home.joinGo')}
            </Button>
          </form>
        </Panel>

        {!game.external && (
          <Panel title={t('home.practice')}>
            <p className="muted">{t('home.practiceHint')}</p>
            <Field label={t('home.ruleset')}>
              {(id) => (
                <Select
                  id={id}
                  value={selectedP.id}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setPRuleset(nextId);
                    const nextRs = game.rulesets.find((r) => r.id === nextId);
                    const nextAllowed = allowedBotLevels(nextRs);
                    setPLevel((cur) => fallbackBotLevel(cur, nextAllowed) ?? nextAllowed[0]!);
                  }}
                >
                  <RulesetSelectOptions rulesets={game.rulesets} />
                </Select>
              )}
            </Field>
            <Field label={t('home.botLevel')}>
              {(id) => (
                <Select id={id} value={effectivePLevel} onChange={(e) => setPLevel(e.target.value as BotLevel)}>
                  {pAllowedBots.map((lv) => (
                    <option key={lv} value={lv}>
                      {t(`bot.${lv}`)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <div className="row">
              <Button variant="primary" busy={busy} onClick={practice}>
                {t('home.practiceGo')}
              </Button>
              <Button busy={busy} onClick={watch} title={t('home.watchHint')}>
                {t('home.watchGo')}
              </Button>
            </div>
          </Panel>
        )}
      </div>

      <Panel
        title={t('home.rooms')}
        actions={
          <>
            <Select aria-label={t('home.ruleset')} value={filter} onChange={(e) => setFilter(e.target.value)} className="select-sm">
              <option value="">{t('home.filter.all')}</option>
              {game.rulesets.map((r) => (
                <option key={r.id} value={r.id}>
                  {t(r.nameKey)}
                </option>
              ))}
            </Select>
            <Button size="sm" onClick={load}>
              {t('home.refresh')}
            </Button>
          </>
        }
      >
        {rooms === null ? (
          <p className="muted">{t('common.loading')}</p>
        ) : rooms.length === 0 ? (
          <p className="muted">{t('home.roomsEmpty')}</p>
        ) : (
          <ul className="room-list">
            {rooms.map((r) => (
              <li key={r.id} className="room-list__item">
                <div className="room-list__main">
                  <b>{t(game.rulesets.find((x) => x.id === r.rulesetId)?.nameKey ?? r.rulesetId)}</b>
                  <Badge tone={r.ranked ? 'brass' : 'neutral'}>{t(r.ranked ? 'common.ranked' : 'common.casual')}</Badge>
                  <Badge>{t(`room.state.${r.state}`)}</Badge>
                  <span className="muted small">{t('home.roomHost', { name: r.hostName })}</span>
                </div>
                <span className="room-list__seats num">
                  {r.taken} / {r.seats}
                </span>
                {r.state === 'waiting' && r.taken < r.seats ? (
                  <Button size="sm" variant="primary" onClick={() => navigate(`/room/${r.id}`)}>
                    {t('home.roomJoin')}
                  </Button>
                ) : r.spectators && !game.external ? (
                  <Button size="sm" onClick={() => navigate(`/room/${r.id}?watch=1`)}>
                    {t('home.roomWatch')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <CreateRoomDialog gameId={gameId} open={creating} onClose={() => setCreating(false)} onCreate={(s) => void createRoom(s)} canRanked={canRanked} busy={busy} />
    </div>
  );
}

function CreateRoomDialog({
  gameId,
  open,
  onClose,
  onCreate,
  canRanked,
  busy,
}: {
  gameId: string;
  open: boolean;
  onClose: () => void;
  onCreate: (s: RoomSettings) => void;
  canRanked: boolean;
  busy: boolean;
}) {
  const t = useT();
  const config = useStore((s) => s.config)!;
  const [s, setS] = useState<RoomSettings>(() => defaultSettings(config, { gameId }));
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('home.create')}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" busy={busy} onClick={() => onCreate(s)}>
            {t('home.create')}
          </Button>
        </>
      }
    >
      <RoomSettingsForm value={s} onChange={(p) => setS((x) => ({ ...x, ...p }))} config={config} canRanked={canRanked} />
    </Dialog>
  );
}
