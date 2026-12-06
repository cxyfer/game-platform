import { Button } from '@platform/ui-kit';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import { setState, useStore } from '../state/store';
import { ReportDialog } from './ChatPanel';

export interface SafetyReportTarget {
  userId: string;
  name: string;
}

/**
 * 不可隱藏的平台安全出口（SDK 6.1 `'custom'` 模式）：
 * 透過頂層 Portal 渲染於遊戲 React 子樹之外（`z-index: 2147483000`），
 * 提供連線狀態、緊急切換回安全平台介面、檢舉玩家與離開房間/回首頁功能。
 */
export function PlatformSafetyPill({
  onLeave,
  matchId,
  reportTargets = [],
}: {
  onLeave: () => void;
  matchId?: string;
  reportTargets?: readonly SafetyReportTarget[];
}) {
  const t = useT();
  const conn = useStore((s) => s.conn);
  const [expanded, setExpanded] = useState(false);
  const [reportTarget, setReportTarget] = useState<SafetyReportTarget | null>(null);

  if (typeof document === 'undefined') return null;

  const content = (
    <div className="platform-safety-pill" data-testid="platform-safety-pill" role="region" aria-label={t('platform.safety.label')}>
      <button
        type="button"
        className="platform-safety-pill__toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((x) => !x)}
        title={t('platform.safety.label')}
      >
        <span className={`conn conn--${conn}`} aria-label={t(`conn.${conn}`)} />
        <span>{t('platform.safety.button')}</span>
      </button>
      {expanded && (
        <div className="platform-safety-pill__menu">
          <Button
            size="sm"
            variant="secondary"
            data-testid="safety-switch-shell"
            onClick={() => {
              setExpanded(false);
              setState({ forceShell: true, fullbleed: false });
            }}
          >
            {t('platform.safety.safeShell')}
          </Button>
          {reportTargets.length > 0 && (
            <div className="platform-safety-pill__reports">
              {reportTargets.map((target) => (
                <Button
                  key={target.userId}
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setExpanded(false);
                    setReportTarget(target);
                  }}
                >
                  {t('platform.safety.reportUser', { name: target.name })}
                </Button>
              ))}
            </div>
          )}
          <Button
            size="sm"
            variant="danger"
            data-testid="safety-leave"
            onClick={() => {
              setExpanded(false);
              onLeave();
            }}
          >
            {t('platform.safety.leave')}
          </Button>
        </div>
      )}
      <ReportDialog target={reportTarget} matchId={matchId} onClose={() => setReportTarget(null)} />
    </div>
  );

  return createPortal(content, document.body);
}
