import type { Outcome } from '@platform/game-sdk';
import type { PublicConfig, RoomSettings } from '@platform/protocol';
import { usePlatformHost, type GameClientModule } from '@platform/ui-kit';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

type GamesMod = typeof import('./games');
type StoreMod = typeof import('./state/store');
type TablesMod = typeof import('./i18n/tables');
type RoomSettingsMod = typeof import('./components/RoomSettingsForm');
type ResultsDialogMod = typeof import('./components/ResultsDialog');
type ChatPanelMod = typeof import('./components/ChatPanel');
type MatchMod = typeof import('./pages/Match');
type RoomMod = typeof import('./pages/Room');
type ReplayMod = typeof import('./pages/Replay');
type SafetyPillMod = typeof import('./components/PlatformSafetyPill');
type ErrorBoundaryMod = typeof import('./components/GameErrorBoundary');
type HomeMod = typeof import('./pages/Home');
type PlatformHomeMod = typeof import('./pages/PlatformHome');
type RulesMod = typeof import('./pages/Rules');
type LeaderboardMod = typeof import('./pages/Leaderboard');
type AdminMod = typeof import('./pages/Admin');
type AppMod = typeof import('./app/App');

let gamesMod: GamesMod;
let storeMod: StoreMod;
let tablesMod: TablesMod;
let RoomSettingsFormMod: RoomSettingsMod;
let ResultsDialogMod: ResultsDialogMod;
let ChatPanelMod: ChatPanelMod;
let MatchMod: MatchMod;
let RoomMod: RoomMod;
let ReplayMod: ReplayMod;
let SafetyPillMod: SafetyPillMod;
let ErrorBoundaryMod: ErrorBoundaryMod;
let HomeMod: HomeMod;
let PlatformHomeMod: PlatformHomeMod;
let RulesMod: RulesMod;
let LeaderboardMod: LeaderboardMod;
let AdminMod: AdminMod;
let AppMod: AppMod;

const registeredClients: string[] = [];

beforeAll(async () => {
  vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined, scrollTo: () => undefined });
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost', origin: 'http://localhost', pathname: '/', search: '', href: 'http://localhost/' });
  vi.stubGlobal('CSS', { escape: (s: string) => s });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));

  gamesMod = await import('./games');
  storeMod = await import('./state/store');
  tablesMod = await import('./i18n/tables');
  RoomSettingsFormMod = await import('./components/RoomSettingsForm');
  ResultsDialogMod = await import('./components/ResultsDialog');
  ChatPanelMod = await import('./components/ChatPanel');
  MatchMod = await import('./pages/Match');
  RoomMod = await import('./pages/Room');
  ReplayMod = await import('./pages/Replay');
  SafetyPillMod = await import('./components/PlatformSafetyPill');
  ErrorBoundaryMod = await import('./components/GameErrorBoundary');
  HomeMod = await import('./pages/Home');
  PlatformHomeMod = await import('./pages/PlatformHome');
  RulesMod = await import('./pages/Rules');
  LeaderboardMod = await import('./pages/Leaderboard');
  AdminMod = await import('./pages/Admin');
  AppMod = await import('./app/App');
});

afterEach(() => {
  location.pathname = '/';
  location.search = '';
  location.href = 'http://localhost/';
  for (const id of registeredClients.splice(0)) {
    delete gamesMod.GAME_CLIENTS[id];
    delete gamesMod.GAME_RULES[id];
    gamesMod.registerGameStyles(id, []);
  }
});

function registerMockGame(id: string, clientOverrides: Partial<GameClientModule> = {}, messages?: Record<'zh-TW' | 'en', Record<string, string>>) {
  registeredClients.push(id);
  const msgs = messages ?? { 'zh-TW': { [`${id}.name`]: id }, en: { [`${id}.name`]: id } };
  const dummyRule = {
    id,
    rulesVersion: '1',
    rulesets: [],
    commandSchema: {} as never,
    setup: () => ({}),
    pending: () => [],
    apply: () => ({ ok: true as const, state: {}, events: [] }),
    view: () => ({}),
    redact: (e: unknown) => e,
    onTimeout: () => ({}),
    outcome: () => null,
    hiddenFacts: () => [],
  };
  gamesMod.registerGame({
    client: {
      id,
      nameKey: `${id}.name`,
      Table: () => <div data-testid={`${id}-table`} />,
      RulesHelp: () => <div />,
      messages: msgs,
      preload: async () => undefined,
      ...clientOverrides,
    },
    rules: [dummyRule],
  });
  tablesMod.registerMessages(msgs);
}

function setBaseStore(games: PublicConfig['games']) {
  storeMod.setState({
    me: { id: 'u1', name: 'Alice', kind: 'member', role: 'admin', emailVerified: true, credentials: ['password'], pendingEmail: null, attributes: {} },
    config: { platform: { name: 'DDDDD' }, oauth: { google: false, discord: false }, email: true, games },
    conn: 'open',
    locale: 'zh-TW',
    chat: {},
    muted: [],
    queue: { queued: false },
    fullbleed: false,
    forceShell: false,
  });
}

