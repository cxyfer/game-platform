import {
  CONTRACT_LEVELS,
  TRUMP_SUITS,
  computeTargetTricks,
  teamOf,
  type ContractLevel,
  type MiniBridgeCmd,
  type MiniBridgeEvent,
  type MiniBridgeView,
  type TrumpSuit,
} from '@mini-bridge/rules';
import {
  CardHand,
  EventLog,
  PlayingCard,
  SeatStrip,
  TableCenter,
  useEventLog,
  type SeatBadgeProps,
} from '@platform/card-game-kit/ui';
import { Badge, Button, type TableProps } from '@platform/ui-kit';
import { useState } from 'react';
import { formatContractLabel } from './format';

type Props = TableProps<MiniBridgeView, MiniBridgeCmd, MiniBridgeEvent>;

export function MiniBridgeTable(props: Props) {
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
  } = props;

  const log = useEventLog(events, eventSeq, mode);
  const [selectedTrump, setSelectedTrump] = useState<TrumpSuit>('NT');
  const [selectedLevel, setSelectedLevel] = useState<ContractLevel>('part');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const name = (seat: number) => seats.find((s) => s.seat === seat)?.name ?? `#${seat + 1}`;
  const mine = viewer.kind === 'seat' ? pending.find((p) => p.seat === viewer.seat) : undefined;
  const interactive = mode === 'live' && !!mine && !queued && !busy;

  const act = async (cmd: MiniBridgeCmd) => {
    setBusy(true);
    setError(null);
    const res = await send(cmd);
    setBusy(false);
    if (!res.ok) setError(t(res.messageKey));
  };

  let statusPrompt: string;
  if (view.done) {
    statusPrompt = t('mini-bridge.prompt.over');
  } else if (mode === 'replay') {
    statusPrompt = t('mini-bridge.prompt.replay');
  } else if (view.phase === 'contract') {
    statusPrompt =
      viewer.kind === 'seat' && viewer.seat === view.declarer && mine
        ? t('mini-bridge.prompt.contractMine')
        : t('mini-bridge.prompt.contractOther', { name: name(view.declarer) });
  } else if (view.turnSeat === view.dummy) {
    statusPrompt =
      viewer.kind === 'seat' && viewer.seat === view.declarer && mine
        ? t('mini-bridge.prompt.playDummy')
        : t('mini-bridge.prompt.playDummyOther', {
            declarer: name(view.declarer),
            dummy: name(view.dummy),
          });
  } else {
    statusPrompt =
      mine && viewer.kind === 'seat' && viewer.seat === view.turnSeat
        ? t('mini-bridge.prompt.playMine')
        : t('mini-bridge.prompt.playOther', { name: name(view.turnSeat) });
  }

  const legalPlayCards = new Set(
    legal.filter((c): c is { t: 'play'; card: string } => c.t === 'play').map((c) => c.card),
  );

  const isDeclarerContractTurn =
    interactive &&
    view.phase === 'contract' &&
    viewer.kind === 'seat' &&
    viewer.seat === view.declarer;

  const isDummyTurnForDeclarer =
    interactive &&
    view.phase === 'play' &&
    view.turnSeat === view.dummy &&
    viewer.kind === 'seat' &&
    viewer.seat === view.declarer;

  const isOwnPlayTurn =
    interactive &&
    view.phase === 'play' &&
    viewer.kind === 'seat' &&
    viewer.seat === view.turnSeat &&
    viewer.seat !== view.dummy;

  const revealedDummyHand = view.dummyRevealed ? (view.revealedHands[view.dummy] ?? []) : null;
  const dummyDisabledCards =
    isDummyTurnForDeclarer && revealedDummyHand
      ? revealedDummyHand.filter((card) => !legalPlayCards.has(card))
      : undefined;

  const ownHand = view.hand;
  const ownDisabledCards =
    isOwnPlayTurn && ownHand
      ? ownHand.filter((card) => !legalPlayCards.has(card))
      : undefined;

  const seatBadges: SeatBadgeProps[] = [0, 1, 2, 3].map((seat) => {
    const info = seats.find((s) => s.seat === seat);
    const team = teamOf(seat);
    const isTurn = !view.done && (view.phase === 'contract' ? seat === view.declarer : seat === view.turnSeat);
    return {
      seat,
      name: name(seat),
      cardCount: view.handCounts[seat] ?? 0,
      score: t('mini-bridge.label.hcp', { n: view.hcp[seat] }),
      isTurn,
      isDealer: seat === view.declarer,
      isViewer: viewer.kind === 'seat' && viewer.seat === seat,
      bot: info?.bot ?? null,
      connected: info?.connected ?? true,
      autopilot: info?.autopilot ?? false,
      deadline: deadlines[seat],
      bank: banks[seat],
      bankTotal: timeBankMs,
      serverNow,
      badges: (
        <>
          <Badge tone={team === view.declaringTeam ? 'brass' : 'neutral'}>{team.toUpperCase()}</Badge>
          {seat === view.declarer && <Badge tone="ok">{t('mini-bridge.role.declarer')}</Badge>}
          {seat === view.dummy && <Badge tone="tide">{t('mini-bridge.role.dummy')}</Badge>}
        </>
      ),
    };
  });

  const contractBadgeText = view.contract
    ? `${formatContractLabel(view.contract.trump, view.contract.targetTricks)} (${t('mini-bridge.label.targetTricks', { n: view.contract.targetTricks })})`
    : t('mini-bridge.label.contractPending');

  const renderEvent = (ev: MiniBridgeEvent) => {
    switch (ev.t) {
      case 'declared':
        return t('mini-bridge.log.declared', {
          name: name(ev.seat),
          contract: formatContractLabel(ev.trump, ev.targetTricks),
          target: ev.targetTricks,
          leader: name(ev.openingLeader),
        });
      case 'played':
        return ev.actor !== ev.seat
          ? t('mini-bridge.log.playedDummy', {
              actor: name(ev.actor),
              name: name(ev.seat),
              card: ev.card,
            })
          : t('mini-bridge.log.played', { name: name(ev.seat), card: ev.card });
      case 'dummy-revealed':
        return t('mini-bridge.log.dummyRevealed', { name: name(ev.dummy) });
      case 'trick-won':
        return t('mini-bridge.log.trickWon', {
          n: ev.trickNumber + 1,
          name: name(ev.winner),
          team: ev.winnerTeam.toUpperCase(),
        });
      case 'ended':
        return t('mini-bridge.log.ended', {
          ns: ev.tricksWon.ns,
          ew: ev.tricksWon.ew,
          target: ev.targetTricks,
        });
    }
  };

  const targetTricksPreview = computeTargetTricks(selectedTrump, selectedLevel);
  const canConfirmDeclare = legal.some(
    (c) => c.t === 'declare' && c.trump === selectedTrump && c.level === selectedLevel,
  );

  return (
    <div className="mb-table">
      <header className="mb-banner">
        <div className="mb-banner__group">
          <Badge tone="brass">{t('mini-bridge.label.contract')}: {contractBadgeText}</Badge>
          <span className="mb-banner__hcp">
            {t('mini-bridge.label.teamHcp', { ns: view.teamHcp.ns, ew: view.teamHcp.ew })}
          </span>
        </div>
        <div className="mb-banner__tricks" aria-label={t('mini-bridge.label.tricks')}>
          <span className={`mb-trick-pill${view.declaringTeam === 'ns' ? ' is-declaring' : ''}`}>
            NS {view.tricksWon.ns}
          </span>
          <span className={`mb-trick-pill${view.declaringTeam === 'ew' ? ' is-declaring' : ''}`}>
            EW {view.tricksWon.ew}
          </span>
          <span className="mb-banner__progress">
            {t('mini-bridge.label.trickProgress', { n: Math.min(view.trickNumber + 1, 13) })}
          </span>
        </div>
      </header>

      <SeatStrip seats={seatBadges} />

      <TableCenter status={statusPrompt} error={error}>
        {view.phase === 'play' && view.currentTrick && (
          <div className="mb-trick-area">
            {view.currentTrick.plays.map((p) => (
              <div key={`${p.seat}-${p.card}`} className="mb-trick-card">
                <PlayingCard card={p.card} size="md" />
                <span className="mb-trick-card__seat">{name(p.seat)}</span>
              </div>
            ))}
          </div>
        )}
        {view.lastTrick && (
          <p className="mb-last-trick">
            {t('mini-bridge.label.lastTrick', { winner: name(view.lastTrick.winner) })}
          </p>
        )}
      </TableCenter>

      {isDeclarerContractTurn && (
        <section className="mb-contract-panel" aria-label={t('mini-bridge.contract.title')}>
          <h3 className="mb-contract-panel__title">{t('mini-bridge.contract.title')}</h3>
          <div className="mb-contract-panel__row">
            <span className="mb-contract-panel__label">{t('mini-bridge.contract.trumpLabel')}</span>
            <div className="mb-contract-panel__choices" role="radiogroup" aria-label={t('mini-bridge.contract.trumpLabel')}>
              {TRUMP_SUITS.map((suit) => (
                <button
                  key={suit}
                  type="button"
                  role="radio"
                  aria-checked={selectedTrump === suit}
                  className={`mb-choice-btn${selectedTrump === suit ? ' is-selected' : ''}`}
                  onClick={() => setSelectedTrump(suit)}
                >
                  {t(`mini-bridge.contract.suit.${suit}`)}
                </button>
              ))}
            </div>
          </div>
          <div className="mb-contract-panel__row">
            <span className="mb-contract-panel__label">{t('mini-bridge.contract.levelLabel')}</span>
            <div className="mb-contract-panel__choices" role="radiogroup" aria-label={t('mini-bridge.contract.levelLabel')}>
              {CONTRACT_LEVELS.map((lv) => {
                const tricks = computeTargetTricks(selectedTrump, lv);
                return (
                  <button
                    key={lv}
                    type="button"
                    role="radio"
                    aria-checked={selectedLevel === lv}
                    className={`mb-choice-btn${selectedLevel === lv ? ' is-selected' : ''}`}
                    onClick={() => setSelectedLevel(lv)}
                  >
                    {t(`mini-bridge.contract.level.${lv}`, { n: tricks })}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="mb-contract-panel__actions">
            <Button
              variant="primary"
              disabled={!canConfirmDeclare || busy}
              onClick={() => void act({ t: 'declare', trump: selectedTrump, level: selectedLevel })}
            >
              {t('mini-bridge.contract.confirm', { n: targetTricksPreview })}
            </Button>
          </div>
        </section>
      )}

      {revealedDummyHand && (
        <section
          className={`mb-dummy-zone${isDummyTurnForDeclarer ? ' is-active' : ''}`}
          aria-label={t('mini-bridge.label.dummyHand', { name: name(view.dummy) })}
        >
          <div className="mb-zone-head">
            <h3>{t('mini-bridge.label.dummyHand', { name: name(view.dummy) })}</h3>
            {viewer.kind === 'seat' && viewer.seat === view.dummy && (
              <span className="mb-zone-note">{t('mini-bridge.label.yourDummyNote')}</span>
            )}
          </div>
          <CardHand
            cards={revealedDummyHand}
            mode="single"
            disabled={!isDummyTurnForDeclarer}
            disabledCards={dummyDisabledCards}
            label={t('mini-bridge.label.dummyHand', { name: name(view.dummy) })}
            onCardClick={
              isDummyTurnForDeclarer
                ? (card) => {
                    void act({ t: 'play', card });
                  }
                : undefined
            }
          />
        </section>
      )}

      {!view.dummyRevealed && (viewer.kind !== 'seat' || viewer.seat !== view.dummy) && (
        <section className="mb-dummy-zone mb-dummy-zone--hidden" aria-label={t('mini-bridge.label.dummyHidden')}>
          <div className="mb-zone-head">
            <h3>{t('mini-bridge.label.dummyHidden')}</h3>
          </div>
          <CardHand
            cards={[]}
            faceDownCount={view.handCounts[view.dummy] ?? 0}
            label={t('mini-bridge.label.dummyHidden')}
          />
        </section>
      )}

      {ownHand && !(view.dummyRevealed && viewer.kind === 'seat' && viewer.seat === view.dummy) && (
        <section className="mb-own-zone" aria-label={t('mini-bridge.label.yourHand')}>
          <div className="mb-zone-head">
            <h3>{t('mini-bridge.label.yourHand')}</h3>
            {viewer.kind === 'seat' && viewer.seat === view.dummy && (
              <span className="mb-zone-note">{t('mini-bridge.label.yourDummyNote')}</span>
            )}
          </div>
          <CardHand
            cards={ownHand}
            mode="single"
            disabled={!isOwnPlayTurn}
            disabledCards={ownDisabledCards}
            label={t('mini-bridge.label.yourHand')}
            onCardClick={
              isOwnPlayTurn
                ? (card) => {
                    void act({ t: 'play', card });
                  }
                : undefined
            }
          />
        </section>
      )}

      {viewer.kind === 'omniscient' && view.hands && (
        <section className="mb-omniscient" aria-label={t('mini-bridge.label.omniscientHands')}>
          <h3>{t('mini-bridge.label.omniscientHands')}</h3>
          <div className="mb-omniscient__grid">
            {view.hands.map((h, seat) => (
              <div key={seat} className="mb-omniscient__seat">
                <span className="mb-omniscient__name">{name(seat)}</span>
                <CardHand cards={h} size="sm" disabled label={name(seat)} />
              </div>
            ))}
          </div>
        </section>
      )}

      <EventLog title={t('mini-bridge.label.log')} events={log} renderEvent={renderEvent} />
    </div>
  );
}
