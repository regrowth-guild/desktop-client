import { useState } from 'react'
import { Alert, Button, Card } from './ui.jsx'

// Folder setup: shown while the World of Warcraft folder is unknown (needs-setup).
export default function FolderSetupPanel({ state, bridge }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  const choose = async () => {
    setBusy(true)
    setFailed(false)
    try {
      const folder = await bridge.chooseWowFolder()
      // null: the picker was closed, or the folder could not be used. The state broadcast covers success.
      if (folder === null) setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const detail = state.message && state.message !== 'Choose your World of Warcraft folder' ? state.message : null

  return (
    <Card title="Find World of Warcraft">
      <div className="space-y-4">
        <p className="text-gray-300">
          Regrowth Desktop could not find your World of Warcraft folder. Choose the folder that holds{' '}
          <code className="rounded bg-brown-800 px-1 font-mono text-xs text-camel-300">_classic_</code> or{' '}
          <code className="rounded bg-brown-800 px-1 font-mono text-xs text-camel-300">_retail_</code>.
        </p>
        <p className="text-sm text-gray-400">
          It is usually{' '}
          <span className="font-mono text-xs text-gray-300">C:\Program Files (x86)\World of Warcraft</span>.
        </p>
        {detail && <Alert tone="warning">{detail}</Alert>}
        {failed && <p className="text-sm text-gray-400">No folder was chosen.</p>}
        <Button disabled={busy} onClick={choose}>
          Choose folder…
        </Button>
      </div>
    </Card>
  )
}
