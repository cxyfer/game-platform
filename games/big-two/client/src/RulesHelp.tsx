import type { Locale, TableProps } from '@platform/ui-kit';
import type { ReactElement } from 'react';

const SECTIONS = ['goal', 'order', 'combos', 'monster', 'pass', 'score'] as const;

export function RulesHelp({ t }: { locale: Locale; t: TableProps['t'] }): ReactElement {
  return (
    <div className="b2-help">
      {SECTIONS.map((key) => (
        <section key={key} className="b2-help__section">
          <h2 className="b2-help__title">{t(`big-two.help.${key}.title`)}</h2>
          <p className="b2-help__body">{t(`big-two.help.${key}.body`)}</p>
        </section>
      ))}
    </div>
  );
}
