import { pathToFileURL } from 'node:url'

export function checkReleaseEnv(env) {
  const value = env?.MAIN_VITE_SITE_URL
  let ok = false
  try {
    const u = new URL(value)
    ok = u.protocol === 'https:' && u.hostname !== ''
  } catch {
    ok = false
  }
  if (ok) return { ok: true }
  return {
    ok: false,
    message: `MAIN_VITE_SITE_URL must be an https:// URL for a release build (got ${value ? JSON.stringify(value) : 'nothing'}).`
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = checkReleaseEnv(process.env)
  if (!result.ok) {
    console.error(result.message)
    process.exit(1)
  }
}
