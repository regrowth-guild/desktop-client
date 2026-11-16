import crypto from 'node:crypto'
import path from 'node:path'

// Temp-file + fsync + rename writes. The data is flushed to disk before the rename, so a crash or power loss
// leaves either the old file or the complete new one, never a truncated one. `fs` is injected (the Node `fs`
// module, or a test fake). The temp file is removed if the write or rename fails.
//
// There is one implementation, synchronous. The files written (settings.json, tokens.bin) are a few hundred
// bytes, so writeFileAtomic runs it rather than keeping a second async copy of the algorithm in step.

const tmpPathFor = (filePath) => `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`

export function writeFileAtomicSync(fs, filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = tmpPathFor(filePath)
  try {
    const fd = fs.openSync(tmp, 'w')
    try {
      fs.writeFileSync(fd, data)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmp, filePath)
  } catch (err) {
    try {
      fs.unlinkSync(tmp)
    } catch {
      // temp file may not exist
    }
    throw err
  }
}

/** Promise form of writeFileAtomicSync, for callers that chain writes. */
export async function writeFileAtomic(fs, filePath, data) {
  writeFileAtomicSync(fs, filePath, data)
}
