/**
 * Shared UI primitives. Styling lives in src/styles/app.css (classes prefixed by component).
 * Keep these small and accessible; feature components compose them.
 */
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Icon, type IconName } from './icons'

/* ---------------------------------------------------------------- Button */

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'

export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  children,
  className,
  ...rest
}: {
  variant?: ButtonVariant
  size?: 'sm' | 'md'
  icon?: IconName
  children?: ReactNode
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>) {
  return (
    <button type="button" className={`btn btn-${variant} btn-${size}${className ? ` ${className}` : ''}`} {...rest}>
      {icon && <Icon name={icon} size={size === 'sm' ? 16 : 18} />}
      {children !== undefined && <span>{children}</span>}
    </button>
  )
}

/** Icon-only button: `label` is required for screen readers (also the tooltip). */
export function IconButton({
  icon,
  label,
  size = 'md',
  className,
  ...rest
}: { icon: IconName; label: string; size?: 'sm' | 'md' } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>) {
  return (
    <button
      type="button"
      className={`icon-btn icon-btn-${size}${className ? ` ${className}` : ''}`}
      aria-label={label}
      title={label}
      {...rest}
    >
      <Icon name={icon} size={size === 'sm' ? 16 : 18} />
    </button>
  )
}

/* ---------------------------------------------------------------- Card */

/**
 * A step card. When `collapsible`, the header is a disclosure button and `summary` is shown while collapsed.
 */
export function Card({
  id,
  step,
  title,
  summary,
  actions,
  collapsible = false,
  open,
  defaultOpen = true,
  onOpenChange,
  children,
  className,
}: {
  id?: string
  step?: number
  title: ReactNode
  summary?: ReactNode
  actions?: ReactNode
  collapsible?: boolean
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  children?: ReactNode
  className?: string
}) {
  const [innerOpen, setInnerOpen] = useState(defaultOpen)
  const isOpen = collapsible ? (open ?? innerOpen) : true
  const bodyId = useId()
  const toggle = () => {
    const next = !isOpen
    setInnerOpen(next)
    onOpenChange?.(next)
  }
  const heading = (
    <>
      {step !== undefined && <span className="card-step" aria-hidden="true">{step}</span>}
      <span className="card-title-text">{title}</span>
    </>
  )
  return (
    <section id={id} className={`card${className ? ` ${className}` : ''}`} aria-labelledby={id ? `${id}-title` : undefined}>
      <header className="card-header">
        <h2 className="card-title" id={id ? `${id}-title` : undefined}>
          {collapsible ? (
            <button type="button" className="card-toggle" aria-expanded={isOpen} aria-controls={bodyId} onClick={toggle}>
              <Icon name={isOpen ? 'chevron-down' : 'chevron-right'} size={18} />
              {heading}
            </button>
          ) : (
            heading
          )}
        </h2>
        {!isOpen && summary && <div className="card-summary">{summary}</div>}
        {actions && <div className="card-actions">{actions}</div>}
      </header>
      {isOpen && (
        <div className="card-body" id={bodyId}>
          {children}
        </div>
      )}
    </section>
  )
}

/* ---------------------------------------------------------------- Form controls */

export function Toggle({
  checked,
  onChange,
  label,
  help,
  disabled,
  hideLabel,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  help?: string
  disabled?: boolean
  /** Visually hide the label (still announced). */
  hideLabel?: boolean
}) {
  const id = useId()
  return (
    <div className="toggle-field">
      <label className="toggle" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          role="switch"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          aria-describedby={help ? `${id}-help` : undefined}
        />
        <span className="toggle-track" aria-hidden="true">
          <span className="toggle-thumb" />
        </span>
        <span className={hideLabel ? 'visually-hidden' : 'toggle-label'}>{label}</span>
      </label>
      {help && (
        <p className="field-help" id={`${id}-help`}>
          {help}
        </p>
      )}
    </div>
  )
}

