import type { Gender, MeResponse } from '@platform/protocol';
import { GENDERS } from '@platform/protocol/gender';
import { Segmented } from '@platform/ui-kit';
import { useState } from 'react';
import { useT } from '../i18n';
import { ApiError, api } from '../lib/http';
import { setState, toast, useStore } from '../state/store';

type Choice = Gender | 'none';

/**
 * 玩家性別選項（選填，P-ID-11）：訪客與會員都能設定，選了就立刻存。
 * 用途只有「供部分遊戲的人物技能判定」，所以文案要把可見範圍與生效時機說清楚。
 */
export function GenderField() {
  const t = useT();
  const me = useStore((s) => s.me);
  const [busy, setBusy] = useState(false);
  if (!me) return null;

  const pick = async (v: Choice) => {
    const gender = v === 'none' ? null : v;
    if (busy || gender === me.gender) return;
    setBusy(true);
    try {
      const r = await api<MeResponse>('PATCH', '/api/me', { gender });
      setState({ me: r.user });
      toast(t('gender.saved'), 'ok');
    } catch (e) {
      toast(t(e instanceof ApiError ? e.messageKey : 'platform.err.internal'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="gender-field">
      <span className="uk-field__label">{t('gender.label')}</span>
      <Segmented<Choice>
        label={t('gender.label')}
        value={me.gender ?? 'none'}
        onChange={(v) => void pick(v)}
        options={[
          { value: 'none', label: t('gender.none'), disabled: busy },
          ...GENDERS.map((g) => ({ value: g as Choice, label: t(`gender.${g}`), disabled: busy })),
        ]}
      />
      <p className="uk-field__hint">{t('gender.hint')}</p>
    </div>
  );
}
