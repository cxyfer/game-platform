import {
  computeSeatWaits,
  type MahjongCmd,
  type MahjongEvent,
  type MahjongView,
  type MeldEntry,
} from '@mahjong/rules';
import { nextDoraFace, type MahjongTileId } from '@platform/card-game-kit';
import {
  ActionBar,
  CardHand,
  EventLog,
  MahjongTileView,
  SeatStrip,
  TableCenter,
  useEventLog,
  type ActionBarItem,
  type SeatBadgeProps,
} from '@platform/card-game-kit/ui';
import { Badge, type Locale, type TableProps } from '@platform/ui-kit';
import { useEffect, useState } from 'react';
import { formatMahjongTile, formatWind } from './format';

type Props = TableProps<MahjongView, MahjongCmd, MahjongEvent>;

function renderMeld(meld: MeldEntry, idx: number, locale: Locale, closedLabel: string) {
  const isClosed = meld.kind === 'closedKong';
  return (
    <div key={idx} className="mj-meld">
      {meld.tiles.map((tile, tIdx) => {
        const hideSide = isClosed && (tIdx === 0 || tIdx === meld.tiles.length - 1);
        const rotated = !isClosed && tile === meld.claimedTile;
        return (
          <MahjongTileView
            key={tile}
            tile={tile}
            faceDown={hideSide}
            size="sm"
            locale={locale}
            rotated={rotated}
          />
        );
      })}
      {isClosed && (
        <span className="mj-meld__tag" title={closedLabel}>
          {closedLabel}
        </span>
      )}
    </div>
  );
}

