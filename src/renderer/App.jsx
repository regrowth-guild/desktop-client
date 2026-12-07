import { useEffect, useState } from 'react'
import FolderSetupPanel from './components/FolderSetupPanel.jsx'
import SignInPanel from './components/SignInPanel.jsx'
import StatusBadge from './components/StatusBadge.jsx'
import StatusPanel from './components/StatusPanel.jsx'
import PendingPanel from './components/PendingPanel.jsx'
import { viewFor } from './view.js'
import { Alert, Button, Spinner } from './components/ui.jsx'

// The setup and status window. It only ever sees the AppState (status, sign-in state, folder, and per game
// version: title, file path, last upload and path override); no roster data reaches the renderer.

function useAppState(bridge) {
  const [state, setState] = useState(null)
  useEffect(() => {
    if (!bridge) return undefined
    let alive = true
    const off = bridge.onState((next) => setState(next))
    bridge.getState().then((initial) => {
      // A broadcast that arrived first is newer than this reply.
      if (alive && initial) setState((current) => current ?? initial)
    })
    return () => {
      alive = false
      off()
    }
  }, [bridge])
  return state
}

function Diagnostics({ bridge }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return undefined
    const t = setTimeout(() => setCopied(false), 2500)
    return () => clearTimeout(t)
  }, [copied])
  return (
    <footer className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-amber-600/30 pt-4 text-xs text-gray-400">
      <span>Diagnostics hold the app version, OS, sync status, row counts and GRM version only.</span>
      <span className="inline-flex items-center gap-2">
        <span role="status" className="text-green-400">
          {copied ? 'Copied' : ''}
        </span>
        <Button
          variant="quiet"
          onClick={async () => {
            const result = await bridge.copyDiagnostics()
            if (result?.ok) setCopied(true)
          }}
        >
          Copy diagnostics
        </Button>
      </span>
    </footer>
  )
}

function Body({ state, bridge }) {
  switch (viewFor(state)) {
    case 'starting':
      return (
        <p className="flex items-center gap-3 text-gray-300" role="status">
          <Spinner className="text-amber-400" /> Starting…
        </p>
      )
    case 'sign-in':
      return <SignInPanel state={state} bridge={bridge} />
    case 'folder-setup':
      return <FolderSetupPanel state={state} bridge={bridge} />
    case 'pending':
      return <PendingPanel state={state} bridge={bridge} />
    default:
      return <StatusPanel state={state} bridge={bridge} />
  }
}

export default function App({ bridge }) {
  const state = useAppState(bridge)

  return (
    <div className="mx-auto max-w-2xl px-5 py-6">
      <header className="mb-6 flex items-center justify-between gap-4 border-b border-amber-600/40 pb-4">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">Regrowth</p>
          <h1 className="text-2xl font-bold text-white">Regrowth Desktop</h1>
          <p className="text-sm text-gray-400">Guild Roster Manager sync for regrowth.gg</p>
        </div>
        {state && <StatusBadge state={state} />}
      </header>

      <main>
        {!bridge ? (
          <Alert tone="error">The app bridge is missing. Restart Regrowth Desktop.</Alert>
        ) : viewFor(state) === 'loading' ? (
          <p className="flex items-center gap-3 text-gray-300" role="status">
            <Spinner className="text-amber-400" /> Loading…
          </p>
        ) : (
          <Body state={state} bridge={bridge} />
        )}
      </main>

      {bridge && state && <Diagnostics bridge={bridge} />}
    </div>
  )
}