describe('平台前端外殼一般化（ROOM-11 系列、PKG-06b/06c、CHAT-02a、RATE-03b/03c）', () => {
  it('[ROOM-11][ROOM-11a][ROOM-11b][ROOM-11c][ROOM-11f] 設定表單分組、單選枚舉與規則組切換重設、電腦等級過濾與預設值', () => {
    registerMockGame(
      'catan',
      {
        optionFields: [
          {
            key: 'boardLayout',
            labelKey: 'catan.opt.layout',
            type: 'select',
            default: 'random',
            options: [
              { value: 'fixed', labelKey: 'catan.opt.layout.fixed', rulesets: ['catan/base@1'] },
              { value: 'random', labelKey: 'catan.opt.layout.random' },
            ],
          },
          { key: 'friendlyRobber', labelKey: 'catan.opt.robber', default: false, rulesets: ['catan/exp@1'] },
        ],
      },
      {
        'zh-TW': {
          'catan.name': '卡坦島',
          'catan.group.base': '基礎版',
          'catan.group.exp': '擴充版',
          'catan.rs.base': '基本 3-4 人',
          'catan.rs.exp': '海員擴充',
          'catan.opt.layout': '版圖配置',
          'catan.opt.layout.fixed': '固定',
          'catan.opt.layout.random': '隨機',
          'catan.opt.robber': '友善強盜',
        },
        en: {
          'catan.name': 'Catan',
          'catan.group.base': 'Base',
          'catan.group.exp': 'Expansion',
          'catan.rs.base': 'Base 3-4P',
          'catan.rs.exp': 'Seafarers',
          'catan.opt.layout': 'Board layout',
          'catan.opt.layout.fixed': 'Fixed',
          'catan.opt.layout.random': 'Random',
          'catan.opt.robber': 'Friendly robber',
        },
      },
    );

    const cfg: PublicConfig = {
      platform: { name: 'DDDDD' },
      oauth: { google: false, discord: false },
      email: true,
      games: [
        {
          id: 'catan',
          rulesVersion: '1',
          rulesets: [
            { id: 'catan/base@1', family: 'catan/base', nameKey: 'catan.rs.base', seats: { min: 3, max: 4 }, rankedEligible: true, groupKey: 'catan.group.base', botLevels: ['easy', 'normal', 'hard'], defaultTiming: 'untimed' },
            { id: 'catan/exp@1', family: 'catan/exp', nameKey: 'catan.rs.exp', seats: { min: 3, max: 4 }, rankedEligible: false, groupKey: 'catan.group.exp', botLevels: ['easy', 'normal'], quickMatchEligible: false },
          ],
          playerFields: [],
          statKeys: [],
          season: { id: 'catan:s1', name: 'S1' },
          external: null,
        },
      ],
    };
    setBaseStore(cfg.games);

    // [ROOM-11f] defaultSettings 採用規則組預設計時檔位與預設選項，並夾限傳入的 seats
    const def = RoomSettingsFormMod.defaultSettings(cfg, { gameId: 'catan' });
    expect(def.timing).toBe('untimed');
    expect(def.gameOptions).toEqual({ boardLayout: 'random' });
    expect(RoomSettingsFormMod.defaultSettings(cfg, { gameId: 'catan', seats: 6 }).seats).toBe(4);
    expect(
      RoomSettingsFormMod.defaultSettings(
        {
          ...cfg,
          games: [{ ...cfg.games[0]!, rulesets: [{ id: 'catan/six@1', family: 'catan/six', nameKey: 'catan.rs.base', seats: { min: 6, max: 6 }, rankedEligible: false }] }],
        },
        { gameId: 'catan', seats: 4 },
      ).seats,
    ).toBe(6);

    // [ROOM-11b] 從 base（選 fixed）切換至 exp 時，不合法的 fixed 重設為 random，且顯示 friendlyRobber；
    // 若新規則組依 defaultsByRuleset 指定不同預設（例如 custom），不保留失效舊值時會採用該規則組預設
    const switched = RoomSettingsFormMod.resolveOptionsForRuleset(gamesMod.GAME_CLIENTS.catan!.optionFields, 'catan/exp@1', { boardLayout: 'fixed' });
    expect(switched).toEqual({ boardLayout: 'random', friendlyRobber: false });
    const withRulesetDefaults = RoomSettingsFormMod.resolveOptionsForRuleset(
      [
        {
          key: 'mode',
          labelKey: 'catan.opt.layout',
          type: 'select',
          default: 'fixed',
          defaultsByRuleset: { 'catan/exp@1': 'official' },
          options: [
            { value: 'fixed', labelKey: 'catan.opt.layout.fixed', rulesets: ['catan/base@1'] },
            { value: 'random', labelKey: 'catan.opt.layout.random' },
            { value: 'official', labelKey: 'catan.opt.layout.random', rulesets: ['catan/exp@1'] },
          ],
        },
      ],
      'catan/exp@1',
      { mode: 'fixed' },
    );
    expect(withRulesetDefaults).toEqual({ mode: 'official' });
    expect(RoomSettingsFormMod.fallbackBotLevel('hard', ['easy', 'normal'])).toBe('normal');

    const val: RoomSettings = { ...def, rulesetId: 'catan/exp@1', gameOptions: switched };
    const html = renderToStaticMarkup(
      <RoomSettingsFormMod.RoomSettingsForm value={val} onChange={() => undefined} config={cfg} canRanked />,
    );
    expect(html).toContain('<optgroup label="基礎版">');
    expect(html).toContain('<optgroup label="擴充版">');
    expect(html).toContain('版圖配置');
    expect(html).toContain('友善強盜');
    expect(html).not.toContain('>固定</option>');
    expect(html).toContain('>隨機</option>');
    expect(html).not.toContain('高級電腦');
  });

  it('[ROOM-11d][ROOM-11e] 遊戲大廳依 quickMatchEligible 與 rankedEligible 隱藏或停用快速配對與積分切換', () => {
    registerMockGame('casual', {}, {
      'zh-TW': { 'casual.name': '純休閒', 'casual.rs.1': '一般', 'casual.rs.2': '不配對' },
      en: { 'casual.name': 'Casual', 'casual.rs.1': 'Standard', 'casual.rs.2': 'No QM' },
    });
    const noQmGame: PublicConfig['games'][number] = {
      id: 'casual',
      rulesVersion: '1',
      rulesets: [{ id: 'casual/noqm@1', family: 'casual/noqm', nameKey: 'casual.rs.2', seats: { min: 2, max: 4 }, rankedEligible: false, quickMatchEligible: false, botLevels: ['easy'] }],
      playerFields: [],
      statKeys: [],
      season: null,
      external: null,
    };
    setBaseStore([noQmGame]);
    const noQmHtml = renderToStaticMarkup(<HomeMod.GameHome gameId="casual" />);
    expect(noQmHtml).not.toContain('開始排隊');
    expect(noQmHtml).not.toContain('高級電腦');

    const casualQmGame: PublicConfig['games'][number] = {
      id: 'casual',
      rulesVersion: '1',
      rulesets: [
        { id: 'casual/qm@1', family: 'casual/qm', nameKey: 'casual.rs.1', seats: { min: 2, max: 4 }, rankedEligible: false, quickMatchEligible: true },
        { id: 'casual/noqm@1', family: 'casual/noqm', nameKey: 'casual.rs.2', seats: { min: 2, max: 4 }, rankedEligible: false, quickMatchEligible: false },
      ],
      playerFields: [],
      statKeys: [],
      season: null,
      external: null,
    };
    setBaseStore([casualQmGame]);
    const qmHtml = renderToStaticMarkup(<HomeMod.GameHome gameId="casual" />);
    expect(qmHtml).toContain('開始排隊');
    expect(qmHtml).toContain('此遊戲目前只提供休閒對局');
  });

  it('[PKG-06b] ResultsDialog 移除 Fogport 硬編碼欄位，依 statKeys 動態呈現並渲染 ResultsSummary 插槽', () => {
    registerMockGame(
      'catan',
      {
        ResultsSummary: ({ outcome }) => <div data-testid="custom-summary">自訂摘要:{outcome.summaryKey}</div>,
      },
      {
        'zh-TW': { 'catan.name': '卡坦島', 'catan.stat.vp': '總分', 'catan.stat.settlements': '村莊數', 'catan.end.win': '勝利摘要' },
        en: { 'catan.name': 'Catan', 'catan.stat.vp': 'VP', 'catan.stat.settlements': 'Settlements', 'catan.end.win': 'Win' },
      },
    );
    const game: PublicConfig['games'][number] = {
      id: 'catan',
      rulesVersion: '1',
      rulesets: [{ id: 'catan/base@1', family: 'catan/base', nameKey: 'catan.name', seats: { min: 3, max: 4 }, rankedEligible: false }],
      playerFields: [],
      statKeys: [
        { key: 'vp', kind: 'number', labelKey: 'catan.stat.vp' },
        { key: 'settlements', kind: 'number', labelKey: 'catan.stat.settlements' },
      ],
      season: null,
      external: null,
    };
    setBaseStore([game]);

    const outcome: Outcome = {
      summaryKey: 'catan.end.win',
      seats: [
        { seat: 0, result: 'win', team: 'p0' },
        { seat: 1, result: 'loss', team: 'p1' },
      ],
      stats: { 0: { vp: 10, settlements: 4 }, 1: { vp: 7, settlements: 2 } },
    };
    const html = renderToStaticMarkup(
      <ResultsDialogMod.ResultsDialog
        end={{ matchId: 'm1', status: 'finished', outcome, ratings: null, achievements: [] }}
        match={{
          type: 'view',
          matchId: 'm1',
          roomId: 'r1',
          gameId: 'catan',
          rulesVersion: '1',
          rulesetId: 'catan/base@1',
          version: 1,
          viewer: { kind: 'seat', seat: 0 },
          view: {},
          pending: [],
          deadlines: {},
          banks: {},
          queued: null,
          autopass: false,
          presence: [],
          seats: [
            { seat: 0, userId: 'u1', bot: null, name: 'Alice' },
            { seat: 1, userId: 'u2', bot: null, name: 'Bob' },
          ],
          status: 'finished',
          events: [],
          eventSeq: 0,
        }}
        isHost
        onClose={() => undefined}
        onRematch={() => undefined}
      />,
    );
    expect(html).toContain('自訂摘要:catan.end.win');
    expect(html).toContain('總分');
    expect(html).toContain('村莊數');
    expect(html).toContain('10');
    expect(html).not.toContain('身分');
    expect(html).not.toContain('人物');
    expect(html).not.toContain('積分變化');
  });

  it('[PKG-06c] MatchView 只在 supportsAutopass 為 true 時顯示自動略過開關', () => {
    registerMockGame('withap', { supportsAutopass: true });
    registerMockGame('noap', { supportsAutopass: false });
    const makeMatch = (gameId: string) => {
      const room = {
        id: 'r1',
        code: 'ABC234',
        hostId: 'u1',
        settings: { gameId, rulesetId: `${gameId}/1`, seats: 2, visibility: 'public' as const, ranked: false, timing: 'standard' as const, windowMode: 'standard' as const, botFill: null, spectators: true, gameOptions: {} },
        state: 'playing' as const,
        seats: [],
        spectators: [],
        matchId: 'm1',
        lastMatchId: null,
        blockedKey: null,
        quick: false,
        resume: null,
      };
      const match = {
        type: 'view' as const,
        matchId: 'm1',
        roomId: 'r1',
        gameId,
        rulesVersion: '1',
        rulesetId: `${gameId}/1`,
        version: 0,
        viewer: { kind: 'seat' as const, seat: 0 },
        view: {},
        pending: [],
        deadlines: {},
        banks: {},
        queued: null,
        autopass: false,
        presence: [],
        seats: [{ seat: 0, userId: 'u1', bot: null, name: 'Alice' }],
        status: 'playing' as const,
        events: [],
        eventSeq: 0,
      };
      return renderToStaticMarkup(<MatchMod.MatchView room={room} match={match} end={null} onDismissEnd={() => undefined} />);
    };
    setBaseStore([]);
    expect(makeMatch('withap')).toContain('自動略過所有回應');
    expect(makeMatch('noap')).not.toContain('自動略過所有回應');
  });

  it('[CHAT-02a] ChatPanel 依 gameId 渲染遊戲專屬快捷短語並正確翻譯，未宣告時退回通用短語', () => {
    registerMockGame('catan', { quickPhrases: ['trade'] }, {
      'zh-TW': { 'catan.name': '卡坦島', 'catan.phrase.trade': '要交易嗎？' },
      en: { 'catan.name': 'Catan', 'catan.phrase.trade': 'Trade?' },
    });
    setBaseStore([
      { id: 'catan', rulesVersion: '1', rulesets: [], playerFields: [], statKeys: [], season: null, quickPhrases: ['trade'], external: null },
      { id: 'sample', rulesVersion: '1', rulesets: [], playerFields: [], statKeys: [], season: null, external: null },
    ]);
    const customHtml = renderToStaticMarkup(<ChatPanelMod.ChatPanel roomId="r1" gameId="catan" />);
    expect(customHtml).toContain('要交易嗎？');
    expect(customHtml).not.toContain('你好');
    const defaultHtml = renderToStaticMarkup(<ChatPanelMod.ChatPanel roomId="r2" gameId="sample" />);
    expect(defaultHtml).toContain('你好');
    expect(defaultHtml).not.toContain('我相信你');

    // config.games 有該遊戲但未宣告 quickPhrases 時，即使前端 client 單方面宣告 quickPhrases 也不應覆蓋伺服器契約
    registerMockGame('mismatch', { quickPhrases: ['secret'] }, {
      'zh-TW': { 'mismatch.name': 'M', 'mismatch.phrase.secret': '未授權短語' },
      en: { 'mismatch.name': 'M', 'mismatch.phrase.secret': 'Secret' },
    });
    setBaseStore([{ id: 'mismatch', rulesVersion: '1', rulesets: [], playerFields: [], statKeys: [], season: null, external: null }]);
    const mismatchHtml = renderToStaticMarkup(<ChatPanelMod.ChatPanel roomId="r3" gameId="mismatch" />);
    expect(mismatchHtml).toContain('你好');
    expect(mismatchHtml).not.toContain('未授權短語');
  });

  it('[RATE-03b][RATE-03c] 排行榜與管理員賽季面板隔離無積分局遊戲並讀取各遊戲自身的 season', () => {
    registerMockGame('casual', {}, { 'zh-TW': { 'casual.name': '純休閒遊戲' }, en: { 'casual.name': 'Casual Game' } });
    registerMockGame('ranked', {}, { 'zh-TW': { 'ranked.name': '積分遊戲' }, en: { 'ranked.name': 'Ranked Game' } });

    const casualOnly: PublicConfig['games'] = [
      { id: 'casual', rulesVersion: '1', rulesets: [{ id: 'c/1', family: 'c', nameKey: 'casual.name', seats: { min: 2, max: 4 }, rankedEligible: false }], playerFields: [], statKeys: [], season: null, external: null },
    ];
    setBaseStore(casualOnly);
    expect(renderToStaticMarkup(<AppMod.TopBar />)).not.toContain('href="/leaderboard"');
    const lbEmpty = renderToStaticMarkup(<LeaderboardMod.Leaderboard />);
    expect(lbEmpty).toContain('目前沒有開放積分的遊戲');
    const admCasual = renderToStaticMarkup(<AdminMod.Admin />);
    expect(admCasual).toContain('目前沒有開放積分的遊戲');
    expect(admCasual).not.toContain('開始下一個賽季');

    const mixed: PublicConfig['games'] = [
      ...casualOnly,
      { id: 'ranked', rulesVersion: '1', rulesets: [{ id: 'r/1', family: 'r', nameKey: 'ranked.name', seats: { min: 2, max: 4 }, rankedEligible: true }], playerFields: [], statKeys: [], season: { id: 'ranked:s3', name: 'S3' }, external: null },
    ];
    setBaseStore(mixed);
    expect(renderToStaticMarkup(<AppMod.TopBar />)).toContain('href="/leaderboard"');
    const admMixed = renderToStaticMarkup(<AdminMod.Admin />);
    expect(admMixed).toContain('S3');
    expect(admMixed).toContain('開始下一個賽季');
    expect(admMixed).not.toContain('純休閒遊戲');
  });

  it('TopBar 移除全域 /rules，並在積分遊戲路由下讓排行榜連結帶入該遊戲 gameId', () => {
    registerMockGame('alpha', {}, { 'zh-TW': { 'alpha.name': '甲遊戲' }, en: { 'alpha.name': 'Alpha' } });
    registerMockGame('beta', {}, { 'zh-TW': { 'beta.name': '乙遊戲' }, en: { 'beta.name': 'Beta' } });
    const games: PublicConfig['games'] = [
      { id: 'alpha', rulesVersion: '1', rulesets: [{ id: 'a/1', family: 'a', nameKey: 'alpha.name', seats: { min: 2, max: 4 }, rankedEligible: true }], playerFields: [], statKeys: [], season: { id: 'alpha:s1', name: 'S1' }, external: null },
      { id: 'beta', rulesVersion: '1', rulesets: [{ id: 'b/1', family: 'b', nameKey: 'beta.name', seats: { min: 2, max: 4 }, rankedEligible: false }], playerFields: [], statKeys: [], season: null, external: null },
    ];
    setBaseStore(games);

    location.pathname = '/';
    const homeBar = renderToStaticMarkup(<AppMod.TopBar />);
    expect(homeBar).not.toContain('href="/rules"');
    expect(homeBar).toContain('href="/leaderboard"');
    expect(homeBar).not.toContain('href="/leaderboard?gameId=');

    location.pathname = '/alpha';
    const alphaBar = renderToStaticMarkup(<AppMod.TopBar />);
    expect(alphaBar).not.toContain('href="/rules"');
    expect(alphaBar).toContain('href="/leaderboard?gameId=alpha"');

    location.pathname = '/alpha/rules';
    const alphaRulesBar = renderToStaticMarkup(<AppMod.TopBar />);
    expect(alphaRulesBar).toContain('href="/leaderboard?gameId=alpha"');

    location.pathname = '/beta';
    const betaBar = renderToStaticMarkup(<AppMod.TopBar />);
    expect(betaBar).toContain('href="/leaderboard"');
    expect(betaBar).not.toContain('href="/leaderboard?gameId=beta"');
  });

  it('PlatformHome 有積分遊戲時內嵌可切換排行榜並提供規則按鈕，無積分遊戲時不渲染也不發起排行榜請求', () => {
    registerMockGame('alpha', {}, { 'zh-TW': { 'alpha.name': '甲遊戲' }, en: { 'alpha.name': 'Alpha' } });
    registerMockGame('beta', {}, { 'zh-TW': { 'beta.name': '乙遊戲' }, en: { 'beta.name': 'Beta' } });
    registerMockGame('casual', {}, { 'zh-TW': { 'casual.name': '純休閒' }, en: { 'casual.name': 'Casual' } });

    const fetchMock = vi.mocked(fetch);
    fetchMock.mockClear();

    // 無積分遊戲時：不渲染排行榜面板，也不呼叫 /api/leaderboard（RATE-03c）
    setBaseStore([
      { id: 'casual', rulesVersion: '1', rulesets: [{ id: 'c/1', family: 'c', nameKey: 'casual.name', seats: { min: 2, max: 4 }, rankedEligible: false }], playerFields: [], statKeys: [], season: null, external: null },
    ]);
    const casualHome = renderToStaticMarkup(<PlatformHomeMod.PlatformHome />);
    expect(casualHome).toContain('href="/casual/rules"');
    expect(casualHome).toContain('href="/casual"');
    expect(casualHome).not.toContain('排行榜');
    expect(casualHome).not.toContain('role="tablist"');
    expect(fetchMock).not.toHaveBeenCalled();

    // 多款積分遊戲時：渲染內嵌排行榜、遊戲切換分頁與完整排行榜連結
    setBaseStore([
      { id: 'alpha', rulesVersion: '1', rulesets: [{ id: 'a/1', family: 'a', nameKey: 'alpha.name', seats: { min: 2, max: 4 }, rankedEligible: true }], playerFields: [], statKeys: [], season: { id: 'alpha:s1', name: 'S1' }, external: null },
      { id: 'beta', rulesVersion: '1', rulesets: [{ id: 'b/1', family: 'b', nameKey: 'beta.name', seats: { min: 2, max: 4 }, rankedEligible: true }], playerFields: [], statKeys: [], season: { id: 'beta:s1', name: 'S1' }, external: null },
      { id: 'casual', rulesVersion: '1', rulesets: [{ id: 'c/1', family: 'c', nameKey: 'casual.name', seats: { min: 2, max: 4 }, rankedEligible: false }], playerFields: [], statKeys: [], season: null, external: { playUrl: 'https://ext.example/play', messages: { 'zh-TW': {}, en: {} } } },
    ]);
    const rankedHome = renderToStaticMarkup(<PlatformHomeMod.PlatformHome />);
    expect(rankedHome).toContain('排行榜');
    expect(rankedHome).toContain('role="tablist"');
    expect(rankedHome).toContain('aria-selected="true"');
    expect(rankedHome).toContain('href="/leaderboard?gameId=alpha"');
    expect(rankedHome).toContain('href="/alpha/rules"');
    expect(rankedHome).toContain('href="/beta/rules"');
    // 外接遊戲不顯示規則連結，也不出現在積分排行榜分頁
    expect(rankedHome).not.toContain('href="/casual/rules"');
    expect(rankedHome).not.toContain('>純休閒</button>');
  });

  it('GameHome 與 /<gameId>/rules 顯示單一遊戲子導覽，/rules 改為分頁切換單款遊戲規則而非垂直堆疊', () => {
    registerMockGame(
      'alpha',
      { RulesHelp: () => <div data-testid="alpha-rules">甲遊戲規則正文</div> },
      { 'zh-TW': { 'alpha.name': '甲遊戲', 'alpha.rs': '標準' }, en: { 'alpha.name': 'Alpha', 'alpha.rs': 'Std' } },
    );
    registerMockGame(
      'beta',
      { RulesHelp: () => <div data-testid="beta-rules">乙遊戲規則正文</div> },
      { 'zh-TW': { 'beta.name': '乙遊戲', 'beta.rs': '休閒' }, en: { 'beta.name': 'Beta', 'beta.rs': 'Casual' } },
    );
    setBaseStore([
      { id: 'alpha', rulesVersion: '1', rulesets: [{ id: 'a/1', family: 'a', nameKey: 'alpha.rs', seats: { min: 2, max: 4 }, rankedEligible: true }], playerFields: [], statKeys: [], season: { id: 'alpha:s1', name: 'S1' }, external: null },
      { id: 'beta', rulesVersion: '1', rulesets: [{ id: 'b/1', family: 'b', nameKey: 'beta.rs', seats: { min: 2, max: 4 }, rankedEligible: false }], playerFields: [], statKeys: [], season: null, external: null },
    ]);

    const lobbyHtml = renderToStaticMarkup(<HomeMod.GameHome gameId="alpha" />);
    expect(lobbyHtml).toContain('class="game-subnav"');
    expect(lobbyHtml).toContain('遊戲大廳');
    expect(lobbyHtml).toContain('遊戲規則');
    expect(lobbyHtml).toContain('排行榜');
    expect(lobbyHtml).toContain('href="/alpha/rules"');
    expect(lobbyHtml).toContain('href="/leaderboard?gameId=alpha"');

    // 無積分規則組的遊戲大廳子導覽不顯示排行榜連結
    const casualLobbyHtml = renderToStaticMarkup(<HomeMod.GameHome gameId="beta" />);
    expect(casualLobbyHtml).toContain('遊戲大廳');
    expect(casualLobbyHtml).toContain('遊戲規則');
    expect(casualLobbyHtml).not.toContain('href="/leaderboard?gameId=beta"');

    // /<gameId>/rules 顯示該遊戲標題、子導覽，且只渲染該遊戲規則
    const alphaRulesHtml = renderToStaticMarkup(<RulesMod.Rules gameId="alpha" />);
    expect(alphaRulesHtml).toContain('class="game-subnav"');
    expect(alphaRulesHtml).toContain('遊戲大廳');
    expect(alphaRulesHtml).toContain('遊戲規則');
    expect(alphaRulesHtml).toContain('排行榜');
    expect(alphaRulesHtml).toContain('甲遊戲規則正文');
    expect(alphaRulesHtml).not.toContain('乙遊戲規則正文');

    // 直接造訪 /rules：顯示分頁切換器，預設只渲染第一款遊戲規則，不垂直堆疊全部遊戲
    location.pathname = '/rules';
    location.search = '';
    const allRulesDefaultHtml = renderToStaticMarkup(<RulesMod.Rules />);
    expect(allRulesDefaultHtml).toContain('role="tablist"');
    expect(allRulesDefaultHtml).toContain('甲遊戲規則正文');
    expect(allRulesDefaultHtml).not.toContain('乙遊戲規則正文');

    // /rules?gameId=beta 只渲染 beta 的規則
    location.search = '?gameId=beta';
    const allRulesBetaHtml = renderToStaticMarkup(<RulesMod.Rules />);
    expect(allRulesBetaHtml).toContain('role="tablist"');
    expect(allRulesBetaHtml).toContain('乙遊戲規則正文');
    expect(allRulesBetaHtml).not.toContain('甲遊戲規則正文');
  });
});


