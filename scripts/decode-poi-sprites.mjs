import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sourceDir = path.join(root, 'scripts/poi-sprites-v09')
const outDir = path.join(root, 'public/assets/v09')

const expected = {
  waterfall: 31232,
  bat_cave: 29704,
  turtle_beach: 24820,
  coral_reef: 28830,
  bauxite_pit: 29824,
  botanical_outpost: 32600,
  terrace_shrine: 34596,
  hot_springs: 27934,
  fishing_bank: 24022,
}

fs.mkdirSync(outDir, { recursive: true })

for (const [kind, size] of Object.entries(expected)) {
  const source = path.join(sourceDir, `${kind}.webp.b64`)
  const bytes = Buffer.from(fs.readFileSync(source, 'utf8').trim(), 'base64')
  if (bytes.length !== size || bytes.subarray(0, 4).toString('ascii') !== 'RIFF' || bytes.subarray(8, 12).toString('ascii') !== 'WEBP') {
    throw new Error(`Decoded ${kind}.webp is not the expected painterly sprite`)
  }
  fs.writeFileSync(path.join(outDir, `${kind}.webp`), bytes)
}