export function Field({ label, help, children, htmlFor }: { label: string; help?: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="field">
      <label className="field-label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {help && <p className="field-help">{help}</p>}
    </div>
  )
}

export function Select<T extends string>({
  value,
  onChange,
  options,
  label,
  hideLabel,
  disabled,
  id,
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: string; disabled?: boolean }[]
  label: string
  hideLabel?: boolean
  disabled?: boolean
  id?: string
}) {
  const autoId = useId()
  const selId = id ?? autoId
  return (
    <span className="select-wrap">
      <label htmlFor={selId} className={hideLabel ? 'visually-hidden' : 'field-label'}>
        {label}
      </label>
      <select id={selId} className="select" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
    </span>
  )
}

/** Segmented control (radio group semantics). */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: string }[]
  label: string
}) {
  const name = useId()
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <label key={o.value} className={`segmented-option${o.value === value ? ' is-selected' : ''}`}>
          <input type="radio" name={name} value={o.value} checked={o.value === value} onChange={() => onChange(o.value)} />
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  )
}

/* ---------------------------------------------------------------- Feedback */

export type Tone = 'neutral' | 'info' | 'new' | 'success' | 'warning' | 'danger'

export function Badge({ tone = 'neutral', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={`badge badge-${tone}`} title={title}>
      {children}
    </span>
  )
}

const BANNER_ICON: Record<'info' | 'success' | 'warning' | 'error', IconName> = {
  info: 'info',
  success: 'check',
  warning: 'alert',
  error: 'alert',
}

export function Banner({
  level = 'info',
  title,
  children,
  actions,
  onDismiss,
}: {
  level?: 'info' | 'success' | 'warning' | 'error'
  title: ReactNode
  children?: ReactNode
  actions?: ReactNode
  onDismiss?: () => void
}) {
  return (
    <div className={`banner banner-${level}`} role={level === 'error' ? 'alert' : 'status'}>
      <Icon name={BANNER_ICON[level]} className="banner-icon" />
      <div className="banner-content">
        <div className="banner-title">{title}</div>
        {children && <div className="banner-body">{children}</div>}
        {actions && <div className="banner-actions">{actions}</div>}
      </div>
      {onDismiss && <IconButton icon="x" label="Dismiss" size="sm" onClick={onDismiss} className="banner-dismiss" />}
    </div>
  )
}

export function EmptyState({ icon = 'chart', title, children }: { icon?: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <Icon name={icon} size={28} />
      <p className="empty-state-title">{title}</p>
      {children && <div className="empty-state-body">{children}</div>}
    </div>
  )
}

export function Spinner({ label = 'Working…' }: { label?: string }) {
  return (
    <span className="spinner" role="status">
      <span className="spinner-dot" aria-hidden="true" />
      <span className="visually-hidden">{label}</span>
    </span>
  )
}

/* ---------------------------------------------------------------- Dialog */

/**
 * Modal dialog using the native <dialog> element (focus trap + Esc handled by the browser). Focus starts on the first
 * element marked `data-autofocus` (put it on the safe choice), otherwise on the first focusable element.
 */
export function Dialog({
  open,
  title,
  children,
  actions,
  onClose,
  wide,
}: {
  open: boolean
  title: string
  children: ReactNode
  actions?: ReactNode
  onClose: () => void
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) {
      d.showModal()
      d.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    }
    if (!open && d.open) d.close()
  }, [open])
  return (
    <dialog
      ref={ref}
      className={`dialog${wide ? ' dialog-wide' : ''}`}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <div className="dialog-inner">
        <h2 className="dialog-title" id={titleId}>
          {title}
        </h2>
        <div className="dialog-body">{children}</div>
        {actions && <div className="dialog-actions">{actions}</div>}
      </div>
    </dialog>
  )
}

/* ---------------------------------------------------------------- Misc */

export function VisuallyHidden({ children }: { children: ReactNode }) {
  return <span className="visually-hidden">{children}</span>
}

/** Small "Name (12)" style key/value used in summaries. */
export function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
    </div>
  )
}