describe('SDK 6.1 三階 UI Presets（shell / immersive / custom）、ErrorBoundary 降級與安全出口', () => {
  const makeRoom = (gameId: string, state: 'waiting' | 'playing' | 'finished' = 'waiting') => ({
    id: 'r1',
    code: 'ABCD',
    hostId: 'u1',
    settings: {
      gameId,
      rulesetId: `${gameId}/1`,
      seats: 2,
      visibility: 'public' as const,
      ranked: false,
      timing: 'standard' as const,
      windowMode: 'standard' as const,
      botFill: null,
      spectators: true,
      gameOptions: {},
    },
    state,
    seats: [
      { seat: 0, user: { id: 'u1', name: 'Alice', kind: 'member' as const }, bot: null, ready: true, connected: true, meta: { color: 'red' } },
      { seat: 1, user: null, bot: 'normal' as const, ready: false, connected: true, meta: { color: 'blue' } },
    ],
    spectators: [],
    matchId: state === 'playing' ? 'm1' : null,
    lastMatchId: null,
    blockedKey: null,
    quick: false,
    resume: null,
  });

  const makeMatch = (gameId: string, viewer: { kind: 'seat'; seat: number } | { kind: 'spectator' } = { kind: 'seat', seat: 0 }) => ({
    type: 'view' as const,
    matchId: 'm1',
    roomId: 'r1',
    gameId,
    rulesVersion: '1',
    rulesetId: `${gameId}/1`,
    version: 0,
    viewer,
    view: { turn: 1 },
    pending: [],
    deadlines: {},
    banks: {},
    queued: null,
    autopass: false,
    presence: [],
    seats: [
      { seat: 0, userId: 'u1', bot: null, name: 'Alice', meta: { color: 'red' } },
      { seat: 1, userId: null, bot: 'normal' as const, name: 'bot-1', meta: { color: 'blue' } },
    ],
    status: 'playing' as const,
    events: [],
    eventSeq: 0,
  });

  it('shell preset keeps standard MatchView bar and Room layout (zero regression)', () => {
    registerMockGame('legacy-shell');
    setBaseStore([{ id: 'legacy-shell', rulesVersion: '1', rulesets: [{ id: 'legacy-shell/1', family: 'l', nameKey: 'legacy-shell.name', seats: { min: 2, max: 4 }, rankedEligible: false }], playerFields: [], statKeys: [], season: null, external: null }]);
    const html = renderToStaticMarkup(<MatchMod.MatchView room={makeRoom('legacy-shell', 'playing')} match={makeMatch('legacy-shell')} end={null} onDismissEnd={() => undefined} />);
    expect(html).toContain('class="match__bar"');
    expect(html).toContain('data-testid="legacy-shell-table"');
    expect(html).not.toContain('match-immersive');
    expect(html).not.toContain('match-custom');
  });

  it('immersive preset renders RoomOptionsPanel/SeatControl slots in waiting room and fullbleed table + PlatformMenuButton in match', () => {
    registerMockGame('imm-game', {
      ui: {
        preset: 'immersive',
        RoomOptionsPanel: ({ controller }) => {
          const host = usePlatformHost();
          return <div data-testid="imm-options-slot">rulesets:{controller.availableRulesets.length}:host:{host?.room?.room.code ?? 'none'}</div>;
        },
        SeatControl: ({ seat }) => <span data-testid={`imm-seat-${seat.seat}`}>color:{String(seat.meta?.color ?? '')}</span>,
      },
    });
    const room = makeRoom('imm-game', 'waiting');
    setBaseStore([{ id: 'imm-game', rulesVersion: '1', rulesets: [{ id: 'imm-game/1', family: 'i', nameKey: 'imm-game.name', seats: { min: 2, max: 4 }, rankedEligible: false }], playerFields: [], statKeys: [], season: null, external: null }]);
    storeMod.setState({ room, match: null, end: null });

    const roomHtml = renderToStaticMarkup(<RoomMod.RoomPage roomId="r1" />);
    expect(roomHtml).toContain('data-testid="imm-options-slot"');
    expect(roomHtml).toContain('host:ABCD');
    expect(roomHtml).toContain('data-testid="imm-seat-0"');
    expect(roomHtml).toContain('color:red');
    expect(roomHtml).toContain('data-testid="imm-seat-1"');
    expect(roomHtml).toContain('color:blue');

    const matchHtml = renderToStaticMarkup(<MatchMod.MatchView room={makeRoom('imm-game', 'playing')} match={makeMatch('imm-game', { kind: 'spectator' })} end={null} onDismissEnd={() => undefined} />);
    expect(matchHtml).toContain('class="match-immersive"');
    expect(matchHtml).toContain('data-testid="platform-menu"');
    expect(matchHtml).toContain('data-testid="platform-status-banner"');
    expect(matchHtml).toContain('data-testid="imm-game-table"');
  });

  it('custom preset renders RoomPage, MatchPage, ResultsPage and falls back cleanly when MatchPage is omitted or forceShell is active', () => {
    registerMockGame('custom-full', {
      ui: {
        preset: 'custom',
        RoomPage: ({ controller }) => <div data-testid="custom-room-page">code:{controller.room.code}</div>,
        MatchPage: ({ controller }) => <div data-testid="custom-match-page">seats:{controller.seats.length}</div>,
        ResultsPage: ({ outcome }) => <div data-testid="custom-results-page">summary:{outcome?.summaryKey}</div>,
      },
    });
    const room = makeRoom('custom-full', 'waiting');
    setBaseStore([{ id: 'custom-full', rulesVersion: '1', rulesets: [{ id: 'custom-full/1', family: 'c', nameKey: 'custom-full.name', seats: { min: 2, max: 4 }, rankedEligible: false }], playerFields: [], statKeys: [], season: null, external: null }]);
    storeMod.setState({ room, match: null, end: null });

    const roomHtml = renderToStaticMarkup(<RoomMod.RoomPage roomId="r1" />);
    expect(roomHtml).toContain('data-testid="custom-room-page"');
    expect(roomHtml).toContain('code:ABCD');

    const outcome: Outcome = { seats: [{ seat: 0, result: 'win', team: '0' }, { seat: 1, result: 'loss', team: '1' }], summaryKey: 'custom.win' };
    const end = { matchId: 'm1', status: 'finished' as const, outcome, ratings: null, achievements: [] };
    const matchHtml = renderToStaticMarkup(<MatchMod.MatchView room={makeRoom('custom-full', 'playing')} match={makeMatch('custom-full')} end={end} onDismissEnd={() => undefined} />);
    expect(matchHtml).toContain('data-testid="custom-match-page"');
    expect(matchHtml).toContain('data-testid="custom-results-page"');
    expect(matchHtml).toContain('summary:custom.win');

    // Emergency forceShell switch forces standard shell UI even for 'custom' games
    storeMod.setState({ forceShell: true });
    const safeHtml = renderToStaticMarkup(<MatchMod.MatchView room={makeRoom('custom-full', 'playing')} match={makeMatch('custom-full')} end={end} onDismissEnd={() => undefined} />);
    expect(safeHtml).toContain('class="match__bar"');
    expect(safeHtml).not.toContain('data-testid="custom-match-page"');
    expect(safeHtml).not.toContain('data-testid="custom-results-page"');

    // Omitted MatchPage in 'custom' falls back to immersive fullbleed Table + PlatformMenuButton
    storeMod.setState({ forceShell: false });
    registerMockGame('custom-partial', { ui: { preset: 'custom' } });
    const partialHtml = renderToStaticMarkup(<MatchMod.MatchView room={makeRoom('custom-partial', 'playing')} match={makeMatch('custom-partial')} end={null} onDismissEnd={() => undefined} />);
    expect(partialHtml).toContain('class="match-immersive"');
    expect(partialHtml).toContain('data-testid="platform-menu"');
  });

  it('GameErrorBoundary catches custom UI crashes and falls back to safe shell', () => {
    const onError = vi.fn();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const boundary = new ErrorBoundaryMod.GameErrorBoundary({
        fallback: <div data-testid="safe-shell-fallback" />,
        onError,
        children: <div data-testid="custom-child" />,
      });
      expect(ErrorBoundaryMod.GameErrorBoundary.getDerivedStateFromError()).toEqual({ hasError: true });
      boundary.state = { hasError: true };
      boundary.componentDidCatch(new Error('boom'), { componentStack: '' });
      expect(onError).toHaveBeenCalledTimes(1);
      const rendered = renderToStaticMarkup(boundary.render() as React.ReactElement);
      expect(rendered).toContain('data-testid="safe-shell-fallback"');
      expect(rendered).not.toContain('data-testid="custom-child"');
    } finally {
      errSpy.mockRestore();
    }
  });

  it('supports full round-trip between custom/immersive UI and safe platform shell for Room, Match, and Replay', () => {
    registerMockGame('custom-toggle', {
      ui: {
        preset: 'custom',
        RoomPage: ({ controller }) => <div data-testid="custom-room-page">room:{controller.room.code}</div>,
        MatchPage: ({ controller }) => <div data-testid="custom-match-page">mode:{controller.mode}</div>,
      },
    });
    const room = makeRoom('custom-toggle', 'waiting');
    setBaseStore([{ id: 'custom-toggle', rulesVersion: '1', rulesets: [{ id: 'custom-toggle/1', family: 'c', nameKey: 'custom-toggle.name', seats: { min: 2, max: 4 }, rankedEligible: false }], playerFields: [], statKeys: [], season: null, external: null }]);
    storeMod.setState({ room, match: null, end: null, forceShell: false, fullbleed: true, locale: 'zh-TW' });

    const client = gamesMod.GAME_CLIENTS['custom-toggle']!;
    const makeReplayCtrl = (gameId: string): import('./controllers').WebReplayController => {
      const c = gamesMod.GAME_CLIENTS[gameId]!;
      const noop = () => undefined;
      return {
        status: 'ready',
        data: {
          matchId: 'm1',
          gameId,
          rulesetId: `${gameId}/1`,
          rulesVersion: '1',
          status: 'finished',
          seed: '',
          options: {},
          seatCount: 2,
          seatInit: [{ attributes: {} }, { attributes: {} }],
          outcome: null,
          seats: [
            { seat: 0, userId: 'u1', name: 'Alice', bot: null },
            { seat: 1, userId: 'u2', name: 'Bob', bot: null },
          ],
          commands: [],
          suspensions: [],
        },
        client: c,
        stylesReady: true,
        locale: storeMod.getState().locale,
        t: (k) => k,
        replay: {
          step: 0,
          maxStep: 0,
          playing: false,
          speed: 1,
          viewerKey: 'omniscient',
          viewerOptions: [{ value: 'omniscient', label: 'Omniscient' }],
          suspensions: [],
          seek: noop,
          first: noop,
          prev: noop,
          next: noop,
          last: noop,
          togglePlay: noop,
          setSpeed: noop,
          setViewerKey: noop,
        },
        tableProps: {
          view: {},
          viewer: { kind: 'omniscient' },
          legal: [],
          pending: [],
          deadlines: {},
          banks: {},
          events: [],
          eventSeq: 0,
          queued: null,
          seats: [
            { seat: 0, userId: 'u1', name: 'Alice', bot: null, connected: true, autopilot: false, left: false },
            { seat: 1, userId: 'u2', name: 'Bob', bot: null, connected: true, autopilot: false, left: false },
          ],
          locale: storeMod.getState().locale,
          t: (k) => k,
          serverNow: Date.now,
          send: async () => ({ ok: false as const, messageKey: 'replay.readonly' }),
          mode: 'replay',
        },
      };
    };

    // 1. Initial custom mode: Room, Match, Replay all render custom UI without restore banner
    expect(renderToStaticMarkup(<RoomMod.RoomPage roomId="r1" />)).toContain('data-testid="custom-room-page"');
    expect(renderToStaticMarkup(<RoomMod.RoomPage roomId="r1" />)).not.toContain('data-testid="safe-shell-banner"');
    expect(renderToStaticMarkup(<MatchMod.MatchView room={makeRoom('custom-toggle', 'playing')} match={makeMatch('custom-toggle')} end={null} onDismissEnd={() => undefined} />)).toContain('data-testid="custom-match-page"');
    expect(renderToStaticMarkup(<ReplayMod.ReplayView matchId="m1" ctrl={makeReplayCtrl('custom-toggle')} />)).toContain('data-testid="custom-match-page"');
    expect(client.ui?.preset).toBe('custom');

    // 2. Click "Switch to safe platform UI" -> forceShell: true, fullbleed: false -> shell UI + restore banner shown
    SafetyPillMod.switchToSafeShell();
    expect(storeMod.getState().forceShell).toBe(true);
    expect(storeMod.getState().fullbleed).toBe(false);

    const safeRoomZh = renderToStaticMarkup(<RoomMod.RoomPage roomId="r1" />);
    expect(safeRoomZh).toContain('class="page room"');
    expect(safeRoomZh).not.toContain('data-testid="custom-room-page"');
    expect(safeRoomZh).toContain('data-testid="safe-shell-banner"');
    expect(safeRoomZh).toContain('data-testid="safety-restore-game-ui"');
    expect(safeRoomZh).toContain('切換回完整遊戲介面');

    const safeMatchZh = renderToStaticMarkup(<MatchMod.MatchView room={makeRoom('custom-toggle', 'playing')} match={makeMatch('custom-toggle')} end={null} onDismissEnd={() => undefined} />);
    expect(safeMatchZh).toContain('class="match__bar"');
    expect(safeMatchZh).not.toContain('data-testid="custom-match-page"');
    expect(safeMatchZh).toContain('data-testid="safe-shell-banner"');
    expect(safeMatchZh).toContain('data-testid="safety-restore-game-ui"');

    const safeReplayZh = renderToStaticMarkup(<ReplayMod.ReplayView matchId="m1" ctrl={makeReplayCtrl('custom-toggle')} />);
    expect(safeReplayZh).toContain('class="match replay"');
    expect(safeReplayZh).not.toContain('data-testid="custom-match-page"');
    expect(safeReplayZh).toContain('data-testid="safe-shell-banner"');
    expect(safeReplayZh).toContain('data-testid="safety-restore-game-ui"');

    // Verify English i18n labels on restore banner
    storeMod.setState({ locale: 'en' });
    const safeMatchEn = renderToStaticMarkup(<MatchMod.MatchView room={makeRoom('custom-toggle', 'playing')} match={makeMatch('custom-toggle')} end={null} onDismissEnd={() => undefined} />);
    expect(safeMatchEn).toContain('Currently using the safe platform UI');
    expect(safeMatchEn).toContain('Switch back to full game UI');

    // 3. Click "Switch back to full game UI" -> forceShell: false -> restores custom UI on Room, Match, Replay
    const resetCrash = vi.fn();
    SafetyPillMod.restoreFullGameUi(resetCrash);
    expect(resetCrash).toHaveBeenCalledTimes(1);
    expect(storeMod.getState().forceShell).toBe(false);

    const restoredRoom = renderToStaticMarkup(<RoomMod.RoomPage roomId="r1" />);
    expect(restoredRoom).toContain('data-testid="custom-room-page"');
    expect(restoredRoom).not.toContain('data-testid="safe-shell-banner"');

    const restoredMatch = renderToStaticMarkup(<MatchMod.MatchView room={makeRoom('custom-toggle', 'playing')} match={makeMatch('custom-toggle')} end={null} onDismissEnd={() => undefined} />);
    expect(restoredMatch).toContain('data-testid="custom-match-page"');
    expect(restoredMatch).not.toContain('data-testid="safe-shell-banner"');

    const restoredReplay = renderToStaticMarkup(<ReplayMod.ReplayView matchId="m1" ctrl={makeReplayCtrl('custom-toggle')} />);
    expect(restoredReplay).toContain('data-testid="custom-match-page"');
    expect(restoredReplay).not.toContain('data-testid="safe-shell-banner"');

    // 4. Immersive preset also shows restore banner when forceShell is active, while shell preset never does
    registerMockGame('imm-toggle', { ui: { preset: 'immersive' } });
    registerMockGame('plain-shell', {});
    storeMod.setState({ forceShell: true, locale: 'zh-TW' });
    const immSafe = renderToStaticMarkup(<MatchMod.MatchView room={makeRoom('imm-toggle', 'playing')} match={makeMatch('imm-toggle')} end={null} onDismissEnd={() => undefined} />);
    expect(immSafe).toContain('data-testid="safe-shell-banner"');
    const shellSafe = renderToStaticMarkup(<MatchMod.MatchView room={makeRoom('plain-shell', 'playing')} match={makeMatch('plain-shell')} end={null} onDismissEnd={() => undefined} />);
    expect(shellSafe).not.toContain('data-testid="safe-shell-banner"');

    // 5. Crashed fallback banner shows danger tone and error copy
    const crashedBanner = renderToStaticMarkup(<SafetyPillMod.SafeShellBanner crashed onRestore={() => undefined} />);
    expect(crashedBanner).toContain('notice--danger');
    expect(crashedBanner).toContain('自訂遊戲介面發生錯誤，已切換至安全平台介面');
    storeMod.setState({ forceShell: false });
  });
});
