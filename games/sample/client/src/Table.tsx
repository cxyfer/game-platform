import { TimerRing, useCountdown, type TableProps } from '@platform/ui-kit';
import { valueOf, type SampleCmd, type SampleEvent, type SampleView } from '@sample/rules';
import { useEffect, useRef, useState } from 'react';

type Props = TableProps<SampleView, SampleCmd, SampleEvent>;

function SeatTimer({ deadline, bank, bankTotal, serverNow }: { deadline: number | undefined; bank: number | undefined; bankTotal?: number; serverNow: () => number }) {
  const remaining = useCountdown(deadline, serverNow);
  // 沒有截止時間（例如不計時對局）就不顯示倒數，也不顯示時間銀行
  if (remaining === null) return null;
  return <TimerRing remaining={remaining} total={Math.max(remaining, 1)} bank={bank} bankTotal={bankTotal} size={32} />;
}

/** 日誌：線上對局累積每批新事件；重播時 events 是從開局到目前的完整歷史，直接重建 */
function useLog(events: SampleEvent[], eventSeq: number, mode: Props['mode']): SampleEvent[] {
  const [log, setLog] = useState<SampleEvent[]>([]);
  const seen = useRef<number | null>(null);
  useEffect(() => {
    if (mode === 'replay') {
      setLog(events);
      return;
    }
    if (seen.current === eventSeq) return;
    seen.current = eventSeq;
    setLog((l) => [...l, ...events].slice(-60));
  }, [events, eventSeq, mode]);
  return log;
}

export function SampleTable(props: Props) {
  const { view, viewer, legal, pending, deadlines, banks, timeBankMs, seats, t, send, serverNow, mode, events, eventSeq, queued } = props;
  const log = useLog(events, eventSeq, mode);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = (seat: number) => seats.find((s) => s.seat === seat)?.name ?? `#${seat + 1}`;
  const mine = viewer.kind === 'seat' ? pending.find((p) => p.seat === viewer.seat) : undefined;
  const window = view.window;

  const act = async (cmd: SampleCmd) => {
    setBusy(true);
    setError(null);
    const r = await send(cmd);
    setBusy(false);
    if (!r.ok) setError(t(r.messageKey));
  };

  let prompt: string;
  if (view.done) prompt = t('sample.prompt.over');
  else if (mode === 'replay') prompt = t('sample.prompt.replay');
  else if (window) {
    const card = window.card;
    if (queued) prompt = t('sample.prompt.respond.sent');
    else if (mine) prompt = t('sample.prompt.respond', { name: name(window.actor), card });
    else prompt = t('sample.prompt.respond.wait', { card });
  } else if (mine) prompt = t('sample.prompt.main');
  else prompt = t('sample.prompt.main.other', { name: name(view.turn) });

  const line = (e: SampleEvent): string => {
    switch (e.t) {
      case 'played': return t('sample.log.played', { name: name(e.seat), card: e.card });
      case 'blocked': return t('sample.log.blocked', { name: name(e.seat), actor: name(e.actor), card: e.card });
      case 'scored': return t('sample.log.scored', { name: name(e.seat), points: e.points });
      case 'drew': return t('sample.log.drew', { name: name(e.seat) });
      case 'turn': return t('sample.log.turn', { name: name(e.seat) });
      case 'ended': return t('sample.log.ended');
    }
  };

  const canPlay = (card: string) => legal.some((c) => c.t === 'play' && c.card === card);
  const blockFor = (card: string) => legal.find((c) => c.t === 'block' && c.card === card);
  const hand = view.hands && viewer.kind === 'omniscient' ? null : view.hand;
  const interactive = mode === 'live' && !!mine && !queued && !busy;

  return (
    <div className="sm-table">
      <p className="sm-summary">
        {t(`sample.ruleset.${view.ruleset}`)}・{t('sample.label.deck')} {view.deckCount}・{t('sample.label.discard')} {view.discard.length}
      </p>

      <ul className="sm-seats">
        {view.scores.map((score, seat) => (
          <li key={seat} className={`sm-seat${seat === view.turn && !view.done ? ' is-turn' : ''}`}>
            <span className="sm-seat__name">{name(seat)}</span>
            <span className="sm-seat__score">{t('sample.label.score')} {score}</span>
            <span className="sm-seat__cards">{t('sample.label.cards', { n: view.handCounts[seat] ?? 0 })}</span>
            {view.hands && <span className="sm-seat__open">{view.hands[seat]!.join(' ')}</span>}
            <SeatTimer deadline={deadlines[seat]} bank={banks[seat]} bankTotal={timeBankMs} serverNow={serverNow} />
          </li>
        ))}
      </ul>

      <div className="sm-center" aria-live="polite">
        <span className="sm-discard">{view.discard.slice(-6).join(' ')}</span>
        {window && <span className="sm-window">{window.card}</span>}
      </div>

      <p className="sm-prompt" role="status">{prompt}</p>
      {error && <p className="sm-error" role="alert">{error}</p>}

      {hand && (
        <div className="sm-hand" aria-label={t('sample.label.hand')}>
          {hand.map((card) => {
            const block = window ? blockFor(card) : undefined;
            const playable = window ? !!block : canPlay(card);
            return (
              <button
                key={card}
                type="button"
                className={`sm-card${playable ? ' is-legal' : ''}`}
                disabled={!interactive || !playable}
                aria-label={window ? t('sample.action.block', { card }) : card}
                onClick={() => void act(block ?? { t: 'play', card })}
              >
                {valueOf(card)}
              </button>
            );
          })}
        </div>
      )}

      <div className="sm-actions">
        {legal.some((c) => c.t === 'pass') && (
          <button type="button" className="uk-btn uk-btn--secondary uk-btn--md" disabled={!interactive} onClick={() => void act({ t: 'pass' })}>
            {t('sample.action.pass')}
          </button>
        )}
        {legal.some((c) => c.t === 'end') && (
          <button type="button" className="uk-btn uk-btn--primary uk-btn--md" disabled={!interactive} onClick={() => void act({ t: 'end' })}>
            {t('sample.action.end')}
          </button>
        )}
      </div>

      <section className="sm-log">
        <h3>{t('sample.label.log')}</h3>
        <ol className="sm-log__list">
          {log.map((e, i) => (
            <li key={i}>{line(e)}</li>
          ))}
        </ol>
      </section>
    </div>
  );
}
