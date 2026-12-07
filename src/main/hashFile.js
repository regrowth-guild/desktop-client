import crypto from 'node:crypto'

/** Streams the file through SHA-256 and returns lower-case hex, never loading it whole. */
export function hashFile(filePath, { createReadStream }) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}
