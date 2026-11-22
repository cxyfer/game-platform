// 平台與遊戲共用的基礎元件：Art Deco 黃銅線框、紙面與墨色面板
import { createContext, useContext, useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type InputHTMLAttributes } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({
  variant = 'secondary',
  size = 'md',
  busy,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg'; busy?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      aria-busy={busy || undefined}
      className={`uk-btn uk-btn--${variant} uk-btn--${size}${className ? ` ${className}` : ''}`}
    >
      {children}
    </button>
  );
}

export function Panel({ title, actions, children, className, tone = 'ink' }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; tone?: 'ink' | 'paper' }) {
  return (
    <section className={`uk-panel uk-panel--${tone}${className ? ` ${className}` : ''}`}>
      {(title || actions) && (
        <header className="uk-panel__head">
          {title && <h2 className="uk-panel__title">{title}</h2>}
          {actions && <div className="uk-panel__actions">{actions}</div>}
        </header>
      )}
      <div className="uk-panel__body">{children}</div>
    </section>
  );
}

export function Field({ label, hint, error, children }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className={`uk-field${error ? ' uk-field--error' : ''}`}>
      <label className="uk-field__label" htmlFor={id}>
        {label}
      </label>
      {children(id)}
      {error ? (
        <div className="uk-field__error" role="alert">
          {error}
        </div>
      ) : hint ? (
        <div className="uk-field__hint">{hint}</div>
      ) : null}
    </div>
  );
}

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`uk-input${props.className ? ` ${props.className}` : ''}`} />;
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`uk-input uk-select${props.className ? ` ${props.className}` : ''}`} />;
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; disabled?: boolean }) {
  return (
    <label className={`uk-toggle${disabled ? ' uk-toggle--disabled' : ''}`}>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="uk-toggle__track" aria-hidden />
      <span className="uk-toggle__label">{label}</span>
    </label>
  );
}

export function Badge({ children, tone = 'neutral', title }: { children: ReactNode; tone?: 'neutral' | 'brass' | 'danger' | 'ok' | 'tide' | 'amber' | 'drifter'; title?: string }) {
  return (
    <span className={`uk-badge uk-badge--${tone}`} title={title}>
      {children}
    </span>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: Array<{ value: T; label: ReactNode; disabled?: boolean }>; onChange: (v: T) => void; label: string }) {
  return (
    <div className="uk-seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          disabled={o.disabled}
          className={`uk-seg__opt${o.value === value ? ' is-on' : ''}`}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** 元件內建文字（目前只有關閉鈕的 aria-label）；外殼依語系提供 */
export const KitLabels = createContext<{ close: string }>({ close: 'Close' });

/** 原生 <dialog>：焦點鎖定與 Esc 關閉由瀏覽器處理 */
export function Dialog({ open, onClose, title, children, footer, wide }: { open: boolean; onClose?: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const labels = useContext(KitLabels);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={`uk-dialog${wide ? ' uk-dialog--wide' : ''}`}
      onCancel={(e) => {
        if (!onClose) e.preventDefault();
        else onClose();
      }}
    >
      <div className="uk-dialog__frame">
        <header className="uk-dialog__head">
          <h2>{title}</h2>
          {onClose && (
            <button type="button" className="uk-dialog__x" onClick={onClose} aria-label={labels.close}>
              ×
            </button>
          )}
        </header>
        <div className="uk-dialog__body">{children}</div>
        {footer && <footer className="uk-dialog__foot">{footer}</footer>}
      </div>
    </dialog>
  );
}

/** 側邊／底部抽屜：手機上收在底部（ART §5.2） */
export function Drawer({ open, onClose, title, children, side = 'right' }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; side?: 'right' | 'bottom' }) {
  const labels = useContext(KitLabels);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  return (
    <aside className={`uk-drawer uk-drawer--${side}${open ? ' is-open' : ''}`} aria-hidden={!open} inert={!open}>
      <header className="uk-drawer__head">
        <h2>{title}</h2>
        <button type="button" className="uk-dialog__x" onClick={onClose} aria-label={labels.close}>
          ×
        </button>
      </header>
      <div className="uk-drawer__body">{children}</div>
    </aside>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="uk-spinner" role="status" aria-label={label}>
      <span aria-hidden />
    </span>
  );
}

export interface ToastItem {
  id: number;
  text: string;
  tone: 'info' | 'error' | 'ok';
}

export function Toasts({ items, onDismiss }: { items: ToastItem[]; onDismiss: (id: number) => void }) {
  return (
    <div className="uk-toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <button key={t.id} type="button" className={`uk-toast uk-toast--${t.tone}`} onClick={() => onDismiss(t.id)}>
          {t.text}
        </button>
      ))}
    </div>
  );
}

/** Deco 分隔線：扇形＋細金線 */
export function DecoRule() {
  return (
    <div className="uk-deco-rule" aria-hidden>
      <svg viewBox="0 0 120 12" width="120" height="12">
        <path d="M0 6h46M74 6h46" stroke="currentColor" strokeWidth="1" />
        <path d="M60 1l5 5-5 5-5-5z" fill="none" stroke="currentColor" strokeWidth="1" />
        <path d="M50 6l4-3M50 6l4 3M70 6l-4-3M70 6l-4 3" stroke="currentColor" strokeWidth="1" />
      </svg>
    </div>
  );
}
