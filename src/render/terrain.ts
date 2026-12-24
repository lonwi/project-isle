import { hash2, valueNoise } from '../sim-core/rng.ts'
import type { SimState, Tile } from '../sim-core/index.ts'
import { isoToScreen, screenToIso, TILE_H, TILE_W } from './iso.ts'

export interface TerrainFrame {
  canvas: HTMLCanvasElement
  originX: number
  originY: number
  coast: { x: number; y: number }[]
}

const PAD = 90
export const TERRAIN_SCALE = 0.5
export const TERRAIN_CHUNK = 16

export interface TerrainChunk {
  canvas: HTMLCanvasElement
  originX: number
  originY: number
  cx: number
  cy: number
  key: string
}

export function terrainScale(width: number): number {
  if (width >= 128) return 0.28
  if (width >= 96) return 0.36
  return 0.5
}

export function terrainBounds(width: number, height: number, scale = terrainScale(width)): {
  originX: number
  originY: number
  canvasW: number
  canvasH: number
} {
  const corners = [
    isoToScreen(0, 0, 0),
    isoToScreen(width - 1, 0, 0),
    isoToScreen(0, height - 1, 0),
    isoToScreen(width - 1, height - 1, 0),
  ]
  const minX = Math.min(...corners.map((c) => c.sx)) - TILE_W
  const maxX = Math.max(...corners.map((c) => c.sx)) + TILE_W
  const minY = Math.min(...corners.map((c) => c.sy)) - TILE_H * 2
  const maxY = Math.max(...corners.map((c) => c.sy)) + TILE_H * 2
  return {
    originX: minX - PAD,
    originY: minY - PAD,
    canvasW: Math.ceil((maxX - minX + PAD * 2) * scale),
    canvasH: Math.ceil((maxY - minY + PAD * 2) * scale),
  }
}

interface FieldPack {
  landMask: Float32Array
  landDist: Float32Array
  oceanDist: Float32Array
  riverDist: Float32Array
  coast: { x: number; y: number }[]
}

function buildFields(state: SimState): FieldPack {
  const landMask = Float32Array.from(state.tiles, (tile) => (tile.kind === 'ocean' ? 0 : 1))
  const landDist = distanceField(state, (tile) => tile.kind !== 'ocean')
  const oceanDist = distanceField(state, (tile) => tile.kind === 'ocean')
  const riverDist = distanceField(state, (tile) => tile.kind === 'river')
  const coast: { x: number; y: number }[] = []
  for (const tile of state.tiles) {
    if (tile.kind === 'sand' || (tile.kind !== 'ocean' && oceanDist[tile.y * state.width + tile.x] <= 1)) {
      if (hash2(tile.x, tile.y, state.seed + 4) > 0.72) coast.push({ x: tile.x, y: tile.y })
    }
  }
  return { landMask, landDist, oceanDist, riverDist, coast }
}

export function bakeTerrain(state: SimState): TerrainFrame {
  const scale = terrainScale(state.width)
  const bounds = terrainBounds(state.width, state.height, scale)
  const fields = buildFields(state)
  const canvas = rasterChunk(state, fields, bounds.originX, bounds.originY, bounds.canvasW, bounds.canvasH, scale, 0, 0, state.width, state.height)
  return { canvas, originX: bounds.originX, originY: bounds.originY, coast: fields.coast }
}

