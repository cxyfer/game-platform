import type { RoomState } from '@platform/protocol';
import { Button, Dialog, Drawer, Spinner, Toggle } from '@platform/ui-kit';
import { useState } from 'react';
import { ChatPanel } from '../components/ChatPanel';
import { ResultsDialog } from '../components/ResultsDialog';
import { useMatchController } from '../controllers';
import type { MatchEnd, MatchState } from '../state/store';

/** 對局外殼（GAME_MODULE §6）：頂欄、計時、聊天抽屜、規則、結算由平台負責，牌桌交給遊戲 */
export function MatchView({ room, match, end, onDismissEnd }: { room: RoomState; match: MatchState; end: MatchEnd | null; onDismissEnd: () => void }) {
  const ctrl = useMatchController({ room, match, end, onDismissEnd });
  const { t, locale, client, stylesReady, summary, seated, suspend, chat, actions } = ctrl;
  const [chatOpen, setChatOpen] = useState(false);
  const [rules, setRules] = useState(false);
  const [leaving, setLeaving] = useState(false);

  if (!client) return <p>{match.gameId}</p>;
  if (!stylesReady) return <Spinner label={t('common.loading')} />;
  const Table = client.Table;
  const proposal = suspend.proposal;

  return (
    <div className="match">
      <div className="match__bar">
        <div className="match__summary">
          {summary && (
            <>
              <b>{summary.title}</b>
              <span className="muted">{summary.detail}</span>
            </>
          )}
          {ctrl.viewer.kind === 'spectator' && <span className="uk-badge">{t('match.spectating')}</span>}
          {ctrl.ranked && <span className="uk-badge uk-badge--brass">{t('common.ranked')}</span>}
          {ctrl.connectionState !== 'open' && <span className="uk-badge uk-badge--danger">{t(`conn.${ctrl.connectionState}`)}</span>}
        </div>
        <div className="match__tools">
          {seated && ctrl.supportsAutopass && (
            <span title={t('match.autopassHint')}>
              <Toggle checked={ctrl.autopass} onChange={ctrl.setAutopass} label={t('match.autopass')} />
            </span>
          )}
          <Button
            size="sm"
            onClick={() => {
              setChatOpen(true);
              chat.markRead();
            }}
          >
            {t('match.chat')}
            {chat.unreadCount > 0 && !chatOpen && <span className="dot" aria-hidden />}
          </Button>
          <Button size="sm" onClick={() => setRules(true)}>
            {t('match.rules')}
          </Button>
          {suspend.canSuspend && !proposal && (
            <span title={t('match.suspend.hint')}>
              <Button size="sm" onClick={suspend.propose}>
                {t('match.suspend')}
              </Button>
            </span>
          )}
          <Button size="sm" variant="ghost" onClick={() => (seated ? setLeaving(true) : actions.leave())}>
            {t('match.leave')}
          </Button>
        </div>
      </div>
      {suspend.canSuspend && proposal && (
        <div className="notice" role="status" data-testid="suspend-proposal">
          <span>{t('match.suspend.proposal', { name: suspend.nameOf(proposal.proposedBy), agreed: proposal.agreed.length, total: proposal.required.length })}</span>
          {proposal.proposedBy === ctrl.meId ? (
            <>
              <span className="muted">{t('match.suspend.waiting')}</span>
              <Button size="sm" onClick={suspend.cancel}>
                {t('match.suspend.cancel')}
              </Button>
            </>
          ) : proposal.required.includes(ctrl.meId) && !proposal.agreed.includes(ctrl.meId) ? (
            <>
              <Button size="sm" variant="primary" onClick={suspend.agree}>
                {t('match.suspend.agree')}
              </Button>
              <Button size="sm" onClick={suspend.decline}>
                {t('match.suspend.decline')}
              </Button>
            </>
          ) : (
            <span className="muted">{t('match.suspend.waiting')}</span>
          )}
        </div>
      )}
      {ctrl.status === 'paused' && <div className="notice notice--danger">{t('match.paused')}</div>}
      {ctrl.status === 'aborted' && <div className="notice notice--danger">{t('match.aborted')}</div>}

      <div className="match__table">
        <Table
          view={ctrl.view}
          viewer={ctrl.viewer}
          legal={ctrl.legal}
          pending={ctrl.pending}
          deadlines={ctrl.deadlines}
          banks={ctrl.banks}
          timeBankMs={ctrl.timeBankMs}
          events={ctrl.events}
          eventSeq={ctrl.eventSeq}
          queued={ctrl.queued}
          seats={ctrl.seats}
          locale={locale}
          t={t}
          serverNow={ctrl.serverNow}
          send={ctrl.send}
          mode="live"
        />
      </div>

      <Drawer open={chatOpen} onClose={() => setChatOpen(false)} title={t('chat.title')}>
        <ChatPanel roomId={room.id} matchId={match.matchId} gameId={match.gameId} />
      </Drawer>
      <Dialog open={rules} onClose={() => setRules(false)} title={t('match.rules')} wide>
        <client.RulesHelp locale={locale} t={t} />
      </Dialog>
      <Dialog
        open={leaving}
        onClose={() => setLeaving(false)}
        title={t('match.leave')}
        footer={
          <>
            <Button onClick={() => setLeaving(false)}>{t('common.cancel')}</Button>
            <Button variant="danger" onClick={actions.leave}>
              {t('room.leave')}
            </Button>
          </>
        }
      >
        <p>{t('room.leaveConfirm')}</p>
      </Dialog>
      {end && <ResultsDialog end={end} match={match} isHost={ctrl.isHost} onClose={actions.dismissResults} onRematch={actions.rematch} />}
    </div>
  );
}
