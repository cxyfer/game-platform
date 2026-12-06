import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { OMNISCIENT, seatViewer } from '@platform/game-sdk';
import { seedBytes } from '@platform/game-sdk/testing';
import { interpolate, type Locale } from '@platform/ui-kit';
import { CLASSIC_RULESET_ID, bigTwo, optionsSchema } from '@big-two/rules';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  BIG_TWO_MESSAGES,
  BIG_TWO_OPTION_FIELDS,
  BigTwoTable,
  ResultsSummary,
  RulesHelp,
  bigTwoClient,
} from './index';

function makeT(locale: Locale) {
  const dict = BIG_TWO_MESSAGES[locale];
  return (key: string, params?: Record<string, string | number>) =>
    interpolate(dict[key] ?? key, params);
}

describe('大老二前端模組、雙語字典與樣式隔離', () => {
  it('[CARDKIT-09] zh-TW 與 en 雙語鍵 100% 一致、無空白值，且所有宣告鍵皆存在', () => {
    const zhKeys = Object.keys(BIG_TWO_MESSAGES['zh-TW']).sort();
    const enKeys = Object.keys(BIG_TWO_MESSAGES.en).sort();
    expect(zhKeys).toEqual(enKeys);
    expect(zhKeys.length).toBeGreaterThan(40);

    for (const locale of ['zh-TW', 'en'] as const) {
      for (const [k, v] of Object.entries(BIG_TWO_MESSAGES[locale])) {
        expect(k.startsWith('big-two.'), `key ${k} must start with big-two.`).toBe(true);
        expect(v.trim().length, `empty value for ${locale}:${k}`).toBeGreaterThan(0);
      }
    }

    // 檢查規則模組、選項欄位與統計鍵引用的所有 i18n key 皆完整收錄
    const requiredKeys: string[] = [
      bigTwoClient.nameKey,
      bigTwoClient.taglineKey ?? '',
      ...bigTwo.rulesets.map((r) => r.nameKey),
      ...(bigTwo.statKeys ?? []).map((s) => s.labelKey),
    ];
    for (const field of BIG_TWO_OPTION_FIELDS) {
      requiredKeys.push(field.labelKey);
      if (field.type === 'select') {
        for (const opt of field.options) requiredKeys.push(opt.labelKey);
      }
    }
    for (const key of requiredKeys) {
      expect(BIG_TWO_MESSAGES['zh-TW'][key], `missing zh-TW key ${key}`).toBeTruthy();
      expect(BIG_TWO_MESSAGES.en[key], `missing en key ${key}`).toBeTruthy();
    }
  });

  it('[CARDKIT-09] optionFields 僅使用 select 與 boolean，且預設值通過 optionsSchema 驗證', () => {
    const defaults: Record<string, unknown> = {};
    for (const field of BIG_TWO_OPTION_FIELDS) {
      expect(['select', 'boolean', undefined]).toContain(field.type);
      defaults[field.key] = field.default;
    }
    expect(optionsSchema.parse(defaults)).toEqual({
      suitOrder: 'taiwan',
      mustStartClubThree: true,
    });
  });

  it('[CARDKIT-09] BigTwoTable、RulesHelp 與 ResultsSummary 可正確渲染於雙語與重播視角', () => {
    const s = bigTwo.setup(CLASSIC_RULESET_ID, {}, 4, seedBytes(5));
    const activeSeat = s.climbing.turnSeat;
    const view = bigTwo.view(s, seatViewer(activeSeat));
    const legal = bigTwo.legal(view, activeSeat);
    const seats = [0, 1, 2, 3].map((seat) => ({
      seat,
      name: `Player ${seat + 1}`,
      userId: `u${seat}`,
      bot: null,
      connected: true,
      autopilot: false,
      left: false,
    }));

    for (const locale of ['zh-TW', 'en'] as const) {
      const t = makeT(locale);
      const tableHtml = renderToStaticMarkup(
        <BigTwoTable
          view={view}
          viewer={seatViewer(activeSeat)}
          legal={legal}
          pending={bigTwo.pending(s)}
          deadlines={{}}
          banks={{}}
          events={[]}
          eventSeq={0}
          queued={null}
          seats={seats}
          locale={locale}
          t={t}
          serverNow={() => Date.now()}
          send={async () => ({ ok: true })}
          mode="live"
        />,
      );
      expect(tableHtml).toContain('b2-table');
      expect(tableHtml).toContain('cgk-hand');

      const helpHtml = renderToStaticMarkup(<RulesHelp locale={locale} t={t} />);
      expect(helpHtml).toContain('b2-help');

      // 重播全知視角
      const replayView = bigTwo.view(s, OMNISCIENT);
      const replayHtml = renderToStaticMarkup(
        <BigTwoTable
          view={replayView}
          viewer={OMNISCIENT}
          legal={[]}
          pending={[]}
          deadlines={{}}
          banks={{}}
          events={[]}
          eventSeq={0}
          queued={null}
          seats={seats}
          locale={locale}
          t={t}
          serverNow={() => Date.now()}
          send={async () => ({ ok: true })}
          mode="replay"
        />,
      );
      expect(replayHtml).toContain('b2-open-hands');

      // 結算摘要元件
      const summaryHtml = renderToStaticMarkup(
        <ResultsSummary
          outcome={{
            seats: [
              { seat: 0, team: 'p0', result: 'win' },
              { seat: 1, team: 'p1', result: 'loss' },
              { seat: 2, team: 'p2', result: 'loss' },
              { seat: 3, team: 'p3', result: 'loss' },
            ],
            stats: {
              0: { score: 63, cardsLeft: 0 },
              1: { score: -40, cardsLeft: 10 },
              2: { score: -20, cardsLeft: 5 },
              3: { score: -3, cardsLeft: 3 },
            },
            summaryKey: 'big-two.end.summary',
          }}
          seats={seats}
          locale={locale}
          t={t}
        />,
      );
      expect(summaryHtml).toContain('b2-results');
      expect(summaryHtml).toContain('+63');
      expect(summaryHtml).toContain('-40');
    }
  });

  it('[CARDKIT-09] table.css 嚴格限定於 .b2-* 命名空間，不洩漏全域選擇器', () => {
    const cssPath = fileURLToPath(new URL('./table.css', import.meta.url));
    const css = readFileSync(cssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = Array.from(css.matchAll(/([^{}@]+)\{/g)).map((m) => m[1]!.trim());
    expect(selectors.length).toBeGreaterThan(10);
    for (const sel of selectors) {
      for (const part of sel.split(',')) {
        expect(part.trim().startsWith('.b2-'), `selector "${part.trim()}" must use .b2-* prefix`).toBe(true);
      }
    }
  });
});
