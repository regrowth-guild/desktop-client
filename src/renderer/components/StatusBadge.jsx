import { cn } from './ui.jsx'

// The overall status as a dot and a word, like the site's DesktopClients "Linked" status.
const STATUSES = {
  starting: { label: 'Starting', text: 'text-gray-300', dot: 'bg-gray-500' },
  idle: { label: 'Watching', text: 'text-verdant-200', dot: 'bg-verdant-300' },
  uploading: { label: 'Uploading', text: 'text-forever-100', dot: 'bg-forever-200 motion-safe:animate-pulse' },
  uploaded: { label: 'Uploaded', text: 'text-amber-300', dot: 'bg-primary' },
  synced: { label: 'Synced', text: 'text-green-400', dot: 'bg-green-400' },
  warning: { label: 'Needs attention', text: 'text-amber-400', dot: 'bg-amber-500' },
  'needs-setup': { label: 'Needs setup', text: 'text-camel-400', dot: 'bg-camel-400' },
  'signed-out': { label: 'Signed out', text: 'text-gray-400', dot: 'bg-gray-600' }
}

export function statusInfo(state) {
  if (!state.linked) return state.status === 'starting' ? STATUSES.starting : STATUSES['signed-out']
  return STATUSES[state.status] ?? STATUSES.idle
}

export default function StatusBadge({ state }) {
  const info = statusInfo(state)
  return (
    <span className={cn('inline-flex items-center gap-2 text-sm', info.text)}>
      <span aria-hidden="true" className={cn('size-2 rounded-full', info.dot)} />
      {info.label}
    </span>
  )
}
