import type { Locale, TableProps } from '@platform/ui-kit';

export function RulesHelp({ t }: { locale: Locale; t: TableProps['t'] }) {
  return (
    <div className="sm-help">
      {(['win', 'turn', 'block'] as const).map((k) => (
        <section key={k}>
          <h2>{t(`sample.help.${k}.title`)}</h2>
          <p>{t(`sample.help.${k}.body`)}</p>
        </section>
      ))}
    </div>
  );
}
