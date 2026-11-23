import type { PublicConfig, RoomSettings } from '@platform/protocol';
import { Field, Segmented, Select, Toggle } from '@platform/ui-kit';
import { GAME_CLIENTS } from '../games';
import { useT } from '../i18n';

export function defaultSettings(config: PublicConfig, over: Partial<RoomSettings> = {}): RoomSettings {
  const g = config.games.find((x) => x.id === over.gameId) ?? config.games[0]!;
  const rs = g.rulesets.find((r) => r.id === over.rulesetId) ?? g.rulesets[0]!;
  return {
    gameId: g.id,
    rulesetId: rs.id,
    seats: Math.min(rs.seats.max, Math.max(rs.seats.min, 5)),
    visibility: 'public',
    ranked: false,
    timing: 'standard',
    windowMode: 'standard',
    botFill: null,
    spectators: true,
    gameOptions: {},
    ...over,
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
              onChange({ rulesetId: rs.id, seats: Math.min(rs.seats.max, Math.max(rs.seats.min, value.seats)) });
            }}
          >
            {game.rulesets.map((r) => (
              <option key={r.id} value={r.id}>
                {t(r.nameKey)}（{t('common.players', { n: `${r.seats.min}–${r.seats.max}` })}）
              </option>
            ))}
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
          onChange={(v) => !disabled && onChange(v === 'ranked' ? { ranked: true, botFill: null, windowMode: 'standard', gameOptions: {} } : { ranked: false })}
          options={[
            { value: 'casual', label: t('common.casual'), disabled },
            // 不計時的房間不能改成積分（MATCH-18）：先改計時檔位，不替使用者改寫已選的檔位
            { value: 'ranked', label: t('common.ranked'), disabled: disabled || !canRanked || !ruleset.rankedEligible || value.timing === 'untimed' },
          ]}
        />
      </div>
      {!canRanked && <p className="muted small">{t('platform.err.ranked-requires-member')}</p>}
      {canRanked && !value.ranked && value.timing === 'untimed' && <p className="muted small">{t('platform.err.ranked-untimed')}</p>}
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
                    <option value="easy">{t('bot.easy')}</option>
                    <option value="normal">{t('bot.normal')}</option>
                    <option value="hard">{t('bot.hard')}</option>
                  </Select>
                )}
              </Field>
              {client?.optionFields?.map((f) => (
                <Toggle
                  key={f.key}
                  disabled={disabled}
                  checked={(value.gameOptions[f.key] as boolean | undefined) ?? f.default}
                  onChange={(v) => onChange({ gameOptions: { ...value.gameOptions, [f.key]: v } })}
                  label={t(f.labelKey)}
                />
              ))}
            </>
          )}
        </>
      )}
      {!external && <Toggle disabled={disabled} checked={value.spectators} onChange={(v) => onChange({ spectators: v })} label={t('settings.spectators')} />}
    </div>
  );
}