export function bakeTerrainChunks(state: SimState): { chunks: TerrainChunk[]; coast: { x: number; y: number }[]; scale: number } {
  const full = bakeTerrain(state)
  const scale = terrainScale(state.width)
  const chunks: TerrainChunk[] = []
  const cols = Math.ceil(state.width / TERRAIN_CHUNK)
  const rows = Math.ceil(state.height / TERRAIN_CHUNK)
  const sliceW = Math.ceil(full.canvas.width / cols)
  const sliceH = Math.ceil(full.canvas.height / rows)
  const pad = 2
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const x0 = cx * TERRAIN_CHUNK
      const y0 = cy * TERRAIN_CHUNK
      const x1 = Math.min(state.width, x0 + TERRAIN_CHUNK)
      const y1 = Math.min(state.height, y0 + TERRAIN_CHUNK)
      const sx = Math.max(0, cx * sliceW - (cx > 0 ? pad : 0))
      const sy = Math.max(0, cy * sliceH - (cy > 0 ? pad : 0))
      const sx1 = Math.min(full.canvas.width, (cx + 1) * sliceW + (cx < cols - 1 ? pad : 0))
      const sy1 = Math.min(full.canvas.height, (cy + 1) * sliceH + (cy < rows - 1 ? pad : 0))
      const sw = Math.max(1, sx1 - sx)
      const sh = Math.max(1, sy1 - sy)
      const canvas = document.createElement('canvas')
      canvas.width = sw
      canvas.height = sh
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('2d context unavailable')
      ctx.drawImage(full.canvas, sx, sy, sw, sh, 0, 0, sw, sh)
      chunks.push({
        canvas,
        originX: full.originX + sx / scale,
        originY: full.originY + sy / scale,
        cx,
        cy,
        key: chunkSignature(state, x0, y0, x1, y1),
      })
    }
  }
  return { chunks, coast: full.coast, scale }
}

function rasterChunk(
  state: SimState,
  fields: FieldPack,
  originX: number,
  originY: number,
  canvasW: number,
  canvasH: number,
  scale: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = canvasW
  canvas.height = canvasH
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2d context unavailable')
  const image = ctx.createImageData(canvasW, canvasH)
  const data = image.data
  for (let py = 0; py < canvasH; py++) {
    const sy = originY + py / scale
    for (let px = 0; px < canvasW; px++) {
      const sx = originX + px / scale
      const warp = (valueNoise(sx * 0.018, sy * 0.024, state.seed) - 0.5) * 8
      const iso = screenToIso(sx + warp, sy + warp * 0.4)
      const sample = sampleIsland(state, iso.x, iso.y, fields.landMask, fields.landDist, fields.oceanDist, fields.riverDist)
      const i = (py * canvasW + px) * 4
      data[i] = sample.r
      data[i + 1] = sample.g
      data[i + 2] = sample.b
      data[i + 3] = 255
    }
  }
  ctx.putImageData(image, 0, 0)
  paintCanopyMass(ctx, state, originX, originY, scale, x0, y0, x1, y1)
  paintCoastDetails(ctx, state, originX, originY, scale, x0, y0, x1, y1)
  paintVillageYards(ctx, state, originX, originY, scale)
  return canvas
}

export function chunkSignature(state: SimState, x0: number, y0: number, x1: number, y1: number): string {
  let sig = `${state.seed}:${x0},${y0}:`
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const tile = state.tiles[y * state.width + x]
      sig += `${tile.kind[0]}${tile.elevation}${tile.biome[0]}`
    }
  }
  return sig
}

export function bakeFog(_state: SimState): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = 2
  canvas.height = 2
  return canvas
}

