import { useState } from 'react'
import { Alert, Button, Card, Spinner } from './ui.jsx'
import StatusBadge from './StatusBadge.jsx'

// Linked, but the game versions have not loaded yet: still fetching, offline, forbidden or refused (F1).
// Shows what happened and a Sync now button, which fetches the game versions again.
export default function PendingPanel({ state, bridge }) {
  const [busy, setBusy] = useState(false)
  const [syncMessage, setSyncMessage] = useState(null)

  const syncNow = async () => {
    setBusy(true)
    setSyncMessage(null)
    try {
      const result = await bridge.syncNow()
      if (result && !result.ok) setSyncMessage(result.message ?? 'Sync could not start.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title="Status" headerRight={<StatusBadge state={state} />}>
      <div className="space-y-4">
        {state.status === 'warning' ? (
          <Alert tone="warning">{state.message || 'Something needs your attention.'}</Alert>
        ) : state.message ? (
          <p className="text-gray-200" role="status" aria-live="polite">
            {state.message}
          </p>
        ) : (
          <p className="flex items-center gap-3 text-gray-300" role="status" aria-live="polite">
            <Spinner className="text-amber-400" /> Connecting to regrowth.gg…
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={busy} onClick={syncNow}>
            Sync now
          </Button>
          {syncMessage && <span className="text-sm text-amber-300">{syncMessage}</span>}
        </div>
      </div>
    </Card>
  )
}
