import type { BotLevel } from '@platform/game-sdk';
import type { PublicConfig, RoomSettings } from '@platform/protocol';
import { Field, Segmented, Select, Toggle, type OptionFieldDef, type OptionSelectChoice } from '@platform/ui-kit';
import { GAME_CLIENTS, GAME_RULES } from '../games';
import { useT } from '../i18n';

type PublicRuleset = PublicConfig['games'][number]['rulesets'][number];

const DEFAULT_BOT_LEVELS: readonly BotLevel[] = ['easy', 'normal', 'hard'];

/** 規則組允許的電腦等級清單；未宣告時開放全部三種等級（ROOM-11c） */
export function allowedBotLevels(ruleset?: Pick<PublicRuleset, 'botLevels'>): readonly BotLevel[] {
  return ruleset?.botLevels?.length ? ruleset.botLevels : DEFAULT_BOT_LEVELS;
}

/** 依規則組允許清單降級或挑選電腦等級（ROOM-11c） */
export function fallbackBotLevel(current: BotLevel | null | undefined, allowed: readonly BotLevel[]): BotLevel | null {
  if (!current) return null;
  if (allowed.includes(current)) return current;
  return allowed.includes('normal') ? 'normal' : (allowed[0] ?? null);
}

/** 依 `groupKey` 將規則組分組；若都沒有 `groupKey` 則回傳單一未分組清單（ROOM-11） */
export function groupRulesets<R extends Pick<PublicRuleset, 'groupKey'>>(rulesets: readonly R[]): Array<{ groupKey: string | null; rulesets: R[] }> {
  if (!rulesets.some((r) => r.groupKey)) return [{ groupKey: null, rulesets: [...rulesets] }];
  const map = new Map<string | null, R[]>();
  for (const r of rulesets) {
    const key = r.groupKey ?? null;
    const list = map.get(key) ?? [];
    list.push(r);
    map.set(key, list);
  }
  return [...map.entries()].map(([groupKey, list]) => ({ groupKey, rulesets: list }));
}

export type VisibleOptionField =
  | { key: string; labelKey: string; type: 'boolean'; defaultValue: boolean }
  | { key: string; labelKey: string; type: 'select'; options: OptionSelectChoice[]; defaultValue: string };

/** 依規則組的 Zod schema 解析各欄位預設值（若已載入前端規則模組，ROOM-11f） */
export function rulesetSchemaDefaults(gameId: string | undefined, rulesetId: string): Record<string, unknown> | undefined {
  if (!gameId) return undefined;
  const rs = GAME_RULES[gameId]?.rulesets.find((r) => r.id === rulesetId);
  if (!rs) return undefined;
  const parsed = rs.options.safeParse({});
  return parsed.success && parsed.data && typeof parsed.data === 'object' ? (parsed.data as Record<string, unknown>) : undefined;
}

/** 篩選適用於目前規則組的遊戲選項與合法枚舉選項值（ROOM-11a、ROOM-11b） */
export function visibleOptionFields(
  fields: readonly OptionFieldDef[] | undefined,
  rulesetId: string,
  schemaDefaults?: Record<string, unknown>,
): VisibleOptionField[] {
  if (!fields?.length) return [];
  const out: VisibleOptionField[] = [];
  for (const f of fields) {
    if (f.rulesets && !f.rulesets.includes(rulesetId)) continue;
    if (f.type === 'select') {
      const options = f.options.filter((o) => !o.rulesets || o.rulesets.includes(rulesetId));
      if (!options.length) continue;
      const fromSchema = schemaDefaults?.[f.key];
      const preferred =
        typeof fromSchema === 'string' && options.some((o) => o.value === fromSchema)
          ? fromSchema
          : (f.defaultsByRuleset?.[rulesetId] ?? f.default);
      const defaultValue = options.some((o) => o.value === preferred) ? preferred : options[0]!.value;
      out.push({ key: f.key, labelKey: f.labelKey, type: 'select', options, defaultValue });
    } else {
      const fromSchema = schemaDefaults?.[f.key];
      const defaultValue = typeof fromSchema === 'boolean' ? fromSchema : (f.defaultsByRuleset?.[rulesetId] ?? f.default);
      out.push({ key: f.key, labelKey: f.labelKey, type: 'boolean', defaultValue });
    }
  }
  return out;
}

/** 切換規則組時依新規則組重設不合法或已移除的遊戲選項（ROOM-11b、ROOM-11f） */
export function resolveOptionsForRuleset(
  fields: readonly OptionFieldDef[] | undefined,
  rulesetId: string,
  current: Record<string, unknown>,
  schemaDefaults?: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of visibleOptionFields(fields, rulesetId, schemaDefaults)) {
    const prev = current[f.key];
    if (f.type === 'select') {
      out[f.key] = typeof prev === 'string' && f.options.some((o) => o.value === prev) ? prev : f.defaultValue;
    } else {
      out[f.key] = typeof prev === 'boolean' ? prev : f.defaultValue;
    }
  }
  return out;
}

