// Generates the tray icons: resources/tray/<status>.png (16x16) and <status>@2x.png (32x32), which
// Electron's nativeImage.createFromPath picks up automatically on high-DPI screens.
//
// No image tool is a dependency, so the icons are drawn here with 4x4 supersampling and written as RGBA
// PNGs with node:zlib. Each status has its own shape as well as its own colour, so it reads without colour.
//
//   node scripts/make-tray-icons.mjs
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const OUT = path.resolve(import.meta.dirname, '..', 'resources', 'tray')

// Colours from the site's tokens (regrowth-website resources/css/app.css) plus Tailwind green/amber/gray.
const C = {
  outline: [20, 14, 9, 230], // brown-950
  teal: [33, 185, 191, 255], // verdant-300
  blue: [0, 177, 231, 255], // forever-200
  gold: [248, 183, 0, 255], // primary
  green: [34, 197, 94, 255], // green-500
  camel: [234, 207, 166, 255], // camel-400
  amber: [245, 158, 11, 255], // amber-500
  gray: [156, 163, 175, 255], // gray-400
  white: [255, 255, 255, 255],
  dark: [20, 14, 9, 255]
}

// ---- shapes in unit coordinates (0..1) ----
const disc = (cx, cy, r) => (x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r
const ring = (cx, cy, r, w) => (x, y) => {
  const d = Math.hypot(x - cx, y - cy)
  return d <= r && d >= r - w
}
const capsule = (ax, ay, bx, by, w) => (x, y) => {
  const dx = bx - ax
  const dy = by - ay
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy)) <= w / 2
}
const triangle = (p0, p1, p2) => (x, y) => {
  const s = (a, b) => (x - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (y - b[1])
  const d1 = s(p0, p1)
  const d2 = s(p1, p2)
  const d3 = s(p2, p0)
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))
}
const check = (w) => (x, y) => capsule(0.28, 0.52, 0.44, 0.68, w)(x, y) || capsule(0.44, 0.68, 0.73, 0.35, w)(x, y)

// Each icon is a list of [shape, colour] layers, painted in order.
const filled = (colour, glyph) => [
  [disc(0.5, 0.5, 0.48), C.outline],
  [disc(0.5, 0.5, 0.41), colour],
  ...(glyph ? [[glyph, C.white]] : [])
]

const ICONS = {
  idle: filled(C.teal),
  uploading: filled(C.blue, (x, y) => triangle([0.5, 0.22], [0.26, 0.5], [0.74, 0.5])(x, y) || capsule(0.5, 0.45, 0.5, 0.76, 0.16)(x, y)),
  uploaded: filled(C.gold, check(0.14)),
  synced: filled(C.green, check(0.14)),
  'needs-setup': [
    [disc(0.5, 0.5, 0.48), C.outline],
    [ring(0.5, 0.5, 0.42, 0.13), C.camel],
    [disc(0.5, 0.5, 0.13), C.camel]
  ],
  warning: [
    [triangle([0.5, 0.02], [-0.02, 0.96], [1.02, 0.96]), C.outline],
    [triangle([0.5, 0.12], [0.08, 0.89], [0.92, 0.89]), C.amber],
    [capsule(0.5, 0.38, 0.5, 0.6, 0.13), C.dark],
    [disc(0.5, 0.76, 0.07), C.dark]
  ],
  'signed-out': [
    [disc(0.5, 0.5, 0.48), C.outline],
    [ring(0.5, 0.5, 0.42, 0.13), C.gray],
    [capsule(0.27, 0.73, 0.73, 0.27, 0.13), C.gray]
  ]
}

function render(layers, size) {
  const px = new Float64Array(size * size * 4)
  const N = 4
  for (let py = 0; py < size; py++) {
    for (let pxi = 0; pxi < size; pxi++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let sy = 0; sy < N; sy++) {
        for (let sx = 0; sx < N; sx++) {
          const x = (pxi + (sx + 0.5) / N) / size
          const y = (py + (sy + 0.5) / N) / size
          // Composite the layers for this sample (source-over, premultiplied).
          let sr = 0
          let sg = 0
          let sb = 0
          let sa = 0
          for (const [shape, colour] of layers) {
            if (!shape(x, y)) continue
            const ca = colour[3] / 255
            sr = colour[0] * ca + sr * (1 - ca)
            sg = colour[1] * ca + sg * (1 - ca)
            sb = colour[2] * ca + sb * (1 - ca)
            sa = ca + sa * (1 - ca)
          }
          r += sr
          g += sg
          b += sb
          a += sa
        }
      }
      const n = N * N
      const i = (py * size + pxi) * 4
      const alpha = a / n
      px[i] = alpha > 0 ? r / n / alpha : 0
      px[i + 1] = alpha > 0 ? g / n / alpha : 0
      px[i + 2] = alpha > 0 ? b / n / alpha : 0
      px[i + 3] = alpha * 255
    }
  }
  return Buffer.from(Array.from(px, (v) => Math.max(0, Math.min(255, Math.round(v)))))
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (buf) => {
  let c = 0xffffffff
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

function png(rgba, size) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8 // bit depth
  header[9] = 6 // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1))
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0 // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

fs.mkdirSync(OUT, { recursive: true })
for (const [name, layers] of Object.entries(ICONS)) {
  fs.writeFileSync(path.join(OUT, `${name}.png`), png(render(layers, 16), 16))
  fs.writeFileSync(path.join(OUT, `${name}@2x.png`), png(render(layers, 32), 32))
}
console.log(`Wrote ${Object.keys(ICONS).length * 2} icons to ${path.relative(process.cwd(), OUT)}`)