export function MahjongTable(props: Props) {
  const {
    view,
    viewer,
    legal,
    pending,
    deadlines,
    banks,
    timeBankMs,
    seats,
    locale,
    t,
    serverNow,
    send,
    mode,
    events,
    eventSeq,
    queued,
  } = props;

  const log = useEventLog(events, eventSeq, mode);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [riichiArmed, setRiichiArmed] = useState(false);

  const name = (seat: number) => seats.find((s) => s.seat === seat)?.name ?? `#${seat + 1}`;
  const mine = viewer.kind === 'seat' ? pending.find((p) => p.seat === viewer.seat) : undefined;
  const interactive = mode === 'live' && !!mine && !queued && !busy;

  const riichiCmds = legal.filter((c): c is Extract<MahjongCmd, { t: 'riichi' }> => c.t === 'riichi');
  useEffect(() => {
    if (riichiCmds.length === 0 || !interactive) {
      setRiichiArmed(false);
    }
  }, [riichiCmds.length, interactive]);

  const act = async (cmd: MahjongCmd) => {
    setBusy(true);
    setError(null);
    const res = await send(cmd);
    setBusy(false);
    if (!res.ok) setError(t(res.messageKey));
    else setRiichiArmed(false);
  };

  let prompt: string;
  if (view.done) {
    prompt = t('mahjong.prompt.over');
  } else if (mode === 'replay') {
    prompt = t('mahjong.prompt.replay');
  } else if (view.window) {
    const actorName = name(view.window.discarder);
    const tileLabel = formatMahjongTile(view.window.tile, locale);
    if (queued) prompt = t('mahjong.prompt.respond.sent');
    else if (mine) prompt = t('mahjong.prompt.respond', { name: actorName, tile: tileLabel });
    else prompt = t('mahjong.prompt.respond.wait', { name: actorName, tile: tileLabel });
  } else if (mine) {
    if (riichiArmed) prompt = t('mahjong.prompt.main.riichi');
    else if (viewer.kind === 'seat' && view.riichi[viewer.seat]) prompt = t('mahjong.prompt.main.locked');
    else prompt = t('mahjong.prompt.main');
  } else {
    prompt = t('mahjong.prompt.main.other', { name: name(view.turn) });
  }

  const line = (ev: MahjongEvent): string => {
    switch (ev.t) {
      case 'drew':
        return ev.isKongReplacement
          ? t('mahjong.log.drewKong', { name: name(ev.seat) })
          : t('mahjong.log.drew', { name: name(ev.seat) });
      case 'discarded':
        return ev.riichi
          ? t('mahjong.log.discardedRiichi', { name: name(ev.seat), tile: formatMahjongTile(ev.tile, locale) })
          : t('mahjong.log.discarded', { name: name(ev.seat), tile: formatMahjongTile(ev.tile, locale) });
      case 'claimed':
        return t('mahjong.log.claimed', {
          name: name(ev.seat),
          from: name(ev.fromSeat),
          kind: t(`mahjong.log.kind.${ev.kind}`),
          tile: formatMahjongTile(ev.claimedTile, locale),
        });
      case 'kong':
        return t('mahjong.log.kong', {
          name: name(ev.seat),
          kind: t(`mahjong.log.kind.${ev.kind}`),
          tile: formatMahjongTile(ev.tiles[0]!, locale),
        });
      case 'riichi':
        return t('mahjong.log.riichi', { name: name(ev.seat) });
      case 'won': {
        const unit = t(`mahjong.label.unit.${ev.unitKind}`);
        return ev.fromSeat === null
          ? t('mahjong.log.wonTsumo', {
              name: name(ev.seat),
              tile: formatMahjongTile(ev.winTile, locale),
              units: ev.totalUnits,
              unit,
            })
          : t('mahjong.log.wonRon', {
              name: name(ev.seat),
              from: name(ev.fromSeat),
              tile: formatMahjongTile(ev.winTile, locale),
              units: ev.totalUnits,
              unit,
            });
      }
      case 'drawGame':
        return t('mahjong.log.drawGame');
    }
  };

  const seatBadges: SeatBadgeProps[] = view.scores.map((score, seat) => {
    const seatMeta = seats.find((s) => s.seat === seat);
    const wind = view.seatWinds[seat]!;
    const isSeatRiichi = view.riichi[seat];
    return {
      seat,
      name: name(seat),
      cardCount: view.handCounts[seat] ?? 0,
      score,
      isDealer: seat === view.dealer,
      isTurn: !view.done && !view.window && seat === view.turn,
      isViewer: viewer.kind === 'seat' && viewer.seat === seat,
      bot: seatMeta?.bot ?? null,
      connected: seatMeta?.connected ?? true,
      autopilot: seatMeta?.autopilot ?? false,
      badges: (
        <>
          <Badge tone="neutral">{formatWind(wind, locale)}</Badge>
          {isSeatRiichi && <Badge tone="amber">{t('mahjong.label.riichi')}</Badge>}
        </>
      ),
      faceDownKind: 'mahjong',
      faceDownPreviewCount:
        viewer.kind === 'seat' && viewer.seat === seat ? 0 : Math.min(view.handCounts[seat] ?? 0, 4),
      deadline: deadlines[seat],
      bank: banks[seat],
      bankTotal: timeBankMs,
      serverNow,
    };
  });

  const viewerHand = viewer.kind === 'seat' ? view.hand ?? [] : [];
  const viewerSeat = viewer.kind === 'seat' ? viewer.seat : null;
  const viewerMelds = viewerSeat !== null ? view.melds[viewerSeat] ?? [] : [];
  const waits =
    viewerSeat !== null && viewerHand.length % 3 === 1
      ? computeSeatWaits(viewerHand, viewerMelds, view.ruleset)
      : [];
  const viewerFuriten =
    viewerSeat !== null &&
    view.ruleset === 'jp13' &&
    waits.some((w) => (view.discardHistory[viewerSeat] ?? []).includes(w));

  const legalDiscardSet = new Set(
    legal
      .filter((c): c is Extract<MahjongCmd, { t: 'discard' }> => c.t === 'discard')
      .map((c) => c.tile),
  );
  const legalRiichiSet = new Set(riichiCmds.map((c) => c.tile));
  const activeHandSet = riichiArmed ? legalRiichiSet : legalDiscardSet;

  const actions: ActionBarItem[] = [];
  if (view.window) {
    if (legal.some((c) => c.t === 'hu')) {
      actions.push({
        id: 'hu',
        label: t('mahjong.action.hu'),
        variant: 'primary',
        disabled: !interactive,
        busy,
        onClick: () => void act({ t: 'hu' }),
      });
    }
    if (legal.some((c) => c.t === 'kong')) {
      actions.push({
        id: 'kong',
        label: t('mahjong.action.kong'),
        variant: 'secondary',
        disabled: !interactive,
        busy,
        onClick: () => void act({ t: 'kong' }),
      });
    }
    if (legal.some((c) => c.t === 'pong')) {
      actions.push({
        id: 'pong',
        label: t('mahjong.action.pong'),
        variant: 'secondary',
        disabled: !interactive,
        busy,
        onClick: () => void act({ t: 'pong' }),
      });
    }
    for (const cmd of legal) {
      if (cmd.t !== 'chow') continue;
      const tilesText = cmd.tiles.map((tile) => formatMahjongTile(tile, locale)).join('・');
      actions.push({
        id: `chow-${cmd.tiles.join('-')}`,
        label: t('mahjong.action.chow', { tiles: tilesText }),
        variant: 'secondary',
        disabled: !interactive,
        busy,
        onClick: () => void act(cmd),
      });
    }
    if (legal.some((c) => c.t === 'pass')) {
      actions.push({
        id: 'pass',
        label: t('mahjong.action.pass'),
        variant: 'ghost',
        disabled: !interactive,
        busy,
        onClick: () => void act({ t: 'pass' }),
      });
    }
  } else {
    if (legal.some((c) => c.t === 'tsumo')) {
      actions.push({
        id: 'tsumo',
        label: t('mahjong.action.tsumo'),
        variant: 'primary',
        disabled: !interactive,
        busy,
        onClick: () => void act({ t: 'tsumo' }),
      });
    }
    for (const cmd of legal) {
      if (cmd.t === 'closedKong') {
        actions.push({
          id: `ck-${cmd.face}`,
          label: t('mahjong.action.closedKong', { face: formatMahjongTile(cmd.face, locale) }),
          variant: 'secondary',
          disabled: !interactive,
          busy,
          onClick: () => void act(cmd),
        });
      } else if (cmd.t === 'addedKong') {
        actions.push({
          id: `ak-${cmd.face}`,
          label: t('mahjong.action.addedKong', { face: formatMahjongTile(cmd.face, locale) }),
          variant: 'secondary',
          disabled: !interactive,
          busy,
          onClick: () => void act(cmd),
        });
      }
    }
    if (riichiCmds.length > 0) {
      actions.push({
        id: 'riichi-toggle',
        label: riichiArmed ? t('mahjong.action.riichiCancel') : t('mahjong.action.riichi'),
        variant: riichiArmed ? 'danger' : 'secondary',
        disabled: !interactive,
        busy,
        onClick: () => setRiichiArmed((prev) => !prev),
      });
    }
  }

  return (
    <div className="mj-table">
      <div className="mj-topbar">
        <Badge tone="brass">{t(`mahjong.ruleset.${view.ruleset}`)}</Badge>
        <span className="mj-meta-item">
          {t('mahjong.label.roundWind')}: {formatWind(view.roundWind, locale)}
        </span>
        <span className="mj-meta-item">
          {t('mahjong.label.wall')} {view.liveWallCount}
        </span>
        <span className="mj-meta-item">
          {t('mahjong.label.deadWall')} {view.deadWallHiddenCount + view.doraIndicators.length}
        </span>
        <span className="mj-meta-item">
          {t('mahjong.label.kongs')} {view.totalKongs}/4
        </span>
        {view.doraIndicators.length > 0 && (
          <div className="mj-dora">
            <span className="mj-dora__label">{t('mahjong.label.dora')}</span>
            {view.doraIndicators.map((ind) => (
              <MahjongTileView key={ind} tile={ind} size="sm" locale={locale} highlighted />
            ))}
            <span className="mj-dora__target">
              {t('mahjong.label.doraTarget', {
                tile: formatMahjongTile(nextDoraFace(view.doraIndicators[0]!), locale),
              })}
            </span>
          </div>
        )}
      </div>

      <SeatStrip seats={seatBadges} />

      <div className="mj-board">
        {view.scores.map((_, seat) => {
          const melds = view.melds[seat] ?? [];
          const river = view.discardsBySeat[seat] ?? [];
          const riichiId = view.riichiTileIds[seat];
          return (
            <div
              key={seat}
              className={`mj-lane${seat === view.turn && !view.done ? ' is-turn' : ''}`}
            >
              <div className="mj-lane__head">
                <span className="mj-lane__name">
                  {name(seat)} ({formatWind(view.seatWinds[seat]!, locale)})
                </span>
                {view.riichi[seat] && <Badge tone="amber">{t('mahjong.label.riichi')}</Badge>}
              </div>
              {melds.length > 0 && (
                <div className="mj-lane__melds" aria-label={t('mahjong.label.melds')}>
                  {melds.map((m, i) => renderMeld(m, i, locale, t('mahjong.label.closedKongTag')))}
                </div>
              )}
              <div className="mj-lane__river" aria-label={t('mahjong.label.river')}>
                {river.map((tile) => (
                  <MahjongTileView
                    key={tile}
                    tile={tile}
                    size="sm"
                    locale={locale}
                    rotated={tile === riichiId}
                    highlighted={view.window?.tile === tile}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </div>

      <TableCenter label={t('mahjong.label.center')} status={prompt} error={error}>
        {view.window && (
          <div className="mj-window-tile">
            <MahjongTileView tile={view.window.tile} size="md" locale={locale} highlighted />
          </div>
        )}
      </TableCenter>

      {viewerSeat !== null && (
        <div className="mj-hand-panel">
          {(waits.length > 0 || viewerFuriten) && (
            <div className="mj-waits">
              {waits.length > 0 && (
                <Badge tone="brass">
                  {t('mahjong.label.waiting', {
                    tiles: waits.map((w) => formatMahjongTile(w, locale)).join('・'),
                  })}
                </Badge>
              )}
              {viewerFuriten && <Badge tone="danger">{t('mahjong.label.furiten')}</Badge>}
            </div>
          )}
          <CardHand
            kind="mahjong"
            cards={viewerHand}
            mode="single"
            disabled={!interactive || activeHandSet.size === 0}
            isCardDisabled={(id) => !activeHandSet.has(id as never)}
            separatedLast={
              viewerSeat === view.turn &&
              view.canSelfAction &&
              !view.window &&
              view.lastDrawnTile === viewerHand[viewerHand.length - 1]
            }
            locale={locale}
            label={t('mahjong.label.hand')}
            onCardClick={(tileId) => {
              const tile = tileId as MahjongTileId;
              if (riichiArmed && legalRiichiSet.has(tile)) {
                void act({ t: 'riichi', tile });
              } else if (!riichiArmed && legalDiscardSet.has(tile)) {
                void act({ t: 'discard', tile });
              }
            }}
          />
        </div>
      )}

      {viewer.kind === 'omniscient' && view.hands && (
        <div className="mj-omni" aria-label={t('mahjong.label.allHands')}>
          {view.hands.map((h, s) => (
            <div key={s} className="mj-omni__seat">
              <span className="mj-omni__name">
                {name(s)} ({t('mahjong.label.cards', { n: h.length })})
              </span>
              <CardHand kind="mahjong" cards={h} size="sm" locale={locale} disabled />
            </div>
          ))}
        </div>
      )}

      {actions.length > 0 && <ActionBar label={t('mahjong.label.actions')} actions={actions} />}

      <EventLog
        title={t('mahjong.label.log')}
        events={log}
        emptyLabel={t('mahjong.label.logEmpty')}
        renderEvent={(ev) => line(ev)}
      />
    </div>
  );
}
