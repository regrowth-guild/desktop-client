import { useId, useState } from 'react'
import { Button, cn, formatDateTime, inputClassName } from './ui.jsx'
import { OVERRIDE_HELP, overridePlaceholder } from '../view.js'
import { GRM_NOT_FOUND } from '../../shared/statusMessages.js'

// One game version: the GRM file in use (or "GRM not found"), the last upload, and a path override field.

export default function TargetCard({ target, bridge }) {
  const id = useId()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(target.pathOverride ?? '')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const found = target.filePath !== null

  const save = async (next) => {
    setBusy(true)
    setError(null)
    try {
      const result = await bridge.setPathOverride(target.gameVersion, next)
      if (result?.ok) {
        setEditing(false)
        setValue(next ?? '')
      } else {
        setError(result?.message ?? 'The path could not be saved.')
      }
    } finally {
      setBusy(false)
    }
  }

  const onSubmit = (event) => {
    event.preventDefault()
    const trimmed = value.trim()
    save(trimmed === '' ? null : trimmed)
  }

  return (
    <li className="rounded border border-amber-600/60 bg-brown-950/30 p-4 motion-safe:animate-fade-in-up">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="min-w-0 break-words text-lg text-camel-300">{target.title}</h3>
        <span className={cn('inline-flex shrink-0 items-center gap-2 text-sm', found ? 'text-green-400' : 'text-amber-400')}>
          <span aria-hidden="true" className={cn('size-2 rounded-full', found ? 'bg-green-400' : 'bg-amber-500')} />
          {found ? 'GRM file found' : GRM_NOT_FOUND}
        </span>
      </div>

      <dl className="mt-3 space-y-2 text-sm">
        <div>
          <dt className="text-gray-400">File</dt>
          <dd className="break-all font-mono text-xs text-gray-200">
            {found ? target.filePath : 'Log in to this game version with GRM enabled, then log out or /reload.'}
          </dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-gray-400">Last upload</dt>
          <dd className="tabular-nums text-gray-200">{formatDateTime(target.lastUploadAt)}</dd>
        </div>
        {target.pathOverride && !editing && (
          <div>
            <dt className="text-gray-400">Custom path</dt>
            <dd className="break-all font-mono text-xs text-gray-200">{target.pathOverride}</dd>
          </div>
        )}
      </dl>

      {editing ? (
        <form className="mt-4 space-y-2" onSubmit={onSubmit}>
          <label htmlFor={id} className="block text-sm font-medium text-gray-300">
            Path to search
          </label>
          <input
            id={id}
            className={inputClassName}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={overridePlaceholder(target.clientFolder)}
            maxLength={1024}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={`${id}-hint`}
          />
          <p id={`${id}-hint`} className={cn('text-xs', error ? 'text-red-300' : 'text-gray-400')}>
            {error ?? OVERRIDE_HELP}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>
              Save
            </Button>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setEditing(false)
                setError(null)
                setValue(target.pathOverride ?? '')
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="mt-3 flex flex-wrap gap-1">
          <Button variant="quiet" onClick={() => setEditing(true)}>
            {target.pathOverride ? 'Change custom path' : 'Use a different path'}
          </Button>
          {target.pathOverride && (
            <Button variant="quiet" disabled={busy} onClick={() => save(null)}>
              Use the default path
            </Button>
          )}
        </div>
      )}
      {!editing && error && <p className="mt-2 text-xs text-red-300">{error}</p>}
    </li>
  )
}
