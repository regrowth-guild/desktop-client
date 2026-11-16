// Small building blocks styled after the site's shared components (Card, FormControls buttons and inputs,
// Alert, the DesktopClients status dot), in Tailwind classes only.

export const cn = (...classes) => classes.filter(Boolean).join(' ')

const buttonBase =
  'inline-flex items-center justify-center gap-2 rounded-md px-4 py-2 text-sm font-semibold transition-colors ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50'

const BUTTONS = {
  primary: `bg-amber-800 text-white hover:bg-amber-900 focus-visible:outline-amber-400 ${buttonBase}`,
  secondary:
    `bg-brown-800 text-gray-200 inset-ring inset-ring-amber-600 hover:bg-brown-700 hover:text-white ` +
    `focus-visible:outline-amber-400 ${buttonBase}`,
  quiet:
    'rounded px-2 py-1 text-sm text-gray-300 underline decoration-gray-500 underline-offset-2 hover:text-white ' +
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 disabled:opacity-50'
}

export function Button({ variant = 'primary', className, type = 'button', ...props }) {
  return <button type={type} className={cn(BUTTONS[variant], className)} {...props} />
}

/** A framed panel like the site's Card: amber border, a title bar and a padded body. */
export function Card({ title, headerRight, className, children }) {
  return (
    <section className={cn('rounded border border-amber-600 bg-brown-950/40 shadow-lg shadow-black/20', className)}>
      {(title || headerRight) && (
        <div className="flex items-center justify-between gap-3 border-b border-amber-600/40 px-4 py-3">
          {title && <h2 className="text-base font-semibold text-white">{title}</h2>}
          {headerRight && <div className="shrink-0">{headerRight}</div>}
        </div>
      )}
      <div className="p-4">{children}</div>
    </section>
  )
}

export const inputClassName =
  'block w-full rounded border border-amber-600 bg-brown-800 px-3 py-2 font-mono text-xs text-white ' +
  'focus:border-amber-400 focus:outline-2 focus:outline-offset-2 focus:outline-amber-400 aria-invalid:border-red-400'

const ALERT_TONES = {
  info: 'border-forever-300 bg-forever-900/40 text-forever-100',
  warning: 'border-amber-500 bg-amber-950/50 text-amber-100',
  error: 'border-red-500 bg-red-950/50 text-red-100'
}

export function Alert({ tone = 'info', children }) {
  return (
    <div className={cn('flex gap-3 border-l-4 p-3 text-sm', ALERT_TONES[tone])} role={tone === 'info' ? 'status' : 'alert'}>
      <AlertIcon tone={tone} />
      <div className="min-w-0">{children}</div>
    </div>
  )
}

function AlertIcon({ tone }) {
  const path =
    tone === 'info'
      ? 'M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm1-11H9V5h2v2Zm0 8H9V9h2v6Z'
      : 'M8.6 2.6a1.6 1.6 0 0 1 2.8 0l7.1 12.6A1.6 1.6 0 0 1 17.1 17.6H2.9a1.6 1.6 0 0 1-1.4-2.4L8.6 2.6ZM11 14H9v2h2v-2Zm0-7H9v5h2V7Z'
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" className="mt-0.5 size-4 shrink-0 fill-current">
      <path d={path} />
    </svg>
  )
}

export function Spinner({ className }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={cn('size-4 motion-safe:animate-spin', className)}>
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}

/** "15 Nov 2026, 10:42", or "Never". */
export function formatDateTime(iso) {
  if (typeof iso !== 'string') return 'Never'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return 'Never'
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms))
}