/** 共用規則組選項清單元件：支援依 `groupKey` 產生 `<optgroup>`（ROOM-11） */
export function RulesetSelectOptions({ rulesets, withSeats }: { rulesets: readonly PublicRuleset[]; withSeats?: boolean }) {
  const t = useT();
  const renderOption = (r: PublicRuleset) => (
    <option key={r.id} value={r.id}>
      {withSeats ? `${t(r.nameKey)}（${t('common.players', { n: `${r.seats.min}–${r.seats.max}` })}）` : t(r.nameKey)}
    </option>
  );
  return (
    <>
      {groupRulesets(rulesets).map((g) =>
        g.groupKey ? (
          <optgroup key={g.groupKey} label={t(g.groupKey)}>
            {g.rulesets.map(renderOption)}
          </optgroup>
        ) : (
          g.rulesets.map(renderOption)
        ),
      )}
    </>
  );
}

export function defaultSettings(config: PublicConfig, over: Partial<RoomSettings> = {}): RoomSettings {
  const g = config.games.find((x) => x.id === over.gameId) ?? config.games[0]!;
  const rs = g.rulesets.find((r) => r.id === over.rulesetId) ?? g.rulesets[0]!;
  const client = GAME_CLIENTS[g.id];
  const ranked = over.ranked ?? false;
  const rawTiming = over.timing ?? rs.defaultTiming ?? 'standard';
  const timing = ranked && rawTiming === 'untimed' ? 'standard' : rawTiming;
  const defaultOptions = ranked ? {} : resolveOptionsForRuleset(client?.optionFields, rs.id, over.gameOptions ?? {}, rulesetSchemaDefaults(g.id, rs.id));
  const seats = Math.min(rs.seats.max, Math.max(rs.seats.min, over.seats ?? 5));
  return {
    gameId: g.id,
    rulesetId: rs.id,
    visibility: 'public',
    ranked,
    timing,
    windowMode: 'standard',
    botFill: null,
    spectators: true,
    ...over,
    seats,
    gameOptions: ranked ? {} : { ...defaultOptions, ...over.gameOptions },
  };
}

