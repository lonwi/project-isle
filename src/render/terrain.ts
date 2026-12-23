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

export function terrainBounds(width: number, height: number): {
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
    canvasW: Math.ceil((maxX - minX + PAD * 2) * TERRAIN_SCALE),
    canvasH: Math.ceil((maxY - minY + PAD * 2) * TERRAIN_SCALE),
  }
}

export function bakeTerrain(state: SimState): TerrainFrame {
  const bounds = terrainBounds(state.width, state.height)
  const canvas = document.createElement('canvas')
  canvas.width = bounds.canvasW
  canvas.height = bounds.canvasH
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2d context unavailable')
  const image = ctx.createImageData(bounds.canvasW, bounds.canvasH)
  const data = image.data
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

  for (let py = 0; py < bounds.canvasH; py++) {
    const sy = bounds.originY + py / TERRAIN_SCALE
    for (let px = 0; px < bounds.canvasW; px++) {
      const sx = bounds.originX + px / TERRAIN_SCALE
      const warp = (valueNoise(sx * 0.035, sy * 0.05, state.seed) - 0.5) * 10
      const iso = screenToIso(sx + warp, sy + warp * 0.45)
      const sample = sampleIsland(state, iso.x, iso.y, landMask, landDist, oceanDist, riverDist)
      const i = (py * bounds.canvasW + px) * 4
      data[i] = sample.r
      data[i + 1] = sample.g
      data[i + 2] = sample.b
      data[i + 3] = 255
    }
  }
  ctx.putImageData(image, 0, 0)
  paintCanopyMass(ctx, state, bounds.originX, bounds.originY)
  paintCoastDetails(ctx, state, bounds.originX, bounds.originY)
  paintVillageYards(ctx, state, bounds.originX, bounds.originY)
  return { canvas, originX: bounds.originX, originY: bounds.originY, coast }
}

export function bakeFog(state: SimState): HTMLCanvasElement {
  const bounds = terrainBounds(state.width, state.height)
  const canvas = document.createElement('canvas')
  canvas.width = bounds.canvasW
  canvas.height = bounds.canvasH
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2d context unavailable')
  ctx.clearRect(0, 0, canvas.width, canvas.height)

  for (const tile of state.tiles) {
    if (tile.explored || tile.kind === 'ocean') continue
    const edge = exploredNeighbor(state, tile)
    const pos = isoToScreen(tile.x, tile.y, tile.elevation)
    const x = (pos.sx - bounds.originX) * TERRAIN_SCALE
    const y = (pos.sy - bounds.originY) * TERRAIN_SCALE
    const radius = (edge ? 34 : 46) * TERRAIN_SCALE
    const mist = ctx.createRadialGradient(x, y - 6, 4, x, y, radius)
    const alpha = edge ? 0.34 : 0.58
    mist.addColorStop(0, `rgba(214, 232, 220, ${alpha})`)
    mist.addColorStop(0.45, `rgba(168, 204, 190, ${alpha * 0.72})`)
    mist.addColorStop(1, 'rgba(150, 190, 180, 0)')
    ctx.fillStyle = mist
    ctx.beginPath()
    ctx.ellipse(x, y - 4, radius * 1.15, radius * 0.62, 0, 0, Math.PI * 2)
    ctx.fill()
  }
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
    const sparkle = n2 > 0.82 ? 18 : 0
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
  const light = 1 + elev * 0.045 + (n - 0.5) * 0.08
  r = clamp(r * light + (n2 - 0.5) * 10, 0, 255)
  g = clamp(g * light + (n - 0.5) * 8, 0, 255)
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
): void {
  const greens = ['#1d5330', '#2a6b38', '#3d8440', '#5c9a48', '#86b85a', '#2f7440', '#6aa34e']
  for (const tile of state.tiles) {
    if (tile.kind !== 'forest' && tile.kind !== 'jungle') continue
    const pos = isoToScreen(tile.x, tile.y, tile.elevation)
    const x = (pos.sx - originX) * TERRAIN_SCALE
    const y = (pos.sy - originY) * TERRAIN_SCALE
    const blobs = tile.kind === 'jungle' ? 6 : 4
    for (let i = 0; i < blobs; i++) {
      const ox = (hash2(tile.x, tile.y, state.seed + i * 5) - 0.5) * 22
      const oy = (hash2(tile.y, tile.x, state.seed + 9 + i) - 0.5) * 12
      const rx = 10 + hash2(tile.x, i, state.seed + 2) * 8
      const ry = 6 + hash2(tile.y, i, state.seed + 4) * 4
      const flower = hash2(tile.x, tile.y, state.seed + 30) > 0.985 && i === 0
      ctx.fillStyle = flower ? (tile.variant % 2 === 0 ? '#d7a0b0' : '#d7c56a') : greens[(tile.variant + i) % greens.length]
      ctx.globalAlpha = tile.kind === 'jungle' ? 0.78 : 0.62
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
): void {
  for (const tile of state.tiles) {
    if (tile.kind === 'ocean') continue
    const nearOcean = neighbors(state, tile).some((n) => n.kind === 'ocean')
    if (!nearOcean) continue
    if (hash2(tile.x, tile.y, state.seed + 21) < 0.62) continue
    const pos = isoToScreen(tile.x, tile.y, 0)
    const x = (pos.sx - originX) * TERRAIN_SCALE
    const y = (pos.sy - originY) * TERRAIN_SCALE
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
    const x = (pos.sx - originX) * TERRAIN_SCALE
    const y = (pos.sy - originY - tile.elevation * 3) * TERRAIN_SCALE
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
): void {
  const hq = state.buildings.find((b) => b.kind === 'hq')
  for (const building of state.buildings) {
    if (building.kind !== 'village' && building.kind !== 'hq') continue
    const pos = isoToScreen(building.x, building.y, 0)
    const x = (pos.sx - originX) * TERRAIN_SCALE
    const y = (pos.sy - originY) * TERRAIN_SCALE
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
      ctx.moveTo((from.sx - originX) * TERRAIN_SCALE, (from.sy - originY) * TERRAIN_SCALE)
      ctx.quadraticCurveTo(
        ((from.sx + pos.sx) / 2 - originX + 12) * TERRAIN_SCALE,
        ((from.sy + pos.sy) / 2 - originY - 8) * TERRAIN_SCALE,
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

function exploredNeighbor(state: SimState, tile: Tile): boolean {
  return neighbors(state, tile).some((n) => n.explored)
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
  let n = 0
  for (const tile of state.tiles) if (tile.explored) n++
  return `${state.seed}:${n}:${state.discoveries.length}`
}
