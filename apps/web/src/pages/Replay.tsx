import { Button, Panel, Segmented, Select, Spinner } from '@platform/ui-kit';
import { useReplayController } from '../controllers';
import { Link } from '../lib/router';

/**
 * 賽後重播（P-REC-01～03）：用 seed＋指令日誌在瀏覽器重算每一步，任選座位視角或全知。
 * 同一個 GameModule 在伺服器與瀏覽器跑出相同結果（ADR-0002 確定性）。
 */
export function Replay({ matchId }: { matchId: string }) {
  const ctrl = useReplayController(matchId);
  const { status, data, client, locale, t, replay, tableProps } = ctrl;

  if (status === 'loading') return <Spinner label={t('common.loading')} />;
  if (status === 'missing') return <p className="page">{t('replay.unavailable')}</p>;
  if (status === 'version-mismatch' && data) return <p className="page">{t('replay.version', { v: data.rulesVersion })}</p>;
  if (!client || !data || !tableProps) return <Spinner label={t('common.loading')} />;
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
