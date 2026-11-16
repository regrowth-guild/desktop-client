import { useState } from 'react'
import { Alert, Button, Card, Spinner } from './ui.jsx'

// Sign-in: a "Sign in with regrowth.gg" button, a waiting state with Cancel while the browser is open, and a
// short message after a failure. There is no code to show or type: the browser hands the result back.
const FALLBACK_MESSAGES = {
  timeout: 'Sign-in timed out. Please try again.',
  denied: 'Sign-in was cancelled in the browser.',
  state: 'Sign-in could not be verified. Please try again.',
  exchange: 'Sign-in did not finish. Please try again.',
  cancelled: 'Sign-in was cancelled.',
  'too-many-clients': 'Too many desktop apps are signed in to this account.',
  browser: 'Could not open your browser. Please try again.',
  server: 'Could not start the local sign-in listener. Please try again.',
  config: 'This build of Regrowth Desktop cannot sign in.',
  storage: 'Secure storage for your sign-in is not available on this PC.'
}

export default function SignInPanel({ state, bridge }) {
  const [busy, setBusy] = useState(false)
  const error = state.signInError
  // A configuration problem cannot be fixed by trying again.
  const canRetry = error !== 'config'
  const message = error ? state.signInMessage || FALLBACK_MESSAGES[error] || FALLBACK_MESSAGES.exchange : null

  const run = async (fn) => {
    setBusy(true)
    try {
      await fn()
    } finally {
      setBusy(false)
    }
  }

  if (state.signingIn) {
    return (
      <Card title="Waiting for your browser">
        <div className="space-y-4">
          <p className="flex items-center gap-3 text-gray-200" role="status">
            <Spinner className="text-amber-400" />
            Finish signing in to regrowth.gg in the browser window that opened.
          </p>
          <p className="text-sm text-gray-400">
            Log in with Discord and approve Regrowth Desktop. This window updates by itself when you are done.
          </p>
          <Button variant="secondary" disabled={busy} onClick={() => run(() => bridge.cancelSignIn())}>
            Cancel
          </Button>
        </div>
      </Card>
    )
  }

  return (
    <Card title="Sign in to regrowth.gg">
      <div className="space-y-4">
        <p className="text-gray-300">
          Regrowth Desktop keeps the guild roster on regrowth.gg up to date from your Guild Roster Manager data. Sign
          in with your regrowth.gg account to link this PC.
        </p>
        {message && <Alert tone={error === 'cancelled' ? 'info' : 'warning'}>{message}</Alert>}
        {canRetry && (
          <Button disabled={busy} onClick={() => run(() => bridge.signIn())}>
            Sign in with regrowth.gg
          </Button>
        )}
        <p className="text-xs text-gray-400">Your browser opens on regrowth.gg. Nothing to copy or type.</p>
      </div>
    </Card>
  )
}
