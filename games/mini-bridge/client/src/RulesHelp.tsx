import type { Locale, TableProps } from '@platform/ui-kit';

export function RulesHelp({ t }: { locale: Locale; t: TableProps['t'] }) {
  return (
    <div className="mb-help">
      {(['setup', 'contract', 'play', 'scoring'] as const).map((k) => (
        <section key={k} className="mb-help__section">
          <h2>{t(`mini-bridge.help.${k}.title`)}</h2>
          <p>{t(`mini-bridge.help.${k}.body`)}</p>
        </section>
      ))}
    </div>
  );
}
