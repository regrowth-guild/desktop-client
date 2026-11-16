// The device headers sent on every API and token request (spec § 6.4, R31).
//
// Header values must be ByteStrings, so a device name such as "Ben’s MacBook Pro" (U+2019) or one holding an
// emoji would make `Headers`/`fetch` throw. The name is trimmed, each code point outside printable ASCII
// (0x20–0x7E) becomes '?', it is capped at 100 characters, and an empty result falls back to the app's name.
// The name is only a label for the officer's account page; the device is identified by its id.

export const DEFAULT_DEVICE_NAME = 'Regrowth Desktop'
const MAX_NAME_LENGTH = 100

export function deviceName(name) {
  if (typeof name !== 'string') return DEFAULT_DEVICE_NAME
  let out = ''
  for (const ch of name.trim()) {
    const c = ch.codePointAt(0)
    out += c >= 0x20 && c <= 0x7e ? ch : '?'
  }
  out = out.trim().slice(0, MAX_NAME_LENGTH).trimEnd()
  return out || DEFAULT_DEVICE_NAME
}

export function deviceHeaders(device) {
  return {
    'X-Desktop-Client-Id': String(device.id),
    'X-Desktop-Client-Name': deviceName(device.name)
  }
}
