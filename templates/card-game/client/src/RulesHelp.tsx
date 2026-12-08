import type { Locale, TableProps } from '@platform/ui-kit';

export function RulesHelp({ t }: { locale: Locale; t: TableProps['t'] }) {
  return (
    <div className="{{CSS_PREFIX}}-help">
      {(['goal', 'turn'] as const).map((k) => (
        <section key={k}>
          <h2>{t(`{{GAME_ID}}.help.${k}.title`)}</h2>
          <p>{t(`{{GAME_ID}}.help.${k}.body`)}</p>
        </section>
      ))}
    </div>
  );
}