/** 房間設定（SPEC §4 房間設定表）；積分局把會影響公平的選項鎖住（D-PLAT-03） */
export function RoomSettingsForm({
  value,
  onChange,
  config,
  canRanked,
  disabled,
  compact,
}: {
  value: RoomSettings;
  onChange: (patch: Partial<RoomSettings>) => void;
  config: PublicConfig;
  canRanked: boolean;
  disabled?: boolean;
  compact?: boolean;
}) {
  const t = useT();
  const game = config.games.find((g) => g.id === value.gameId) ?? config.games[0]!;
  const ruleset = game.rulesets.find((r) => r.id === value.rulesetId) ?? game.rulesets[0]!;
  const client = GAME_CLIENTS[game.id];
  // 外接遊戲的計時與規則由遊戲伺服器決定，也不能補電腦（EXT-03、EXT-03a）
  const external = !!game.external;
  const seatOptions: number[] = [];
  for (let n = ruleset.seats.min; n <= ruleset.seats.max; n++) seatOptions.push(n);
  const allowedBots = allowedBotLevels(ruleset);
  const schemaDefaults = rulesetSchemaDefaults(game.id, ruleset.id);
  const fields = visibleOptionFields(client?.optionFields, ruleset.id, schemaDefaults);

  return (
    <div className={`settings-form${compact ? ' is-compact' : ''}`}>
      <Field label={t('settings.ruleset')}>
        {(id) => (
          <Select
            id={id}
            value={value.rulesetId}
            disabled={disabled}
            onChange={(e) => {
              const rs = game.rulesets.find((r) => r.id === e.target.value)!;
              const nextAllowed = allowedBotLevels(rs);
              const nextRanked = rs.rankedEligible ? value.ranked : false;
              const nextTiming = rs.defaultTiming ?? 'standard';
              onChange({
                rulesetId: rs.id,
                seats: Math.min(rs.seats.max, Math.max(rs.seats.min, value.seats)),
                ranked: nextRanked,
                timing: nextRanked && nextTiming === 'untimed' ? 'standard' : nextTiming,
                botFill: nextRanked ? null : fallbackBotLevel(value.botFill, nextAllowed),
                gameOptions: nextRanked ? {} : resolveOptionsForRuleset(client?.optionFields, rs.id, value.gameOptions, rulesetSchemaDefaults(game.id, rs.id)),
              });
            }}
          >
            <RulesetSelectOptions rulesets={game.rulesets} withSeats />
          </Select>
        )}
      </Field>
      <Field label={t('settings.seats')}>
        {(id) => (
          <Select id={id} value={value.seats} disabled={disabled} onChange={(e) => onChange({ seats: Number(e.target.value) })}>
            {seatOptions.map((n) => (
              <option key={n} value={n}>
                {t('common.players', { n })}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div className="settings-form__row">
        <span className="uk-field__label">{t('settings.visibility')}</span>
        <Segmented
          label={t('settings.visibility')}
          value={value.visibility}
          onChange={(v) => !disabled && onChange({ visibility: v })}
          options={[
            { value: 'public', label: t('common.public'), disabled },
            { value: 'private', label: t('common.private'), disabled },
          ]}
        />
      </div>
      <div className="settings-form__row">
        <span className="uk-field__label">{t('settings.ranked')}</span>
        <Segmented
          label={t('settings.ranked')}
          value={value.ranked ? 'ranked' : 'casual'}
          onChange={(v) => !disabled && onChange(v === 'ranked' ? { ranked: true, botFill: null, windowMode: 'standard', gameOptions: {} } : { ranked: false, gameOptions: resolveOptionsForRuleset(client?.optionFields, ruleset.id, value.gameOptions, schemaDefaults) })}
          options={[
            { value: 'casual', label: t('common.casual'), disabled },
            // 不計時的房間不能改成積分（MATCH-18）：先改計時檔位，不替使用者改寫已選的檔位
            { value: 'ranked', label: t('common.ranked'), disabled: disabled || !canRanked || !ruleset.rankedEligible || value.timing === 'untimed' },
          ]}
        />
      </div>
      {!canRanked && <p className="muted small">{t('platform.err.ranked-requires-member')}</p>}
      {canRanked && !value.ranked && ruleset.rankedEligible && value.timing === 'untimed' && <p className="muted small">{t('platform.err.ranked-untimed')}</p>}
      {!external && (
        <>
          <div className="settings-form__row">
            <span className="uk-field__label">{t('settings.timing')}</span>
            <Segmented
              label={t('settings.timing')}
              value={value.timing}
              onChange={(v) => !disabled && onChange({ timing: v })}
              // 積分局必須計時（MATCH-18），不列出不計時
              options={(value.ranked ? (['fast', 'standard', 'relaxed'] as const) : (['fast', 'standard', 'relaxed', 'untimed'] as const)).map((x) => ({ value: x, label: t(`settings.timing.${x}`), disabled }))}
            />
          </div>
          {value.ranked ? (
            <p className="muted small">{t('room.settingsLocked')}</p>
          ) : (
            <>
              <div className="settings-form__row">
                <span className="uk-field__label">{t('settings.windowMode')}</span>
                <Segmented
                  label={t('settings.windowMode')}
                  value={value.windowMode}
                  onChange={(v) => !disabled && onChange({ windowMode: v })}
                  options={(['standard', 'turbo'] as const).map((x) => ({ value: x, label: t(`settings.windowMode.${x}`), disabled }))}
                />
              </div>
              {value.windowMode === 'turbo' && <p className="muted small">{t('settings.windowMode.hint')}</p>}
              <Field label={t('settings.botFill')}>
                {(id) => (
                  <Select id={id} value={value.botFill ?? ''} disabled={disabled} onChange={(e) => onChange({ botFill: (e.target.value || null) as RoomSettings['botFill'] })}>
                    <option value="">{t('bot.none')}</option>
                    {allowedBots.map((lv) => (
                      <option key={lv} value={lv}>
                        {t(`bot.${lv}`)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {fields.map((f) =>
                f.type === 'select' ? (
                  <Field key={f.key} label={t(f.labelKey)}>
                    {(id) => {
                      const cur = value.gameOptions[f.key];
                      const selected = typeof cur === 'string' && f.options.some((o) => o.value === cur) ? cur : f.defaultValue;
                      return (
                        <Select id={id} value={selected} disabled={disabled} onChange={(e) => onChange({ gameOptions: { ...value.gameOptions, [f.key]: e.target.value } })}>
                          {f.options.map((o) => (
                            <option key={o.value} value={o.value}>
                              {t(o.labelKey)}
                            </option>
                          ))}
                        </Select>
                      );
                    }}
                  </Field>
                ) : (
                  <Toggle
                    key={f.key}
                    disabled={disabled}
                    checked={(value.gameOptions[f.key] as boolean | undefined) ?? f.defaultValue}
                    onChange={(v) => onChange({ gameOptions: { ...value.gameOptions, [f.key]: v } })}
                    label={t(f.labelKey)}
                  />
                ),
              )}
            </>
          )}
        </>
      )}
      {!external && <Toggle disabled={disabled} checked={value.spectators} onChange={(v) => onChange({ spectators: v })} label={t('settings.spectators')} />}
    </div>
  );
}
