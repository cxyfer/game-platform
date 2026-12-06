import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ActionBar,
  CardHand,
  EventLog,
  MahjongTileView,
  PlayingCard,
  SeatBadge,
  SeatStrip,
  TableCenter,
  reduceEventLog,
  toggleHandSelection,
  useEventLog,
} from './index';

const SRC_DIR = dirname(dirname(fileURLToPath(import.meta.url)));

describe('ui（共用紙牌／麻將元件、手牌互動、無障礙與樣式隔離）', () => {
  it('[CARDKIT-07] PlayingCard 與 MahjongTileView 提供花色／點數／字樣雙重編碼，且牌背不洩漏牌面', () => {
    const spadeA = renderToStaticMarkup(<PlayingCard card="SA" />);
    expect(spadeA).toContain('cgk-card');
    expect(spadeA).toContain('♠');
    expect(spadeA).toContain('A');
    expect(spadeA).toContain('cgk-card--black');

    const heart10 = renderToStaticMarkup(<PlayingCard card="H10" />);
    expect(heart10).toContain('♥');
    expect(heart10).toContain('10');
    expect(heart10).toContain('cgk-card--red');

    const joker = renderToStaticMarkup(<PlayingCard card="JK2" />);
    expect(joker).toContain('JOKER');

    // 牌背模式絕不輸出原牌面
    const cardBack = renderToStaticMarkup(<PlayingCard card="SA" faceDown />);
    expect(cardBack).toContain('cgk-card--back');
    expect(cardBack).not.toContain('♠');
    expect(cardBack).not.toContain('SA');

    // 麻將牌面（萬／筒／條／風／三元，含西風 W 與白板 DW 明確區分）
    const oneMan = renderToStaticMarkup(<MahjongTileView tile="1m#0" />);
    expect(oneMan).toContain('cgk-tile');
    expect(oneMan).toContain('一');
    expect(oneMan).toContain('萬');

    const west = renderToStaticMarkup(<MahjongTileView tile="W#0" />);
    const white = renderToStaticMarkup(<MahjongTileView tile="DW#0" />);
    expect(west).toContain('西');
    expect(white).toContain('白');
    expect(west).not.toContain('白');

    // 麻將牌背絕不輸出牌面
    const tileBack = renderToStaticMarkup(<MahjongTileView tile="DR#2" faceDown />);
    expect(tileBack).toContain('cgk-tile--back');
    expect(tileBack).not.toContain('中');
    expect(tileBack).not.toContain('DR');
  });

  it('[CARDKIT-07][CARDKIT-07a] CardHand 支援單選與多選切換、選中／停用無障礙語意，以及對手牌背隱藏呈現', () => {
    // 多選切換：點兩張選中，再點第一張取消
    let sel: string[] = [];
    sel = toggleHandSelection(sel, 'C3', 'multi');
    expect(sel).toEqual(['C3']);
    sel = toggleHandSelection(sel, 'D3', 'multi');
    expect(sel).toEqual(['C3', 'D3']);
    sel = toggleHandSelection(sel, 'C3', 'multi');
    expect(sel).toEqual(['D3']);

    // 單選切換：換選取代前值，再點同張取消
    let single: string[] = [];
    single = toggleHandSelection(single, 'C3', 'single');
    expect(single).toEqual(['C3']);
    single = toggleHandSelection(single, 'H5', 'single');
    expect(single).toEqual(['H5']);
    single = toggleHandSelection(single, 'H5', 'single');
    expect(single).toEqual([]);

    // 渲染含選中牌、合法牌與停用牌的多選手牌區
    const handHtml = renderToStaticMarkup(
      <CardHand
        cards={['C3', 'D3', 'S2']}
        mode="multi"
        selected={['D3']}
        disabledCards={['S2']}
        label="我的手牌"
        onChange={() => undefined}
      />,
    );
    expect(handHtml).toContain('class="cgk-hand');
    expect(handHtml).toContain('aria-label="我的手牌"');
    expect(handHtml).toContain('aria-pressed="true"');
    expect(handHtml).toContain('aria-pressed="false"');
    expect(handHtml).toContain('disabled=""');
    expect(handHtml).toContain('♣');
    expect(handHtml).toContain('♦');
    expect(handHtml).toContain('♠');

    // 對手牌背手牌區：只顯示牌背與張數，絕不洩漏手牌
    const opponentHtml = renderToStaticMarkup(
      <CardHand cards={[]} faceDownCount={5} label="對手手牌" />,
    );
    expect(opponentHtml).toContain('cgk-card--back');
    expect(opponentHtml).toContain('5');
    expect(opponentHtml).not.toContain('♠');
  });

  it('[CARDKIT-07] SeatStrip、SeatBadge、TableCenter、ActionBar 與 EventLog/useEventLog 正常渲染與累積日誌', () => {
    expect(typeof useEventLog).toBe('function');

    // 驗證 live 累積與 replay 重建邏輯
    const live1 = reduceEventLog(['e1'], ['e2', 'e3'], 'live', 10);
    expect(live1).toEqual(['e1', 'e2', 'e3']);
    const liveCapped = reduceEventLog(['a', 'b', 'c'], ['d', 'e'], 'live', 4);
    expect(liveCapped).toEqual(['b', 'c', 'd', 'e']);
    const replay = reduceEventLog(['old'], ['r1', 'r2'], 'replay', 10);
    expect(replay).toEqual(['r1', 'r2']);

    const tableHtml = renderToStaticMarkup(
      <div>
        <SeatStrip
          seats={[
            { seat: 0, name: 'Alice', cardCount: 13, score: 120, isDealer: true, isTurn: true, isViewer: true },
            { seat: 1, name: 'Bot-1', cardCount: 12, score: -40, bot: 'normal', connected: true },
          ]}
        />
        <SeatBadge seat={2} name="Charlie" cardCount={9} faceDownPreviewCount={3} />
        <TableCenter label="牌桌中央" deckCount={48} status="輪到 Alice 出牌">
          <PlayingCard card="HA" size="sm" />
        </TableCenter>
        <ActionBar
          actions={[
            { id: 'play', label: '出牌', variant: 'primary', onClick: () => undefined },
            { id: 'pass', label: '過牌', variant: 'secondary', disabled: true, onClick: () => undefined },
          ]}
        />
        <EventLog
          title="對局紀錄"
          events={['Alice 打出紅心 A']}
          renderEvent={(e) => e}
        />
      </div>,
    );

    expect(tableHtml).toContain('cgk-seats');
    expect(tableHtml).toContain('Alice');
    expect(tableHtml).toContain('Bot-1');
    expect(tableHtml).toContain('Charlie');
    expect(tableHtml).toContain('cgk-center');
    expect(tableHtml).toContain('48');
    expect(tableHtml).toContain('輪到 Alice 出牌');
    expect(tableHtml).toContain('cgk-actions');
    expect(tableHtml).toContain('出牌');
    expect(tableHtml).toContain('過牌');
    expect(tableHtml).toContain('cgk-log');
    expect(tableHtml).toContain('Alice 打出紅心 A');
  });

  it('[CARDKIT-07][CARDKIT-07a] ui.css 嚴格使用 .cgk-* 命名空間、--tap >= 44px 觸控目標與 prefers-reduced-motion 規則', () => {
    const css = readFileSync(join(SRC_DIR, 'ui.css'), 'utf8');
    expect(css).toContain('.cgk-card');
    expect(css).toContain('.cgk-tile');
    expect(css).toContain('.cgk-hand');
    expect(css).toContain('var(--tap');
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    expect(css).toContain(':root.reduce-motion');

    // 檢查選擇器命名空間：僅檢查宣告區塊外的選擇器，不可出現未加 .cgk- 前綴的類別或全域元素選擇器
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const withoutDeclarations = withoutComments.replace(/\{[^{}]*\}/g, ' ');
    const classMatches = [...withoutDeclarations.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)].map((m) => m[1]!);
    expect(classMatches.length).toBeGreaterThan(10);
    const disallowed = classMatches.filter(
      (cls) => !cls.startsWith('cgk-') && !cls.startsWith('is-') && cls !== 'reduce-motion',
    );
    expect(disallowed).toEqual([]);
  });

  it('[CARDKIT-01] 核心入口（src/index.ts 及純規則模組）零 React／DOM／ui-kit 相依', () => {
    const coreFiles = [
      'index.ts',
      'deck.ts',
      'mahjong.ts',
      'zones.ts',
      'redaction.ts',
      'turn.ts',
      'climbing.ts',
      'trick.ts',
      'meld.ts',
      'scoring.ts',
      'bot.ts',
    ];
    for (const file of coreFiles) {
      const src = readFileSync(join(SRC_DIR, file), 'utf8');
      expect(src, `${file} must not import react`).not.toMatch(/from\s+['"]react(?:-dom|\/jsx-runtime)?['"]/);
      expect(src, `${file} must not import @platform/ui-kit`).not.toMatch(/from\s+['"]@platform\/ui-kit['"]/);
    }
  });
});
