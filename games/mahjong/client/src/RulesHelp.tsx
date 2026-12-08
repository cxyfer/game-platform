import type { Locale, TableProps } from '@platform/ui-kit';

export function RulesHelp({ t }: { locale: Locale; t: TableProps['t'] }) {
  return (
    <div className="mj-help">
      {(['tw16', 'jp13', 'claims'] as const).map((k) => (
        <section key={k} className="mj-help__section">
          <h2>{t(`mahjong.help.${k}.title`)}</h2>
          <p>{t(`mahjong.help.${k}.body`)}</p>
        </section>
      ))}
    </div>
  );
}