function sampleIsland(
  state: SimState,
  fx: number,
  fy: number,
  landMask: Float32Array,
  landDist: Float32Array,
  oceanDist: Float32Array,
  riverDist: Float32Array,
): { r: number; g: number; b: number } {
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  const tx = fx - x0
  const ty = fy - y0
  const land = bilerp(state, landMask, x0, y0, tx, ty, 0)
  const toLand = bilerp(state, landDist, x0, y0, tx, ty, 8)
  const toOcean = bilerp(state, oceanDist, x0, y0, tx, ty, 8)
  const toRiver = bilerp(state, riverDist, x0, y0, tx, ty, 8)
  const n = valueNoise(fx * 1.7, fy * 1.7, state.seed + 3)
  const n2 = valueNoise(fx * 4.2, fy * 4.2, state.seed + 11)

  if (land < 0.46) {
    const depth = clamp(toLand / 7, 0, 1)
    let r = lerp(46, 8, depth)
    let g = lerp(168, 62, depth)
    let b = lerp(164, 78, depth)
    if (land > 0.28) {
      const foam = (land - 0.28) / 0.18
      r = lerp(r, 236, foam * 0.85)
      g = lerp(g, 246, foam * 0.85)
      b = lerp(b, 236, foam * 0.8)
    }
    const sparkle = n2 > 0.93 ? 8 : 0
    return { r: r + sparkle, g: g + sparkle, b: b + sparkle * 0.6 }
  }

  const color = blendTerrain(state, x0, y0, tx, ty)
  let r = color.r
  let g = color.g
  let b = color.b

  if (toRiver < 1.35) {
    const riverMix = clamp(1.15 - toRiver, 0, 1)
    r = lerp(r, 42, riverMix)
    g = lerp(g, 156, riverMix)
    b = lerp(b, 158, riverMix)
    if (toRiver > 0.55 && toRiver < 1.15) {
      r = lerp(r, 92, 0.35)
      g = lerp(g, 118, 0.25)
      b = lerp(b, 78, 0.2)
    }
  }

  if (toOcean < 1.6 && land > 0.46) {
    const beach = clamp(1.5 - toOcean, 0, 1)
    r = lerp(r, 226, beach * 0.72)
    g = lerp(g, 206, beach * 0.72)
    b = lerp(b, 154, beach * 0.55)
  }

  const elev = sampleElevation(state, fx, fy)
  const slope = sampleElevation(state, fx + 0.8, fy) - sampleElevation(state, fx - 0.8, fy)
  const biome = sampleBiome(state, fx, fy)
  if (biome === 'mangrove' || biome === 'swamp') {
    r = lerp(r, 62, 0.28)
    g = lerp(g, 108, 0.22)
    b = lerp(b, 72, 0.18)
  } else if (biome === 'montane') {
    r = lerp(r, 128, 0.22)
    g = lerp(g, 124, 0.18)
    b = lerp(b, 112, 0.16)
  }
  const light = 1 + elev * 0.05 + slope * 0.04 + (n - 0.5) * 0.04
  r = clamp(r * light + (n2 - 0.5) * 4, 0, 255)
  g = clamp(g * light + (n - 0.5) * 3, 0, 255)
  b = clamp(b * (light - 0.02), 0, 255)

  if (toOcean < 0.85 && land > 0.5 && land < 0.62) {
    r = lerp(r, 245, 0.35)
    g = lerp(g, 248, 0.35)
    b = lerp(b, 236, 0.28)
  }
  return { r, g, b }
}

function blendTerrain(state: SimState, x0: number, y0: number, tx: number, ty: number): { r: number; g: number; b: number } {
  const c00 = terrainColor(tileOrOcean(state, x0, y0))
  const c10 = terrainColor(tileOrOcean(state, x0 + 1, y0))
  const c01 = terrainColor(tileOrOcean(state, x0, y0 + 1))
  const c11 = terrainColor(tileOrOcean(state, x0 + 1, y0 + 1))
  return {
    r: lerp(lerp(c00.r, c10.r, tx), lerp(c01.r, c11.r, tx), ty),
    g: lerp(lerp(c00.g, c10.g, tx), lerp(c01.g, c11.g, tx), ty),
    b: lerp(lerp(c00.b, c10.b, tx), lerp(c01.b, c11.b, tx), ty),
  }
}

function terrainColor(tile: Tile): { r: number; g: number; b: number } {
  switch (tile.kind) {
    case 'sand':
      return { r: 226, g: 204, b: 150 }
    case 'grass':
      return { r: 118, g: 164, b: 74 }
    case 'forest':
      return { r: 62, g: 118, b: 58 }
    case 'jungle':
      return { r: 42, g: 92, b: 48 }
    case 'rock':
      return { r: 138, g: 132, b: 118 }
    case 'clearing':
      return { r: 168, g: 132, b: 78 }
    case 'river':
      return { r: 46, g: 158, b: 160 }
    default:
      return { r: 18, g: 78, b: 88 }
  }
}

