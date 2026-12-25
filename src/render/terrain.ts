import { fbm, hash2, valueNoise } from '../sim-core/rng.ts'
import type { SimState, Tile } from '../sim-core/index.ts'
import type { GroundTextures } from './assets.ts'
import { ELEV_STEP, isoToScreen, screenToIso, TILE_H, TILE_W } from './iso.ts'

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
  const minY = Math.min(...corners.map((c) => c.sy)) - TILE_H * 2 - 3 * ELEV_STEP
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

export function bakeTerrain(state: SimState, ground: GroundTextures | null = null): TerrainFrame {
  const scale = terrainScale(state.width)
  const bounds = terrainBounds(state.width, state.height, scale)
  const fields = buildFields(state)
  const canvas = rasterChunk(state, fields, bounds.originX, bounds.originY, bounds.canvasW, bounds.canvasH, scale, 0, 0, state.width, state.height, ground)
  return { canvas, originX: bounds.originX, originY: bounds.originY, coast: fields.coast }
}

export function bakeTerrainChunks(
  state: SimState,
  ground: GroundTextures | null = null,
): { chunks: TerrainChunk[]; coast: { x: number; y: number }[]; scale: number } {
  const full = bakeTerrain(state, ground)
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
  ground: GroundTextures | null,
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
      const iso = elevatedIso(state, sx + warp, sy + warp * 0.4)
      const sample = sampleIsland(state, iso.x, iso.y, fields.landMask, fields.landDist, fields.oceanDist, fields.riverDist, ground, sx, sy)
      const i = (py * canvasW + px) * 4
      data[i] = sample.r
      data[i + 1] = sample.g
      data[i + 2] = sample.b
      data[i + 3] = 255
    }
  }
  ctx.putImageData(image, 0, 0)
  if (!ground) paintCanopyMass(ctx, state, originX, originY, scale, x0, y0, x1, y1)
  paintCoastDetails(ctx, state, originX, originY, scale, x0, y0, x1, y1, Boolean(ground))
  paintVillageYards(ctx, state, originX, originY, scale)
  paintGroundDetails(ctx, state, originX, originY, scale, x0, y0, x1, y1)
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
  ground: GroundTextures | null,
  sx: number,
  sy: number,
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

  const mouthOpen = toRiver < 1.55 && toOcean < 2.4
  if (land < 0.46 || (mouthOpen && land < 0.64)) {
    const depth = clamp(toLand / 7, 0, 1)
    let r = lerp(58, 10, depth)
    let g = lerp(186, 68, depth)
    let b = lerp(178, 86, depth)
    if (land > 0.26) {
      const foam = (land - 0.26) / 0.2
      r = lerp(r, 244, foam * 0.9)
      g = lerp(g, 250, foam * 0.9)
      b = lerp(b, 242, foam * 0.84)
    }
    if (toRiver < 3.2) {
      const mouth = smoother(1 - toRiver / 3.2)
      r = lerp(r, 48, mouth * 0.58)
      g = lerp(g, 176, mouth * 0.56)
      b = lerp(b, 168, mouth * 0.52)
      if (land > 0.18 && land < 0.5) {
        const bank = mouth * clamp((land - 0.18) / 0.32, 0, 1)
        r = lerp(r, 198, bank * 0.22)
        g = lerp(g, 188, bank * 0.16)
        b = lerp(b, 148, bank * 0.12)
      }
    }
    const sparkle = n2 > 0.93 ? 10 : 0
    return { r: r + sparkle, g: g + sparkle, b: b + sparkle * 0.6 }
  }

  const color = ground ? blendTexturedTerrain(state, ground, x0, y0, tx, ty, sx, sy) : blendTerrain(state, x0, y0, tx, ty)
  let r = color.r
  let g = color.g
  let b = color.b

  const riverReach = toOcean < 2.8 ? 2.25 : 1.45
  if (toRiver < riverReach) {
    const riverMix = clamp((riverReach - 0.25) - toRiver, 0, 1)
    r = lerp(r, 36, riverMix)
    g = lerp(g, 168, riverMix)
    b = lerp(b, 166, riverMix)
    if (toRiver > 0.55 && toRiver < riverReach - 0.2) {
      const bank = toOcean < 2.4 ? 0.14 : 0.22
      r = lerp(r, 214, bank)
      g = lerp(g, 206, bank * 0.72)
      b = lerp(b, 164, bank * 0.55)
    }
  }

  if (toRiver < 2.5 && toOcean < 3.0) {
    const mouth = smoother(clamp((2.5 - toRiver) / 2.5, 0, 1)) * smoother(clamp((3.0 - toOcean) / 3.0, 0, 1))
    r = lerp(r, 54, mouth * 0.5)
    g = lerp(g, 174, mouth * 0.52)
    b = lerp(b, 166, mouth * 0.48)
    r = lerp(r, 206, mouth * 0.12)
    g = lerp(g, 192, mouth * 0.1)
    b = lerp(b, 148, mouth * 0.08)
  }

  if (toOcean < 2.15 && land > 0.38) {
    const beach = clamp(2.05 - toOcean, 0, 1)
    if (ground) {
      const sand = sampleGround(ground.sand, sx, sy, state.seed + 5)
      r = lerp(r, sand.r, beach * 0.84)
      g = lerp(g, sand.g, beach * 0.84)
      b = lerp(b, sand.b, beach * 0.74)
    } else {
      r = lerp(r, 226, beach * 0.72)
      g = lerp(g, 206, beach * 0.72)
      b = lerp(b, 154, beach * 0.55)
    }
    if (toOcean < 0.85) {
      const wet = clamp(0.85 - toOcean, 0, 1) * 0.28
      r = lerp(r, 168, wet)
      g = lerp(g, 154, wet)
      b = lerp(b, 112, wet)
    }
  }

  const mottle = (n - 0.5) * 9 + (n2 - 0.5) * 5
  r += mottle
  g += mottle * 0.82
  b += mottle * 0.45

  const yard = yardWeight(state, fx, fy)
  if (yard > 0.02) {
    if (ground) {
      const dirt = sampleGround(ground.dirt, sx + 11, sy + 53, state.seed + 8)
      r = lerp(r, dirt.r, yard * 0.62)
      g = lerp(g, dirt.g, yard * 0.62)
      b = lerp(b, dirt.b, yard * 0.55)
    } else {
      r = lerp(r, 168, yard * 0.5)
      g = lerp(g, 132, yard * 0.5)
      b = lerp(b, 78, yard * 0.42)
    }
  }

  const elev = sampleElevation(state, fx, fy)
  const slopeX = sampleElevation(state, fx + 0.8, fy) - sampleElevation(state, fx - 0.8, fy)
  const slopeY = sampleElevation(state, fx, fy + 0.8) - sampleElevation(state, fx, fy - 0.8)
  const slope = Math.hypot(slopeX, slopeY)
  const wet = sampleBiomeWeight(state, fx, fy, (tile) => tile.biome === 'mangrove' || tile.biome === 'swamp')
  const montane = sampleBiomeWeight(state, fx, fy, (tile) => tile.biome === 'montane')
  if (wet > 0.01) {
    r = lerp(r, 62, 0.22 * wet)
    g = lerp(g, 108, 0.18 * wet)
    b = lerp(b, 72, 0.14 * wet)
  }
  if (montane > 0.01) {
    r = lerp(r, 128, 0.16 * montane)
    g = lerp(g, 124, 0.12 * montane)
    b = lerp(b, 112, 0.1 * montane)
  }
  if (slope > 0.55 || elev >= 2.4) {
    const cliff = clamp((slope - 0.45) / 1.1, 0, 1) * 0.55 + clamp((elev - 2.2) / 1.6, 0, 1) * 0.28
    if (ground) {
      const rock = sampleGround(ground.rock, sx + 71, sy + 29, state.seed + 13)
      r = lerp(r, rock.r, cliff)
      g = lerp(g, rock.g, cliff)
      b = lerp(b, rock.b, cliff)
    } else {
      r = lerp(r, 138, cliff)
      g = lerp(g, 132, cliff)
      b = lerp(b, 118, cliff)
    }
    const shade = slopeY > 0.2 ? 0.86 : slopeX < -0.2 ? 1.08 : 1
    r *= shade
    g *= shade
    b *= shade * 0.98
  }
  const light = 1 + elev * 0.05 + slopeX * 0.06 - slopeY * 0.04 + (n - 0.5) * 0.03
  r = clamp(r * light + (n2 - 0.5) * 3, 0, 255)
  g = clamp(g * light + (n - 0.5) * 2.4, 0, 255)
  b = clamp(b * (light - 0.02), 0, 255)

  if (toOcean < 0.95 && land > 0.5 && land < 0.66) {
    const foam = 0.28 + n2 * 0.22
    r = lerp(r, 248, foam)
    g = lerp(g, 250, foam)
    b = lerp(b, 240, foam * 0.86)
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

function blendTexturedTerrain(
  state: SimState,
  ground: GroundTextures,
  x0: number,
  y0: number,
  tx: number,
  ty: number,
  sx: number,
  sy: number,
): { r: number; g: number; b: number } {
  const warpX = (fbm(sx * 0.012, sy * 0.014, state.seed + 21) - 0.5) * 1.55
  const warpY = (fbm(sx * 0.013, sy * 0.011, state.seed + 34) - 0.5) * 1.55
  const wx0 = Math.floor(x0 + tx + warpX)
  const wy0 = Math.floor(y0 + ty + warpY)
  const wtx = x0 + tx + warpX - wx0
  const wty = y0 + ty + warpY - wy0
  const w00 = terrainWeights(tileOrOcean(state, wx0, wy0))
  const w10 = terrainWeights(tileOrOcean(state, wx0 + 1, wy0))
  const w01 = terrainWeights(tileOrOcean(state, wx0, wy0 + 1))
  const w11 = terrainWeights(tileOrOcean(state, wx0 + 1, wy0 + 1))
  const sxBlend = smoother(wtx)
  const syBlend = smoother(wty)
  let grassW = lerp(lerp(w00.grass, w10.grass, sxBlend), lerp(w01.grass, w11.grass, sxBlend), syBlend)
  let sandW = lerp(lerp(w00.sand, w10.sand, sxBlend), lerp(w01.sand, w11.sand, sxBlend), syBlend)
  let dirtW = lerp(lerp(w00.dirt, w10.dirt, sxBlend), lerp(w01.dirt, w11.dirt, sxBlend), syBlend)
  let rockW = lerp(lerp(w00.rock, w10.rock, sxBlend), lerp(w01.rock, w11.rock, sxBlend), syBlend)
  const biomeNoise = fbm(sx * 0.018, sy * 0.02, state.seed + 41)
  grassW *= 0.82 + biomeNoise * 0.36
  dirtW *= 0.78 + (1 - biomeNoise) * 0.4
  sandW *= 0.86 + valueNoise(sx * 0.03, sy * 0.028, state.seed + 9) * 0.28
  const grass = sampleGround(ground.grass, sx, sy, state.seed)
  const sand = sampleGround(ground.sand, sx + 37, sy + 19, state.seed + 5)
  const dirt = sampleGround(ground.dirt, sx + 11, sy + 53, state.seed + 8)
  const rock = sampleGround(ground.rock, sx + 71, sy + 29, state.seed + 13)
  const total = Math.max(0.001, grassW + sandW + dirtW + rockW)
  let r = (grass.r * grassW + sand.r * sandW + dirt.r * dirtW + rock.r * rockW) / total
  let g = (grass.g * grassW + sand.g * sandW + dirt.g * dirtW + rock.g * rockW) / total
  let b = (grass.b * grassW + sand.b * sandW + dirt.b * dirtW + rock.b * rockW) / total
  const shade = lerp(
    lerp(canopyShade(tileOrOcean(state, x0, y0)), canopyShade(tileOrOcean(state, x0 + 1, y0)), smoother(tx)),
    lerp(canopyShade(tileOrOcean(state, x0, y0 + 1)), canopyShade(tileOrOcean(state, x0 + 1, y0 + 1)), smoother(tx)),
    smoother(ty),
  )
  const dapple = 0.94 + fbm(sx * 0.035, sy * 0.04, state.seed + 55) * 0.12
  return { r: r * shade * dapple, g: g * shade * dapple, b: b * shade * dapple }
}

function canopyShade(tile: Tile): number {
  if (tile.kind === 'jungle') return 0.8
  if (tile.kind === 'forest') return 0.88
  return 1
}

function terrainWeights(tile: Tile): { grass: number; sand: number; dirt: number; rock: number } {
  if (tile.kind === 'sand') return { grass: 0.06, sand: 0.94, dirt: 0, rock: 0 }
  if (tile.kind === 'clearing') return { grass: 0.08, sand: 0.1, dirt: 0.82, rock: 0 }
  if (tile.kind === 'grass') return { grass: 0.92, sand: 0.02, dirt: 0.06, rock: 0 }
  if (tile.kind === 'rock' || tile.biome === 'montane') return { grass: 0.18, sand: 0, dirt: 0.08, rock: 0.74 }
  if (tile.kind === 'river') return { grass: 0.2, sand: 0.35, dirt: 0.1, rock: 0.35 }
  if (tile.kind === 'ocean') return { grass: 0, sand: 1, dirt: 0, rock: 0 }
  return { grass: 1, sand: 0, dirt: 0, rock: 0 }
}

function sampleGround(image: ImageData, sx: number, sy: number, seed = 1): { r: number; g: number; b: number } {
  const warpX = (valueNoise(sx * 0.009, sy * 0.011, seed) - 0.5) * 48
  const warpY = (valueNoise(sx * 0.01, sy * 0.008, seed + 3) - 0.5) * 48
  const fine = sampleGroundAt(image, (sx + warpX) * 0.39, (sy + warpY) * 0.39)
  const coarse = sampleGroundAt(image, (sx - warpY * 0.4) * 0.17 + 80, (sy + warpX * 0.4) * 0.17 + 40)
  const mix = 0.62 + valueNoise(sx * 0.02, sy * 0.018, seed + 6) * 0.16
  return {
    r: lerp(fine.r, coarse.r, 1 - mix),
    g: lerp(fine.g, coarse.g, 1 - mix),
    b: lerp(fine.b, coarse.b, 1 - mix),
  }
}

function sampleGroundAt(image: ImageData, u: number, v: number): { r: number; g: number; b: number } {
  const x0 = Math.floor(u)
  const y0 = Math.floor(v)
  const tx = u - x0
  const ty = v - y0
  const c00 = groundPixel(image, x0, y0)
  const c10 = groundPixel(image, x0 + 1, y0)
  const c01 = groundPixel(image, x0, y0 + 1)
  const c11 = groundPixel(image, x0 + 1, y0 + 1)
  return {
    r: lerp(lerp(c00.r, c10.r, tx), lerp(c01.r, c11.r, tx), ty),
    g: lerp(lerp(c00.g, c10.g, tx), lerp(c01.g, c11.g, tx), ty),
    b: lerp(lerp(c00.b, c10.b, tx), lerp(c01.b, c11.b, tx), ty),
  }
}

function groundPixel(image: ImageData, x: number, y: number): { r: number; g: number; b: number } {
  const px = ((x % image.width) + image.width) % image.width
  const py = ((y % image.height) + image.height) % image.height
  const i = (py * image.width + px) * 4
  return { r: image.data[i], g: image.data[i + 1], b: image.data[i + 2] }
}

function terrainColor(tile: Tile): { r: number; g: number; b: number } {
  switch (tile.kind) {
    case 'sand':
      return { r: 226, g: 204, b: 150 }
    case 'grass':
      return { r: 132, g: 178, b: 78 }
    case 'forest':
      return { r: 62, g: 118, b: 58 }
    case 'jungle':
      return { r: 42, g: 92, b: 48 }
    case 'rock':
      return { r: 138, g: 132, b: 118 }
    case 'clearing':
      return { r: 186, g: 148, b: 86 }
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
  textured = false,
): void {
  for (const tile of state.tiles) {
    if (tile.x < x0 - 1 || tile.y < y0 - 1 || tile.x >= x1 + 1 || tile.y >= y1 + 1) continue
    if (tile.kind === 'ocean') continue
    const nearOcean = neighbors(state, tile).some((n) => n.kind === 'ocean')
    if (!nearOcean) continue
    if (hash2(tile.x, tile.y, state.seed + 21) < 0.62) continue
    const pos = isoToScreen(tile.x, tile.y, tile.elevation)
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

  if (textured) return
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
  if (!hq) return
  for (const building of state.buildings) {
    if (building.kind !== 'village') continue
    const villageTile = state.tiles[building.y * state.width + building.x]
    const hqTile = state.tiles[hq.y * state.width + hq.x]
    const pos = isoToScreen(building.x, building.y, villageTile?.elevation ?? 0)
    const from = isoToScreen(hq.x, hq.y, hqTile?.elevation ?? 0)
    ctx.strokeStyle = 'rgba(138, 108, 64, 0.28)'
    ctx.lineWidth = Math.max(1.4, 3.2 * scale)
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo((from.sx - originX) * scale, (from.sy - originY) * scale)
    ctx.quadraticCurveTo(
      ((from.sx + pos.sx) / 2 - originX + 12) * scale,
      ((from.sy + pos.sy) / 2 - originY - 8) * scale,
      (pos.sx - originX) * scale,
      (pos.sy - originY) * scale,
    )
    ctx.stroke()
  }
}

function paintGroundDetails(
  ctx: CanvasRenderingContext2D,
  state: SimState,
  originX: number,
  originY: number,
  scale: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): void {
  for (const tile of state.tiles) {
    if (tile.x < x0 - 1 || tile.y < y0 - 1 || tile.x >= x1 + 1 || tile.y >= y1 + 1) continue
    if (tile.kind === 'ocean' || tile.kind === 'river') continue
    const pos = isoToScreen(tile.x, tile.y, tile.elevation)
    const x = (pos.sx - originX) * scale
    const y = (pos.sy - originY) * scale
    const roll = hash2(tile.x, tile.y, state.seed + 70)
    if (tile.kind === 'clearing') {
      ctx.fillStyle = 'rgba(92, 64, 36, 0.42)'
      ctx.beginPath()
      ctx.ellipse(x, y + 1 * scale, 3.4 * scale, 1.5 * scale, 0.2, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = 'rgba(120, 86, 42, 0.5)'
      ctx.lineWidth = Math.max(0.8, 1.2 * scale)
      ctx.beginPath()
      ctx.moveTo(x - 2 * scale, y)
      ctx.lineTo(x + 1.4 * scale, y - 4.2 * scale)
      ctx.stroke()
    }
    if ((tile.kind === 'grass' || tile.kind === 'clearing' || tile.kind === 'forest') && roll > 0.38) {
      const tufts = 2 + Math.floor(hash2(tile.y, tile.x, state.seed + 71) * 3)
      ctx.strokeStyle = tile.kind === 'clearing' ? 'rgba(120, 96, 48, 0.32)' : tile.kind === 'grass' ? 'rgba(72, 128, 48, 0.42)' : 'rgba(58, 96, 42, 0.34)'
      ctx.lineWidth = Math.max(0.7, 1.15 * scale)
      ctx.lineCap = 'round'
      for (let i = 0; i < tufts; i++) {
        const ox = (hash2(tile.x, i, state.seed + 72) - 0.5) * 18 * scale
        const oy = (hash2(tile.y, i, state.seed + 73) - 0.5) * 8 * scale
        const h = (3.2 + hash2(i, tile.x, state.seed + 74) * 3.4) * scale
        ctx.beginPath()
        ctx.moveTo(x + ox, y + oy)
        ctx.quadraticCurveTo(x + ox + 1.2 * scale, y + oy - h * 0.6, x + ox + (hash2(i, tile.y, state.seed) - 0.5) * 3 * scale, y + oy - h)
        ctx.stroke()
      }
    }
    const nearForest = neighbors(state, tile).some((n) => n.kind === 'forest' || n.kind === 'jungle')
    if (nearForest && hash2(tile.x, tile.y, state.seed + 80) > 0.55) {
      ctx.fillStyle = hash2(tile.y, tile.x, state.seed + 81) > 0.5 ? 'rgba(168, 122, 48, 0.34)' : 'rgba(92, 118, 46, 0.3)'
      for (let i = 0; i < 3; i++) {
        const ox = (hash2(tile.x, i, state.seed + 82) - 0.5) * 16 * scale
        const oy = (hash2(tile.y, i, state.seed + 83) - 0.5) * 7 * scale
        ctx.beginPath()
        ctx.ellipse(x + ox, y + oy, 1.6 * scale, 0.7 * scale, hash2(i, tile.x, state.seed) * 1.4, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    if ((tile.kind === 'forest' || tile.kind === 'jungle') && hash2(tile.x, tile.y, state.seed + 90) > 0.42) {
      ctx.fillStyle = 'rgba(18, 32, 16, 0.1)'
      ctx.beginPath()
      ctx.moveTo(x - 7 * scale, y)
      ctx.lineTo(x - 1 * scale, y - 3.4 * scale)
      ctx.lineTo(x + 8 * scale, y - 0.6 * scale)
      ctx.lineTo(x + 2 * scale, y + 2.8 * scale)
      ctx.closePath()
      ctx.fill()
    }
  }
}

function yardWeight(state: SimState, fx: number, fy: number): number {
  let best = 0
  for (const building of state.buildings) {
    if (building.kind !== 'hq' && building.kind !== 'village') continue
    const dist = Math.hypot(fx - building.x, fy - building.y)
    const reach = building.kind === 'hq' ? 2.35 : 2.05
    if (dist >= reach) continue
    const edge = 1 - dist / reach
    const wobble = 0.82 + valueNoise(fx * 1.8, fy * 1.8, state.seed + building.x) * 0.28
    best = Math.max(best, smoother(edge) * wobble)
  }
  return best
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

function elevatedIso(state: SimState, sx: number, sy: number): { x: number; y: number } {
  let iso = screenToIso(sx, sy)
  for (let i = 0; i < 3; i++) {
    const elevation = sampleElevation(state, iso.x, iso.y)
    iso = screenToIso(sx, sy + elevation * ELEV_STEP)
  }
  return iso
}

function sampleElevation(state: SimState, fx: number, fy: number): number {
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  const tx = smoother(fx - x0)
  const ty = smoother(fy - y0)
  const e00 = elevationAt(state, x0, y0)
  const e10 = elevationAt(state, x0 + 1, y0)
  const e01 = elevationAt(state, x0, y0 + 1)
  const e11 = elevationAt(state, x0 + 1, y0 + 1)
  return lerp(lerp(e00, e10, tx), lerp(e01, e11, tx), ty)
}

function elevationAt(state: SimState, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return 0
  return state.tiles[y * state.width + x]?.elevation ?? 0
}

function sampleBiomeWeight(state: SimState, fx: number, fy: number, match: (tile: Tile) => boolean): number {
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  const tx = smoother(fx - x0)
  const ty = smoother(fy - y0)
  const w00 = biomeWeightAt(state, x0, y0, match)
  const w10 = biomeWeightAt(state, x0 + 1, y0, match)
  const w01 = biomeWeightAt(state, x0, y0 + 1, match)
  const w11 = biomeWeightAt(state, x0 + 1, y0 + 1, match)
  return lerp(lerp(w00, w10, tx), lerp(w01, w11, tx), ty)
}

function biomeWeightAt(state: SimState, x: number, y: number, match: (tile: Tile) => boolean): number {
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return 0
  const tile = state.tiles[y * state.width + x]
  return tile && match(tile) ? 1 : 0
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
  feature: null,
  featureHealth: 0,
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

function smoother(t: number): number {
  const x = clamp(t, 0, 1)
  return x * x * x * (x * (x * 6 - 15) + 10)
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
