import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mahjong, type MahjongView } from '@mahjong/rules';
import { OMNISCIENT, seatViewer } from '@platform/game-sdk';
import { seedBytes } from '@platform/game-sdk/testing';
import { interpolate, type Locale, type TableSeat } from '@platform/ui-kit';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MAHJONG_MESSAGES, mahjongClient } from './index';

const CLIENT_SRC = dirname(fileURLToPath(import.meta.url));
const RULES_SRC = join(CLIENT_SRC, '..', '..', 'rules', 'src');

const makeT = (locale: Locale) => (key: string, params?: Record<string, string | number>) =>
  interpolate(MAHJONG_MESSAGES[locale][key] ?? key, params);

const makeSeats = (): TableSeat[] => [
  { seat: 0, name: 'Alice', userId: 'u0', bot: null, connected: true, autopilot: false, left: false },
  { seat: 1, name: 'Bot-1', userId: null, bot: 'normal', connected: true, autopilot: false, left: false },
  { seat: 2, name: 'Bob', userId: 'u2', bot: null, connected: true, autopilot: false, left: false },
  { seat: 3, name: 'Bot-3', userId: null, bot: 'hard', connected: true, autopilot: false, left: false },
];

describe('麻將前端模組（i18n 雙語對等、元件渲染、CSS 隔離）', () => {
  it('[CARDKIT-11][CARDKIT-11a] 繁中與英文語系鍵完全對等、插值參數一致、覆蓋所有規則錯誤碼與前端 t() 鍵', () => {
    const zh = MAHJONG_MESSAGES['zh-TW'];
    const en = MAHJONG_MESSAGES.en;
    const zhKeys = Object.keys(zh).sort();
    const enKeys = Object.keys(en).sort();

    expect(enKeys.filter((k) => !zhKeys.includes(k))).toEqual([]);
    expect(zhKeys.filter((k) => !enKeys.includes(k))).toEqual([]);

    const params = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();
    for (const k of zhKeys) {
      expect(k.startsWith('mahjong.')).toBe(true);
      expect(zh[k]!.trim().length).toBeGreaterThan(0);
      expect(en[k]!.trim().length).toBeGreaterThan(0);
      expect(params(zh[k]!)).toEqual(params(en[k]!));
    }

    // 確認 rules/src 內所有 err('...') 錯誤碼均具備 mahjong.err.* 雙語字串
    const ruleFiles = readdirSync(RULES_SRC).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    const errCodes = new Set<string>(['bad-command']);
    for (const f of ruleFiles) {
      const txt = readFileSync(join(RULES_SRC, f), 'utf8');
      for (const m of txt.matchAll(/\berr\('([a-z][a-z-]+)'/g)) errCodes.add(m[1]!);
    }
    for (const code of errCodes) {
      expect(`mahjong.err.${code}` in zh, `missing zh err key: ${code}`).toBe(true);
      expect(`mahjong.err.${code}` in en, `missing en err key: ${code}`).toBe(true);
    }

    // 確認 client/src 內所有靜態 t('mahjong....') 均已宣告
    const clientFiles = readdirSync(CLIENT_SRC).filter(
      (f) => /\.(ts|tsx)$/.test(f) && !f.endsWith('.test.tsx'),
    );
    for (const f of clientFiles) {
      const txt = readFileSync(join(CLIENT_SRC, f), 'utf8');
      for (const m of txt.matchAll(/\bt\(\s*'(mahjong\.[^']+)'/g)) {
        const key = m[1]!;
        expect(key in zh, `${f}: missing ${key}`).toBe(true);
      }
    }

    // 規則組、統計鍵與摘要鍵皆存在
    for (const rs of mahjong.rulesets) expect(rs.nameKey in zh).toBe(true);
    for (const sk of mahjong.statKeys ?? []) expect(sk.labelKey in zh).toBe(true);
    for (const endKey of ['mahjong.end.tsumo', 'mahjong.end.ron', 'mahjong.end.draw', 'mahjong.end.draw.tenpai']) {
      expect(endKey in zh).toBe(true);
    }
  });

  it('[CARDKIT-11][CARDKIT-11a][CARDKIT-11b] MahjongTable、RulesHelp、ResultsSummary 與 supportsAutopass 正常運作', () => {
    expect(mahjongClient.id).toBe('mahjong');
    expect(mahjongClient.supportsAutopass).toBe(true);

    // 1. 日本 13 張（含寶牌指示牌、立直標記、副露暗槓、吃碰過操作列與振聽提示）
    const jpState = mahjong.setup('mahjong/jp13@1', {}, 4, seedBytes(4));
    const jpView: MahjongView = {
      ...mahjong.view(jpState, seatViewer(1)),
      hand: ['2m#0', '3m#0', '4m#0', '5p#0', '6p#0', '7p#0', '2s#0', '3s#0', '4s#0', '5s#0', '5s#1', '8p#0', '8p#1'],
      melds: [
        [{ kind: 'closedKong', tiles: ['9s#0', '9s#1', '9s#2', '9s#3'] }],
        [],
        [],
        [],
      ],
      riichi: [true, false, false, false],
      riichiTileIds: ['1m#0', null, null, null],
      discardsBySeat: [['1m#0'], ['5s#2'], [], []],
      discardHistory: [['1m'], ['5s'], [], []],
      window: { id: 'w1', discarder: 0, tile: '8p#2', waiting: [1] },
    };
    const legal = mahjong.legal(jpView, 1);

    const htmlZh = renderToStaticMarkup(
      <mahjongClient.Table
        view={jpView}
        viewer={seatViewer(1)}
        legal={legal}
        pending={[{ seat: 1, kind: 'respond', window: 'response', windowId: 'w1', timeoutClass: 'response' }]}
        deadlines={{}}
        banks={{}}
        events={[{ t: 'riichi', seat: 0 }, { t: 'discarded', seat: 0, tile: '2s#2', riichi: true }]}
        eventSeq={1}
        queued={null}
        seats={makeSeats()}
        locale="zh-TW"
        t={makeT('zh-TW')}
        serverNow={() => 0}
        send={async () => ({ ok: true })}
        mode="live"
      />,
    );

    expect(htmlZh).toContain('mj-table');
    expect(htmlZh).toContain('cgk-tile');
    expect(htmlZh).toContain('寶牌指示');
    expect(htmlZh).toContain('立直');
    expect(htmlZh).toContain('暗槓');
    expect(htmlZh).toContain('振聽中');
    expect(htmlZh).toContain('過');

    // 2. 台灣 16 張規則摘要與全知重播視角
    const twState = mahjong.setup('mahjong/tw16@1', {}, 4, seedBytes(7));
    const twOmni = mahjong.view(twState, OMNISCIENT);
    expect(mahjongClient.summary?.(twOmni, makeT('en'))).toEqual({
      title: 'Taiwan 16-Tile',
      detail: 'Wall 55・Kongs 0/4',
    });

    const omniHtml = renderToStaticMarkup(
      <mahjongClient.Table
        view={twOmni}
        viewer={OMNISCIENT}
        legal={[]}
        pending={[]}
        deadlines={{}}
        banks={{}}
        events={[]}
        eventSeq={0}
        queued={null}
        seats={makeSeats()}
        locale="en"
        t={makeT('en')}
        serverNow={() => 0}
        send={async () => ({ ok: true })}
        mode="replay"
      />,
    );
    expect(omniHtml).toContain('All Hands (Replay)');

    // 3. RulesHelp 雙語輸出
    const helpEn = renderToStaticMarkup(<mahjongClient.RulesHelp locale="en" t={makeT('en')} />);
    expect(helpEn).toContain('Taiwan 16-Tile Mahjong');
    expect(helpEn).toContain('Japanese 13-Tile Riichi Mahjong');

    // 4. ResultsSummary 渲染台型／役種明細
    const resView: MahjongView = {
      ...jpView,
      done: true,
      revealedHands: {
        0: ['2m#0', '3m#0', '4m#0', '5p#0', '6p#0', '7p#0', '2s#0', '3s#0', '4s#0', '5s#0', '5s#1', '8p#0', '8p#1', '5s#2'],
      },
      result: {
        kind: 'win',
        winner: 0,
        fromSeat: null,
        winTile: '5s#2',
        totalUnits: 3,
        unitKind: 'han',
        items: [{ key: 'riichi', units: 1 }, { key: 'menzenTsumo', units: 1 }, { key: 'dora', units: 1 }],
        doraCount: 1,
        scoreDelta: [6000, -2000, -2000, -2000],
        tenpaiSeats: [],
      },
    };
    const Summary = mahjongClient.ResultsSummary!;
    const sumHtml = renderToStaticMarkup(
      <Summary
        outcome={{ seats: [{ seat: 0, result: 'win', team: 'p0' }, { seat: 1, result: 'loss', team: 'p1' }, { seat: 2, result: 'loss', team: 'p2' }, { seat: 3, result: 'loss', team: 'p3' }], summaryKey: 'mahjong.end.tsumo' }}
        seats={makeSeats()}
        view={resView}
        locale="zh-TW"
        t={makeT('zh-TW')}
      />,
    );
    expect(sumHtml).toContain('立直 +1');
    expect(sumHtml).toContain('合計 3 飜');
  });

  it('[CARDKIT-11b] table.css 嚴格使用 .mj-* 命名空間隔離且支援動態減弱', () => {
    const css = readFileSync(join(CLIENT_SRC, 'table.css'), 'utf8');
    expect(css).toContain('.mj-table');
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    expect(css).toContain(':root.reduce-motion');

    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const withoutDeclarations = withoutComments.replace(/\{[^{}]*\}/g, ' ');
    const classes = [...withoutDeclarations.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)].map((m) => m[1]!);
    expect(classes.length).toBeGreaterThan(5);
    const foreign = classes.filter(
      (c) => !c.startsWith('mj-') && !c.startsWith('is-') && c !== 'reduce-motion',
    );
    expect(foreign).toEqual([]);
  });
});
