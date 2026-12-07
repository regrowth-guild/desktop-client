import path from 'node:path'

// Relative-path containment checks, so C:\WoW2 is not inside C:\WoW and a child folder named `..foo` is.
// Both paths must already be absolute and resolved.

/** True when `target` is `root` or inside it. */
export function isWithin(root, target) {
  const rel = path.relative(root, target)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

/** True when `target` is strictly inside `root` (not `root` itself). */
export const isStrictlyInside = (root, target) => path.relative(root, target) !== '' && isWithin(root, target)
