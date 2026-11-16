import crypto from 'node:crypto'
import path from 'node:path'

// Temp-file + rename writes, so a crash mid-write never leaves a truncated file. `fs` is injected (the Node
// `fs` module, or a test fake). The temp file is removed if the write or rename fails.

const tmpPathFor = (filePath) => `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`

export function writeFileAtomicSync(fs, filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = tmpPathFor(filePath)
  try {
    fs.writeFileSync(tmp, data)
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

export async function writeFileAtomic(fs, filePath, data) {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true })
  const tmp = tmpPathFor(filePath)
  try {
    await fs.promises.writeFile(tmp, data)
    await fs.promises.rename(tmp, filePath)
  } catch (err) {
    await fs.promises.rm?.(tmp, { force: true }).catch(() => {})
    throw err
  }
}
