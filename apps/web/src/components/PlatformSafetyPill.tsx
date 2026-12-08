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

/** 切換至安全平台介面（停用 custom/immersive 全版面模式）。 */
export function switchToSafeShell() {
  setState({ forceShell: true, fullbleed: false });
}

/** 切換回遊戲原本宣告的完整介面（並可選擇重設錯誤狀態讓使用者重試）。 */
export function restoreFullGameUi(onReset?: () => void) {
  onReset?.();
  setState({ forceShell: false });
}

/**
 * 當支援 `'custom'` / `'immersive'` 介面的遊戲因使用者切換或錯誤而處於安全平台介面時，
 * 於 `'shell'` 頂部顯示提示橫幅，讓使用者隨時一鍵切換回完整遊戲介面。
 */
export function SafeShellBanner({
  crashed = false,
  onRestore,
}: {
  crashed?: boolean;
  onRestore: () => void;
}) {
  const t = useT();
  return (
    <div className={`notice${crashed ? ' notice--danger' : ''}`} role="status" data-testid="safe-shell-banner">
      <span>{t(crashed ? 'platform.safety.crashedFallback' : 'platform.safety.safeShellActive')}</span>
      <Button
        size="sm"
        variant="primary"
        data-testid="safety-restore-game-ui"
        onClick={onRestore}
      >
        {t('platform.safety.restoreGameUi')}
      </Button>
    </div>
  );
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
  const forceShell = useStore((s) => s.forceShell);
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
            data-testid={forceShell ? 'safety-restore-game-ui' : 'safety-switch-shell'}
            onClick={() => {
              setExpanded(false);
              if (forceShell) {
                restoreFullGameUi();
              } else {
                switchToSafeShell();
              }
            }}
          >
            {t(forceShell ? 'platform.safety.restoreGameUi' : 'platform.safety.safeShell')}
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
