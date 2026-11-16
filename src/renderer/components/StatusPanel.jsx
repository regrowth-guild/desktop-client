import { useState } from 'react'
import { Alert, Button, Card, formatDateTime } from './ui.jsx'
import StatusBadge from './StatusBadge.jsx'
import TargetCard from './TargetCard.jsx'
import { IDLE_MESSAGE } from '../../shared/statusMessages.js'

// Linked with a WoW folder: the overall status, Sync now, the folder, and one card per game version.
function headline(state) {
  switch (state.status) {
    case 'uploading':
      return 'Uploading GRM data to regrowth.gg…'
    case 'uploaded':
      return `Uploaded at ${formatDateTime(state.statusAt)}`
    case 'synced':
      return `Synced at ${formatDateTime(state.statusAt)}`
    case 'starting':
      return 'Starting…'
    default:
      return state.message || IDLE_MESSAGE
  }
}

export default function StatusPanel({ state, bridge }) {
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

  const showMessage = state.message && !['idle', 'starting'].includes(state.status)

  return (
    <div className="space-y-6">
      <Card title="Status" headerRight={<StatusBadge state={state} />}>
        <div className="space-y-4">
          <p className="text-gray-100" role="status" aria-live="polite">
            {headline(state)}
          </p>
          {showMessage && state.status === 'warning' && <Alert tone="warning">{state.message}</Alert>}
          {showMessage && state.status !== 'warning' && (state.status === 'uploaded' || state.status === 'synced') && (
            <p className="text-sm text-gray-400">{state.message}</p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={busy || state.status === 'uploading'} onClick={syncNow}>
              Sync now
            </Button>
            {syncMessage && <span className="text-sm text-amber-300">{syncMessage}</span>}
          </div>
        </div>
      </Card>

      <Card
        title="World of Warcraft folder"
        headerRight={
          <Button variant="secondary" className="px-3 py-1.5" onClick={() => bridge.chooseWowFolder()}>
            Change…
          </Button>
        }
      >
        <p className="break-all font-mono text-xs text-gray-200">{state.wowFolder}</p>
      </Card>

      <section aria-labelledby="game-versions">
        <h2 id="game-versions" className="mb-3 text-xl font-bold text-white">
          Game versions
        </h2>
        {state.targets.length === 0 ? (
          <p className="text-gray-400">regrowth.gg has no game versions to sync yet.</p>
        ) : (
          <ul className="space-y-4">
            {state.targets.map((target) => (
              <TargetCard key={`${target.gameVersion}:${target.pathOverride ?? ''}`} target={target} bridge={bridge} />
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
