import { OMNISCIENT, seatViewer, SPECTATOR, type Viewer } from '@platform/game-sdk';
import type { ReplayResponse } from '@platform/protocol';
import { Button, Panel, Segmented, Select, Spinner, type TableSeat } from '@platform/ui-kit';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { GAME_CLIENTS, GAME_RULES, hasGameStyles, mountGameStyles, preloadGame, rulesFor, unmountGameStyles } from '../games';
import { useLocale, useT } from '../i18n';
import { api } from '../lib/http';
import { Link } from '../lib/router';

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface Frame {
  state: unknown;
  events: unknown[];
}

/**
 * 賽後重播（P-REC-01～03）：用 seed＋指令日誌在瀏覽器重算每一步，任選座位視角或全知。
 * 同一個 GameModule 在伺服器與瀏覽器跑出相同結果（ADR-0002 確定性）。
 */
export function Replay({ matchId }: { matchId: string }) {
  const t = useT();
  const locale = useLocale();
  const [data, setData] = useState<ReplayResponse | null | 'missing'>(null);
  const [step, setStep] = useState(0);
  const [viewerKey, setViewerKey] = useState('omniscient');
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setStep(0);
    setPlaying(false);
    api<ReplayResponse>('GET', `/api/matches/${encodeURIComponent(matchId)}/replay`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch(() => {
        if (!cancelled) setData('missing');
      });
    return () => {
      cancelled = true;
    };
  }, [matchId]);

  const replayGameId = data && data !== 'missing' ? data.gameId : null;
  const [styledGameId, setStyledGameId] = useState<string | null>(null);
  const stylesReady = !!replayGameId && (!hasGameStyles(replayGameId) || styledGameId === replayGameId);

  useEffect(() => {
    if (!replayGameId) return;
    void preloadGame(replayGameId);
    if (!hasGameStyles(replayGameId)) return;
    let active = true;
    void mountGameStyles(replayGameId).then(() => {
      if (active) setStyledGameId(replayGameId);
    });
    return () => {
      active = false;
      setStyledGameId(null);
      unmountGameStyles(replayGameId);
    };
  }, [replayGameId]);

  // 優先用開局時的規則版本；沒有就退回最新版，下面的 versionOk 會擋下來並提示
  const rules = data && data !== 'missing' ? (rulesFor(data.gameId, data.rulesVersion) ?? GAME_RULES[data.gameId]) : undefined;
  const versionOk = !!rules && data !== 'missing' && !!data && rules.rulesVersion === data.rulesVersion;

  // 一次算好所有步驟（一局最多幾千步，記憶體可接受）
  const frames = useMemo<Frame[] | null>(() => {
    if (!data || data === 'missing' || !rules || !versionOk) return null;
    const out: Frame[] = [];
    // seatInit 是開局時的座位快照，和伺服器 setup 用同一份，才能重算出一樣的結果（P-REC-06）
    let s = rules.setup(data.rulesetId, data.options, data.seatCount, fromBase64(data.seed), data.seatInit);
    out.push({ state: s, events: [] });
    for (const c of data.commands) {
      const r = rules.apply(s, c.seat, c.payload);
      if (!r.ok) break;
      s = r.state;
      out.push({ state: s, events: r.events });
    }
    return out;
  }, [data, rules, versionOk]);

  useEffect(() => {
    if (frames) setStep(0);
  }, [frames]);

  useEffect(() => {
    if (!playing || !frames) return;
    if (step >= frames.length - 1) {
      setPlaying(false);
      return;
    }
    const h = setTimeout(() => setStep((x) => Math.min(frames.length - 1, x + 1)), 700 / speed);
    return () => clearTimeout(h);
  }, [playing, step, frames, speed]);

  const viewer: Viewer = viewerKey === 'omniscient' ? OMNISCIENT : viewerKey === 'spectator' ? SPECTATOR : seatViewer(Number(viewerKey));
  const frame = frames?.[step];
  const view = useMemo(() => (frame && rules ? rules.view(frame.state, viewer) : null), [frame, rules, viewerKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // 重播的 events 是到目前步驟為止的完整歷史（TableProps.events），依所選視角遮蔽
  const redacted = useMemo(() => {
    if (!frames || !rules) return [];
    return frames.map((f) => f.events.map((e) => rules.redact(e, viewer)).filter((e) => e !== null));
  }, [frames, rules, viewerKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const events = useMemo(() => redacted.slice(0, step + 1).flat(), [redacted, step]);

  const seats: TableSeat[] = useMemo(
    () => (data && data !== 'missing' ? data.seats.map((s) => ({ ...s, connected: true, autopilot: false, left: false })) : []),
    [data],
  );
  const tt = useCallback((k: string, p?: Record<string, string | number>) => t(k, p), [t]);
  const noSend = useCallback(async () => ({ ok: false as const, messageKey: 'replay.readonly' }), []);

  if (data === null) return <Spinner label={t('common.loading')} />;
  if (data === 'missing') return <p className="page">{t('replay.unavailable')}</p>;
  if (!versionOk) return <p className="page">{t('replay.version', { v: data.rulesVersion })}</p>;
  const client = GAME_CLIENTS[data.gameId];
  if (!client || !frames || !view || !stylesReady) return <Spinner label={t('common.loading')} />;
  const timeBankMs = data.timeBankMs ?? rules?.rulesets.find((x) => x.id === data.rulesetId)?.timeBankMs;
  const Table = client.Table;

  return (
    <div className="match replay">
      <div className="match__bar">
        <div className="match__summary">
          <b>{t('replay.title')}</b>
          <span className="muted">{t('replay.step', { i: step, n: frames.length - 1 })}</span>
          {data.status === 'aborted' && <span className="uk-badge uk-badge--danger">{t('profile.status.aborted')}</span>}
        </div>
        <div className="match__tools">
          <Select aria-label={t('replay.viewer')} value={viewerKey} onChange={(e) => setViewerKey(e.target.value)} className="select-sm">
            <option value="omniscient">{t('replay.omniscient')}</option>
            <option value="spectator">{t('replay.spectator')}</option>
            {data.seats.map((s) => (
              <option key={s.seat} value={String(s.seat)}>
                {t('replay.seat', { n: s.seat + 1, name: s.name })}
              </option>
            ))}
          </Select>
          <Link to="/" className="uk-btn uk-btn--sm uk-btn--ghost">
            {t('common.back')}
          </Link>
        </div>
      </div>
      {data.suspensions.length > 0 && (
        <div className="notice" data-testid="replay-suspensions">
          <span>{t('replay.suspensions', { n: data.suspensions.length })}</span>
          <ul className="mini-stats">
            {data.suspensions.map((x) => (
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
          <Button size="sm" onClick={() => setStep(0)} disabled={step === 0}>
            « {t('replay.first')}
          </Button>
          <Button size="sm" onClick={() => setStep((x) => Math.max(0, x - 1))} disabled={step === 0}>
            ◀ {t('replay.prev')}
          </Button>
          <Button size="sm" variant="primary" onClick={() => setPlaying(!playing)}>
            {playing ? `❚❚ ${t('replay.pause')}` : `▶ ${t('replay.play')}`}
          </Button>
          <Button size="sm" onClick={() => setStep((x) => Math.min(frames.length - 1, x + 1))} disabled={step >= frames.length - 1}>
            {t('replay.next')} ▶
          </Button>
          <Button size="sm" onClick={() => setStep(frames.length - 1)} disabled={step >= frames.length - 1}>
            {t('replay.last')} »
          </Button>
          <Segmented
            label={t('replay.speed')}
            value={String(speed)}
            onChange={(v) => setSpeed(Number(v))}
            options={['1', '2', '4'].map((v) => ({ value: v, label: `${v}×` }))}
          />
        </div>
        <input
          type="range"
          className="replay__scrub"
          min={0}
          max={frames.length - 1}
          value={step}
          onChange={(e) => setStep(Number(e.target.value))}
          aria-label={t('replay.step', { i: step, n: frames.length - 1 })}
        />
      </Panel>
      <div className="match__table">
        <Table
          key={viewerKey}
          view={view}
          viewer={viewer}
          legal={[]}
          pending={[]}
          deadlines={{}}
          banks={{}}
          timeBankMs={timeBankMs}
          events={events}
          eventSeq={step}
          queued={null}
          seats={seats}
          locale={locale}
          t={tt}
          serverNow={Date.now}
          send={noSend}
          mode="replay"
        />
      </div>
    </div>
  );
}