function paintCanopyMass(
  ctx: CanvasRenderingContext2D,
  state: SimState,
  originX: number,
  originY: number,
  scale = terrainScale(state.width),
  x0 = 0,
  y0 = 0,
  x1 = state.width,
  y1 = state.height,
): void {
  const greens = ['#1d5330', '#2a6b38', '#3d8440', '#5c9a48', '#86b85a', '#2f7440', '#6aa34e']
  for (const tile of state.tiles) {
    if (tile.x < x0 - 1 || tile.y < y0 - 1 || tile.x >= x1 + 1 || tile.y >= y1 + 1) continue
    if (tile.kind !== 'forest' && tile.kind !== 'jungle') continue
    const pos = isoToScreen(tile.x, tile.y, tile.elevation)
    const x = (pos.sx - originX) * scale
    const y = (pos.sy - originY) * scale
    const blobs = tile.kind === 'jungle' ? 5 : 3
    for (let i = 0; i < blobs; i++) {
      const ox = (hash2(tile.x, tile.y, state.seed + i * 5) - 0.5) * 22
      const oy = (hash2(tile.y, tile.x, state.seed + 9 + i) - 0.5) * 12
      const rx = 11 + hash2(tile.x, i, state.seed + 2) * 8
      const ry = 6 + hash2(tile.y, i, state.seed + 4) * 4
      const flower = hash2(tile.x, tile.y, state.seed + 30) > 0.985 && i === 0
      ctx.fillStyle = flower ? (tile.variant % 2 === 0 ? '#d7a0b0' : '#d7c56a') : greens[(tile.variant + i) % greens.length]
      ctx.globalAlpha = tile.kind === 'jungle' ? 0.72 : 0.56
      ctx.beginPath()
      ctx.ellipse(x + ox, y + oy - 2, rx, ry, (i - 1) * 0.3, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  ctx.globalAlpha = 1
}

function paintCoastDetails(
  ctx: CanvasRenderingContext2D,
  state: SimState,
  originX: number,
  originY: number,
  scale = terrainScale(state.width),
  x0 = 0,
  y0 = 0,
  x1 = state.width,
  y1 = state.height,
): void {
  for (const tile of state.tiles) {
    if (tile.x < x0 - 1 || tile.y < y0 - 1 || tile.x >= x1 + 1 || tile.y >= y1 + 1) continue
    if (tile.kind === 'ocean') continue
    const nearOcean = neighbors(state, tile).some((n) => n.kind === 'ocean')
    if (!nearOcean) continue
    if (hash2(tile.x, tile.y, state.seed + 21) < 0.62) continue
    const pos = isoToScreen(tile.x, tile.y, 0)
    const x = (pos.sx - originX) * scale
    const y = (pos.sy - originY) * scale
    ctx.fillStyle = 'rgba(92, 88, 78, 0.55)'
    ctx.beginPath()
    ctx.ellipse(x + 4, y + 3, 4, 2, 0.3, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = 'rgba(168, 164, 150, 0.45)'
    ctx.beginPath()
    ctx.ellipse(x + 3, y + 2, 2.2, 1.2, 0.2, 0, Math.PI * 2)
    ctx.fill()
  }

  for (const tile of state.tiles) {
    if (tile.kind !== 'rock' && tile.elevation < 3) continue
    const pos = isoToScreen(tile.x, tile.y, tile.elevation)
    const x = (pos.sx - originX) * scale
    const y = (pos.sy - originY - tile.elevation * 3) * scale
    ctx.fillStyle = 'rgba(28, 32, 24, 0.22)'
    ctx.beginPath()
    ctx.ellipse(x + 5, y + 6, 8, 3, 0, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = tile.kind === 'rock' ? '#8d8778' : '#6d7a58'
    ctx.beginPath()
    ctx.moveTo(x - 6, y + 3)
    ctx.lineTo(x - 2, y - 5 - tile.elevation)
    ctx.lineTo(x + 5, y - 3)
    ctx.lineTo(x + 7, y + 4)
    ctx.closePath()
    ctx.fill()
    ctx.fillStyle = 'rgba(230, 226, 210, 0.28)'
    ctx.beginPath()
    ctx.moveTo(x - 2, y - 5 - tile.elevation)
    ctx.lineTo(x + 2, y - 1)
    ctx.lineTo(x - 1, y + 1)
    ctx.closePath()
    ctx.fill()
  }
}

function paintVillageYards(
  ctx: CanvasRenderingContext2D,
  state: SimState,
  originX: number,
  originY: number,
  scale = terrainScale(state.width),
): void {
  const hq = state.buildings.find((b) => b.kind === 'hq')
  for (const building of state.buildings) {
    if (building.kind !== 'village' && building.kind !== 'hq') continue
    const pos = isoToScreen(building.x, building.y, 0)
    const x = (pos.sx - originX) * scale
    const y = (pos.sy - originY) * scale
    const yard = ctx.createRadialGradient(x, y, 2, x, y, 23)
    yard.addColorStop(0, 'rgba(186, 150, 92, 0.55)')
    yard.addColorStop(1, 'rgba(186, 150, 92, 0)')
    ctx.fillStyle = yard
    ctx.beginPath()
    ctx.ellipse(x, y + 2, 24, 11, 0, 0, Math.PI * 2)
    ctx.fill()
    if (hq && building.kind === 'village') {
      const from = isoToScreen(hq.x, hq.y, 0)
      ctx.strokeStyle = 'rgba(150, 116, 70, 0.35)'
      ctx.lineWidth = 3
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo((from.sx - originX) * scale, (from.sy - originY) * scale)
      ctx.quadraticCurveTo(
        ((from.sx + pos.sx) / 2 - originX + 12) * scale,
        ((from.sy + pos.sy) / 2 - originY - 8) * scale,
        x,
        y,
      )
      ctx.stroke()
    }
  }
}

function distanceField(state: SimState, match: (tile: Tile) => boolean): Float32Array {
  const dist = new Float32Array(state.tiles.length)
  dist.fill(99)
  const queue: number[] = []
  for (let i = 0; i < state.tiles.length; i++) {
    if (!match(state.tiles[i])) continue
    dist[i] = 0
    queue.push(i)
  }
  let head = 0
  while (head < queue.length) {
    const i = queue[head++]
    const tile = state.tiles[i]
    const next = dist[i] + 1
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = tile.x + dx
      const y = tile.y + dy
      if (x < 0 || y < 0 || x >= state.width || y >= state.height) continue
      const ni = y * state.width + x
      if (next >= dist[ni]) continue
      dist[ni] = next
      queue.push(ni)
    }
  }
  return dist
}

function bilerp(
  state: SimState,
  field: Float32Array,
  x0: number,
  y0: number,
  tx: number,
  ty: number,
  fallback: number,
): number {
  const v00 = fieldAt(state, field, x0, y0, fallback)
  const v10 = fieldAt(state, field, x0 + 1, y0, fallback)
  const v01 = fieldAt(state, field, x0, y0 + 1, fallback)
  const v11 = fieldAt(state, field, x0 + 1, y0 + 1, fallback)
  return lerp(lerp(v00, v10, tx), lerp(v01, v11, tx), ty)
}

function fieldAt(state: SimState, field: Float32Array, x: number, y: number, fallback: number): number {
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return fallback
  return field[y * state.width + x]
}

function sampleElevation(state: SimState, fx: number, fy: number): number {
  const x = Math.round(fx)
  const y = Math.round(fy)
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return 0
  return state.tiles[y * state.width + x]?.elevation ?? 0
}

function sampleBiome(state: SimState, fx: number, fy: number): Tile['biome'] {
  const x = Math.round(fx)
  const y = Math.round(fy)
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return 'beach'
  return state.tiles[y * state.width + x]?.biome ?? 'beach'
}

function tileOrOcean(state: SimState, x: number, y: number): Tile {
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) {
    return OCEAN_TILE
  }
  return state.tiles[y * state.width + x]
}

const OCEAN_TILE: Tile = {
  x: -1,
  y: -1,
  kind: 'ocean',
  elevation: 0,
  forestHealth: 0,
  biodiversity: 0,
  pollution: 0,
  timber: 0,
  timberMax: 0,
  explored: true,
  hiddenSite: null,
  discovered: false,
  biome: 'beach',
  deposit: null,
  depositAmount: 0,
  surveyed: false,
  variant: 0,
}

function neighbors(state: SimState, tile: Tile): Tile[] {
  const out: Tile[] = []
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const x = tile.x + dx
    const y = tile.y + dy
    if (x < 0 || y < 0 || x >= state.width || y >= state.height) continue
    out.push(state.tiles[y * state.width + x])
  }
  return out
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

export function kindSignature(state: SimState): string {
  let sig = `${state.seed}:${state.width}:`
  for (const tile of state.tiles) sig += tile.kind[0] + tile.elevation
  return sig
}

export function fogSignature(state: SimState): string {
  return `${state.seed}:${state.discoveries.length}`
}
