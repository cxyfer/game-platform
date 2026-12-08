import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { miniBridge } from '@mini-bridge/rules';
import { SPECTATOR, seatViewer } from '@platform/game-sdk';
import { seedBytes } from '@platform/game-sdk/testing';
import { interpolate, type TableSeat } from '@platform/ui-kit';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MINI_BRIDGE_MESSAGES, miniBridgeClient } from './index';

const SRC_DIR = dirname(fileURLToPath(import.meta.url));

const makeT = (locale: 'zh-TW' | 'en') => (key: string, params?: Record<string, string | number>) =>
  interpolate(MINI_BRIDGE_MESSAGES[locale][key] ?? key, params);

const SEATS: TableSeat[] = [
  { seat: 0, name: 'North', userId: 'u0', bot: null, connected: true, autopilot: false, left: false },
  { seat: 1, name: 'East', userId: 'u1', bot: 'normal', connected: true, autopilot: false, left: false },
  { seat: 2, name: 'South', userId: 'u2', bot: 'normal', connected: true, autopilot: false, left: false },
  { seat: 3, name: 'West', userId: 'u3', bot: 'hard', connected: true, autopilot: false, left: false },
];

describe('mini-bridge/client: 雙語、牌桌介面、明手互動與樣式隔離', () => {
  it('[CARDKIT-12] zh-TW 與 en 雙語鍵完全對齊且所有規則與統計鍵皆有翻譯', () => {
    const zhKeys = Object.keys(MINI_BRIDGE_MESSAGES['zh-TW']).sort();
    const enKeys = Object.keys(MINI_BRIDGE_MESSAGES.en).sort();
    expect(zhKeys).toEqual(enKeys);
    for (const r of miniBridge.rulesets) {
      expect(MINI_BRIDGE_MESSAGES['zh-TW'][r.nameKey]).toBeTruthy();
      expect(MINI_BRIDGE_MESSAGES.en[r.nameKey]).toBeTruthy();
    }
    for (const sk of miniBridge.statKeys ?? []) {
      expect(MINI_BRIDGE_MESSAGES['zh-TW'][sk.labelKey]).toBeTruthy();
      expect(MINI_BRIDGE_MESSAGES.en[sk.labelKey]).toBeTruthy();
    }
  });

  it('[CARDKIT-10][CARDKIT-12] 渲染定約面板、首攻前後明手公開狀態、莊家代打明手、RulesHelp 與 ResultsSummary', () => {
    const tZh = makeT('zh-TW');
    const tEn = makeT('en');

    // RulesHelp 雙語渲染
    const helpHtml = renderToStaticMarkup(<miniBridgeClient.RulesHelp locale="zh-TW" t={tZh} />);
    expect(helpHtml).toContain('mb-help');
    expect(helpHtml).toContain('定莊與大牌點');
    const helpEn = renderToStaticMarkup(<miniBridgeClient.RulesHelp locale="en" t={tEn} />);
    expect(helpEn).toContain('Declarer &amp; HCP');

    // 定約階段：莊家看到合約選擇面板
    let s = miniBridge.setup('mini-bridge/single@1', {}, 4, seedBytes(42));
    const declarer = s.declarer;
    const dummy = s.dummy;
    const lho = (declarer + 1) % 4;
    const contractView = miniBridge.view(s, seatViewer(declarer));
    const contractLegal = miniBridge.legal!(contractView, declarer);

    const Table = miniBridgeClient.Table;
    const contractHtml = renderToStaticMarkup(
      <Table
        view={contractView}
        viewer={seatViewer(declarer)}
        legal={contractLegal}
        pending={miniBridge.pending(s)}
        deadlines={{}}
        banks={{}}
        events={[]}
        eventSeq={0}
        queued={null}
        seats={SEATS}
        locale="zh-TW"
        t={tZh}
        serverNow={() => 0}
        send={async () => ({ ok: true })}
        mode="live"
      />,
    );
    expect(contractHtml).toContain('mb-contract-panel');
    expect(contractHtml).toContain('選擇合約王牌與目標層級');
    expect(contractHtml).toContain('mb-dummy-zone--hidden');

    // 宣告合約後、首攻前：明手手牌仍隱藏
    const decRes = miniBridge.apply(s, declarer, { t: 'declare', trump: 'S', level: 'game' });
    if (!decRes.ok) throw new Error('declare failed');
    s = decRes.state;
    const preLeadSpectator = renderToStaticMarkup(
      <Table
        view={miniBridge.view(s, SPECTATOR)}
        viewer={SPECTATOR}
        legal={[]}
        pending={miniBridge.pending(s)}
        deadlines={{}}
        banks={{}}
        events={decRes.events}
        eventSeq={1}
        queued={null}
        seats={SEATS}
        locale="en"
        t={tEn}
        serverNow={() => 0}
        send={async () => ({ ok: true })}
        mode="live"
      />,
    );
    expect(preLeadSpectator).toContain('mb-dummy-zone--hidden');
    expect(preLeadSpectator).not.toContain('Dummy’s Hand');

    // 首攻後輪到明手：莊家可點擊明手公開手牌中的合法牌張
    const lhoLegal = miniBridge.legal!(miniBridge.view(s, seatViewer(lho)), lho);
    const leadRes = miniBridge.apply(s, lho, lhoLegal[0]!);
    if (!leadRes.ok) throw new Error('lead failed');
    s = leadRes.state;
    expect(s.turnSeat).toBe(dummy);

    const declarerPlayView = miniBridge.view(s, seatViewer(declarer));
    const declarerPlayLegal = miniBridge.legal!(declarerPlayView, declarer);
    const dummyTurnHtml = renderToStaticMarkup(
      <Table
        view={declarerPlayView}
        viewer={seatViewer(declarer)}
        legal={declarerPlayLegal}
        pending={miniBridge.pending(s)}
        deadlines={{}}
        banks={{}}
        events={leadRes.events}
        eventSeq={2}
        queued={null}
        seats={SEATS}
        locale="en"
        t={tEn}
        serverNow={() => 0}
        send={async () => ({ ok: true })}
        mode="live"
      />,
    );
    expect(dummyTurnHtml).toContain('mb-dummy-zone is-active');
    expect(dummyTurnHtml).toContain('Dummy’s turn: click a card in Dummy’s hand to play');
    expect(dummyTurnHtml).toContain('cgk-card--interactive');

    // ResultsSummary 渲染
    const Summary = miniBridgeClient.ResultsSummary!;
    const summaryHtml = renderToStaticMarkup(
      <Summary
        outcome={{
          seats: [0, 1, 2, 3].map((seat) => ({
            seat,
            team: seat % 2 === 0 ? 'ns' : 'ew',
            result: 'win',
          })),
          summaryKey: 'mini-bridge.end.made',
        }}
        seats={SEATS.map(({ seat, name, userId, bot }) => ({ seat, name, userId, bot }))}
        view={declarerPlayView}
        locale="en"
        t={tEn}
      />,
    );
    expect(summaryHtml).toContain('mb-results');
  });

  it('[CARDKIT-12] table.css 嚴格使用 .mb-* 命名空間且包含 reduced-motion 規則', () => {
    const css = readFileSync(join(SRC_DIR, 'table.css'), 'utf8');
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const withoutDeclarations = withoutComments.replace(/\{[^{}]*\}/g, ' ');
    const classMatches = [...withoutDeclarations.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)].map((m) => m[1]!);
    expect(classMatches.length).toBeGreaterThan(5);
    const disallowed = classMatches.filter(
      (cls) => !cls.startsWith('mb-') && !cls.startsWith('is-') && cls !== 'reduce-motion',
    );
    expect(disallowed).toEqual([]);
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    expect(css).toContain(':root.reduce-motion');
  });
});
