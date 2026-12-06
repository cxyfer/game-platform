import { parseCardId, sortCards, type CardId } from '@platform/card-game-kit';
import {
  ActionBar,
  CardHand,
  EventLog,
  PlayingCard,
  SeatStrip,
  TableCenter,
  useEventLog,
  type ActionBarItem,
  type SeatBadgeProps,
} from '@platform/card-game-kit/ui';
import { Badge, type TableProps } from '@platform/ui-kit';
import {
  CLUB_THREE,
  SEAT_COUNT,
  canBeatCombo,
  classifyCombo,
  isMonsterCombo,
  type BigTwoCmd,
  type BigTwoEvent,
  type BigTwoView,
} from '@big-two/rules';
import { useEffect, useMemo, useState, type ReactElement } from 'react';

type Props = TableProps<BigTwoView, BigTwoCmd, BigTwoEvent>;

const SUIT_SYMBOL: Record<string, string> = {
  C: '♣',
  D: '♦',
  H: '♥',
  S: '♠',
};

function formatCardShort(card: CardId): string {
  const p = parseCardId(card);
  if (!p.suit || !p.rank) return card;
  return `${SUIT_SYMBOL[p.suit] ?? p.suit}${p.rank}`;
}

export function BigTwoTable(props: Props): ReactElement {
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
    queued,
    locale,
  } = props;

  const log = useEventLog(events, eventSeq, mode, 80);
  const [selected, setSelected] = useState<CardId[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // 手牌變動或回合結束時自動移除已不在手牌中的選取項目
  useEffect(() => {
    if (!view.hand) {
      setSelected((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const handSet = new Set(view.hand);
    setSelected((prev) => {
      const next = prev.filter((c) => handSet.has(c));
      return next.length === prev.length ? prev : next;
    });
  }, [view.hand]);

  const nameOf = (seat: number) => seats.find((s) => s.seat === seat)?.name ?? `#${seat + 1}`;
  const mine = viewer.kind === 'seat' ? pending.find((p) => p.seat === viewer.seat) : undefined;
  const interactive = mode === 'live' && Boolean(mine) && !queued && !busy && !view.done;

  const sortedSelected = useMemo(
    () =>
      selected.length > 0
        ? sortCards(selected, { rankOrder: 'bigTwo', suitOrder: view.options.suitOrder })
        : [],
    [selected, view.options.suitOrder],
  );

  const selectedCombo = useMemo(
    () => (sortedSelected.length > 0 ? classifyCombo(sortedSelected, view.options.suitOrder) : null),
    [sortedSelected, view.options.suitOrder],
  );

  const legalPlayMap = useMemo(() => {
    const map = new Map<string, Extract<BigTwoCmd, { t: 'play' }>>();
    for (const cmd of legal) {
      if (cmd.t === 'play') {
        const key = sortCards(cmd.cards, {
          rankOrder: 'bigTwo',
          suitOrder: view.options.suitOrder,
        }).join(',');
        map.set(key, cmd);
      }
    }
    return map;
  }, [legal, view.options.suitOrder]);

  const matchedPlayCmd = useMemo(() => {
    if (sortedSelected.length === 0) return null;
    return legalPlayMap.get(sortedSelected.join(',')) ?? null;
  }, [legalPlayMap, sortedSelected]);

  const canPass = useMemo(() => legal.some((c) => c.t === 'pass'), [legal]);

  const act = async (cmd: BigTwoCmd) => {
    setBusy(true);
    setError(null);
    const res = await send(cmd);
    setBusy(false);
    if (res.ok) {
      setSelected([]);
    } else {
      setError(t(res.messageKey));
    }
  };

  let prompt: string;
  if (view.done && view.winnerSeat !== null) {
    prompt = t('big-two.prompt.over', { name: nameOf(view.winnerSeat) });
  } else if (mode === 'replay') {
    prompt = t('big-two.prompt.replay');
  } else if (mine) {
    if (view.currentCombo === null) {
      prompt =
        view.isOpeningPlay && view.options.mustStartClubThree
          ? t('big-two.prompt.lead.c3')
          : t('big-two.prompt.lead');
    } else {
      prompt = t('big-two.prompt.follow');
    }
  } else {
    prompt = t('big-two.prompt.other', { name: nameOf(view.turnSeat) });
  }

  const passedSet = new Set(view.passedSeats);
  const seatBadges: SeatBadgeProps[] = Array.from({ length: SEAT_COUNT }, (_, seat) => {
    const info = seats.find((s) => s.seat === seat);
    const isViewerSeat = viewer.kind === 'seat' && viewer.seat === seat;
    const isPassed = passedSet.has(seat);
    const cardCount = view.handCounts[seat] ?? 0;
    const score = view.done ? (view.scores[seat] ?? 0) : undefined;
    return {
      seat,
      name: info?.name ?? `#${seat + 1}`,
      cardCount,
      score: score !== undefined ? (score > 0 ? `+${score}` : String(score)) : undefined,
      isTurn: !view.done && seat === view.turnSeat,
      isDealer: seat === view.leadSeat,
      isViewer: isViewerSeat,
      bot: info?.bot ?? null,
      connected: info?.connected ?? true,
      autopilot: info?.autopilot ?? false,
      faceDownPreviewCount: !isViewerSeat && !view.hands ? Math.min(cardCount, 5) : 0,
      badges: isPassed ? <Badge tone="neutral">{t('big-two.label.passed')}</Badge> : undefined,
      deadline: deadlines[seat],
      bank: banks[seat],
      bankTotal: timeBankMs,
      serverNow,
    };
  });

  const selectionStatus = useMemo(() => {
    if (sortedSelected.length === 0) return null;
    if (!selectedCombo) {
      return { tone: 'danger' as const, text: t('big-two.combo.invalid') };
    }
    if (view.isOpeningPlay && view.options.mustStartClubThree && !selectedCombo.cards.includes(CLUB_THREE)) {
      return { tone: 'amber' as const, text: t('big-two.err.must-include-c3') };
    }
    if (view.currentCombo && !canBeatCombo(selectedCombo, view.currentCombo, view.options.suitOrder)) {
      return { tone: 'amber' as const, text: t('big-two.combo.weak') };
    }
    const kindLabel = t(`big-two.combo.${selectedCombo.kind}`);
    const monsterTag = isMonsterCombo(selectedCombo) ? ` · ${t('big-two.combo.monster')}` : '';
    return { tone: 'brass' as const, text: `${kindLabel}${monsterTag}` };
  }, [selectedCombo, sortedSelected.length, t, view.currentCombo, view.isOpeningPlay, view.options.mustStartClubThree, view.options.suitOrder]);

  const actions: ActionBarItem[] = [];
  if (view.hand !== null) {
    actions.push({
      id: 'play',
      label:
        sortedSelected.length > 0
          ? `${t('big-two.action.play')} (${sortedSelected.length})`
          : t('big-two.action.play'),
      variant: 'primary',
      disabled: !interactive || !matchedPlayCmd,
      busy,
      onClick: () => {
        if (matchedPlayCmd) void act(matchedPlayCmd);
      },
    });
    if (sortedSelected.length > 0) {
      actions.push({
        id: 'clear',
        label: t('big-two.action.clear'),
        variant: 'ghost',
        disabled: !interactive,
        onClick: () => setSelected([]),
      });
    }
    if (canPass) {
      actions.push({
        id: 'pass',
        label: t('big-two.action.pass'),
        variant: 'secondary',
        disabled: !interactive,
        busy,
        onClick: () => void act({ t: 'pass' }),
      });
    }
  }

  const renderEvent = (ev: BigTwoEvent): string => {
    switch (ev.t) {
      case 'played':
        return t('big-two.log.played', {
          name: nameOf(ev.seat),
          combo: t(`big-two.combo.${ev.comboKind}`),
          cards: ev.cards.map(formatCardShort).join(' '),
        });
      case 'passed':
        return t('big-two.log.passed', { name: nameOf(ev.seat) });
      case 'trickCleared':
        return t('big-two.log.trickCleared', { name: nameOf(ev.leadSeat) });
      case 'ended':
        return t('big-two.log.ended', { name: nameOf(ev.winner) });
    }
  };

  return (
    <div className="b2-table">
      <div className="b2-meta">
        <span className="b2-meta__item">{t('big-two.ruleset.classic')}</span>
        <span className="b2-meta__item">
          {t('big-two.label.suitOrder')}：{t(`big-two.opt.suitOrder.${view.options.suitOrder}`)}
        </span>
        <span className="b2-meta__item">
          {t('big-two.label.c3Rule')}：
          {t(view.options.mustStartClubThree ? 'big-two.label.c3Rule.on' : 'big-two.label.c3Rule.off')}
        </span>
      </div>

      <SeatStrip seats={seatBadges} className="b2-seats" />

      <TableCenter
        label={t('big-two.label.table')}
        status={prompt}
        error={error}
        className="b2-center"
      >
        {view.currentCombo ? (
          <div className="b2-combo">
            <div className="b2-combo__header">
              <Badge tone={isMonsterCombo(view.currentCombo) ? 'danger' : 'brass'}>
                {t(`big-two.combo.${view.currentCombo.kind}`)}
              </Badge>
              {isMonsterCombo(view.currentCombo) && (
                <Badge tone="danger">{t('big-two.combo.monster')}</Badge>
              )}
              {view.lastPlaySeat !== null && (
                <span className="b2-combo__owner">
                  {t('big-two.label.lastPlay', { name: nameOf(view.lastPlaySeat) })}
                </span>
              )}
            </div>
            <div className="b2-combo__cards">
              {view.currentCombo.cards.map((card) => (
                <PlayingCard key={card} card={card} size="md" />
              ))}
            </div>
          </div>
        ) : (
          <div className="b2-free-lead">
            <Badge tone="tide">{t('big-two.label.freeLead')}</Badge>
          </div>
        )}
      </TableCenter>

      {view.hands && (
        <section className="b2-open-hands" aria-label={t('big-two.label.openHands')}>
          <h3 className="b2-open-hands__title">{t('big-two.label.openHands')}</h3>
          <div className="b2-open-hands__grid">
            {view.hands.map((seatCards, seat) => (
              <div key={seat} className="b2-open-hands__seat">
                <span className="b2-open-hands__name">
                  {nameOf(seat)} ({seatCards.length})
                </span>
                <div className="b2-open-hands__cards">
                  {seatCards.map((card) => (
                    <PlayingCard key={card} card={card} size="sm" />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {view.hand !== null && (
        <section className="b2-hand-area" aria-label={t('big-two.label.hand')}>
          <div className="b2-hand-area__header">
            <span className="b2-hand-area__label">
              {t('big-two.label.hand')} ({view.hand.length})
            </span>
            {sortedSelected.length > 0 && (
              <span className="b2-hand-area__selected">
                {t('big-two.label.selected', { n: sortedSelected.length })}
              </span>
            )}
            {selectionStatus && <Badge tone={selectionStatus.tone}>{selectionStatus.text}</Badge>}
          </div>

          <CardHand
            cards={view.hand}
            mode="multi"
            selected={selected}
            onChange={setSelected}
            disabled={!interactive}
            size="md"
            locale={locale}
            label={t('big-two.label.hand')}
            className="b2-hand"
          />

          <ActionBar
            actions={actions}
            label={t('big-two.label.controls')}
            className="b2-actions"
          />
        </section>
      )}

      <EventLog
        title={t('big-two.label.log')}
        events={log}
        renderEvent={renderEvent}
        emptyLabel={t('big-two.label.logEmpty')}
        className="b2-log"
      />
    </div>
  );
}
