import {
  ActionBar,
  CardHand,
  EventLog,
  PlayingCard,
  SeatStrip,
  TableCenter,
  useEventLog,
} from '@platform/card-game-kit/ui';
import { Button, type TableProps } from '@platform/ui-kit';
import type { CardGameCmd, CardGameEvent, CardGameView } from '{{GAME_PKG}}/rules';
import { useState } from 'react';

type Props = TableProps<CardGameView, CardGameCmd, CardGameEvent>;

export function CardGameTable(props: Props) {
  const {
    view,
    viewer,
    legal,
    pending,
    deadlines,
    banks,
    timeBankMs,
    seats,
    t,
    send,
    serverNow,
    mode,
    events,
    eventSeq,
    locale,
  } = props;

  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const log = useEventLog(events, eventSeq, mode);

  const name = (seat: number) => seats.find((s) => s.seat === seat)?.name ?? `#${seat + 1}`;
  const isMyTurn =
    viewer.kind === 'seat' &&
    pending.some((p) => p.seat === viewer.seat) &&
    legal.length > 0;
  const selectedCard = selected[0];
  const canPlay = isMyTurn && !!selectedCard && legal.some((c) => c.card === selectedCard);

  const playSelected = async () => {
    if (!selectedCard) return;
    setBusy(true);
    setError(null);
    const res = await send({ t: 'play', card: selectedCard });
    setBusy(false);
    if (!res.ok) {
      setError(t(res.messageKey));
      return;
    }
    setSelected([]);
  };

  return (
    <div className="{{CSS_PREFIX}}-table">
      <SeatStrip
        seats={seats.map((s) => ({
          seat: s.seat,
          name: s.name,
          cardCount: view.zones.handCounts[s.seat] ?? 0,
          score: view.scores[s.seat] ?? 0,
          isTurn: !view.done && view.turn === s.seat,
          isDealer: view.leader === s.seat,
          isViewer: viewer.kind === 'seat' && viewer.seat === s.seat,
          bot: s.bot,
          connected: s.connected,
          deadline: deadlines[s.seat],
          bank: banks[s.seat],
          bankTotal: timeBankMs,
          serverNow,
        }))}
      />

      <TableCenter
        label={`${t('{{GAME_ID}}.label.round')} ${view.round}`}
        deckCount={view.zones.deckCount}
        deckLabel={t('{{GAME_ID}}.label.deck')}
        status={`${t('{{GAME_ID}}.label.round')} ${view.round} · ${t('{{GAME_ID}}.label.discard')} ${view.zones.discard.length}`}
        error={error}
      >
        <div className="{{CSS_PREFIX}}-plays">
          {view.tablePlays.map((p) => (
            <div key={`${p.seat}-${p.card}`} className="{{CSS_PREFIX}}-play-item">
              <PlayingCard card={p.card} size="sm" />
              <span>{name(p.seat)}</span>
            </div>
          ))}
        </div>
      </TableCenter>

      {viewer.kind === 'seat' && view.zones.hand && (
        <>
          <CardHand
            cards={view.zones.hand}
            mode="single"
            selected={selected}
            onChange={setSelected}
            disabled={!isMyTurn || busy}
            locale={locale}
            label={t('{{GAME_ID}}.label.hand')}
          />
          <ActionBar>
            <Button
              variant="primary"
              disabled={!canPlay || busy}
              onClick={playSelected}
            >
              {t('{{GAME_ID}}.action.play')}
            </Button>
          </ActionBar>
        </>
      )}

      <EventLog
        title={t('{{GAME_ID}}.label.log')}
        events={log}
        emptyLabel={t('{{GAME_ID}}.label.emptyLog')}
        renderEvent={(ev) =>
          ev.t === 'played'
            ? `${name(ev.seat)} ${t('{{GAME_ID}}.event.played')} ${ev.card}`
            : ev.t === 'roundWon'
              ? `${name(ev.winner)} ${t('{{GAME_ID}}.event.roundWon')} (${ev.round})`
              : t('{{GAME_ID}}.event.ended')
        }
      />
    </div>
  );
}
