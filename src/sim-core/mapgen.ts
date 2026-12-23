import { MAP_H, MAP_W } from './constants.ts'
import { fbm, hash2, mulberry32 } from './rng.ts'
import { idx, inBounds, isLand, tileAt } from './pathfinding.ts'
import type { Building, HiddenSiteId, Tile, TileKind } from './types.ts'

export interface GeneratedIsland {
  tiles: Tile[]
  buildings: Building[]
  hq: { x: number; y: number }
  village: { x: number; y: number }
}

export function generateIsland(seed: number): GeneratedIsland {
  const tiles: Tile[] = []
  const cx = (MAP_W - 1) / 2
  const cy = (MAP_H - 1) / 2 + 0.4

  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      const nx = (x - cx) / (MAP_W * 0.42)
      const ny = (y - cy) / (MAP_H * 0.4)
      const warp = fbm(x * 0.12, y * 0.12, seed) * 0.28
      const dist = Math.sqrt(nx * nx + ny * ny) + warp - 0.08
      const cove = Math.hypot((x - MAP_W * 0.72) / 5.2, (y - MAP_H * 0.7) / 4.4)
      const land = dist < 1 && cove > 0.72
      const elevNoise = fbm(x * 0.16, y * 0.16, seed + 9)
      let elevation = 0
      let kind: TileKind = 'ocean'
      if (land) {
        elevation = elevNoise > 0.72 ? 3 : elevNoise > 0.55 ? 2 : elevNoise > 0.38 ? 1 : 0
        if (dist > 0.86) {
          kind = 'sand'
          elevation = 0
        } else if (elevation >= 3 && elevNoise > 0.78) {
          kind = 'rock'
        } else if (elevation >= 2) {
          kind = 'jungle'
        } else if (elevNoise > 0.42) {
          kind = 'forest'
        } else {
          kind = 'grass'
        }
      }
      const variant = Math.floor(hash2(x, y, seed) * 4)
      tiles.push({
        x,
        y,
        kind,
        elevation,
        forestHealth: land ? 62 + Math.floor(elevNoise * 30) : 0,
        biodiversity: land ? 58 + Math.floor(hash2(x, y, seed + 3) * 32) : 0,
        pollution: 0,
        timber: 0,
        timberMax: 0,
        explored: kind !== 'jungle',
        hiddenSite: null,
        discovered: false,
        variant,
      })
    }
  }

  carveRiver(tiles, seed)
  paintShores(tiles)
  paintClearings(tiles, seed)
  placeGroves(tiles, seed)
  const village = placeCoastal(tiles, MAP_W * 0.62, MAP_H * 0.68)
  const hq = placeNear(tiles, village.x - 2, village.y - 2, ['grass', 'clearing', 'forest', 'sand'])
  flattenSite(tiles, village.x, village.y, 'sand')
  flattenSite(tiles, hq.x, hq.y, 'clearing')
  placeHidden(tiles, seed)
  scarLogging(tiles, seed)

  for (const tile of tiles) {
    if (tile.kind === 'jungle') tile.explored = false
    if (isLand(tile.kind) && tile.kind !== 'jungle') tile.explored = true
    if (tile.kind === 'ocean' || tile.kind === 'river' || tile.kind === 'sand') tile.explored = true
  }

  revealAround(tiles, hq.x, hq.y, 4)
  revealAround(tiles, village.x, village.y, 3)

  const buildings: Building[] = [
    makeBuilding('hq-1', 'hq', hq.x, hq.y),
    makeBuilding('village-1', 'village', village.x, village.y),
  ]

  return { tiles, buildings, hq, village }
}

function makeBuilding(id: string, kind: Building['kind'], x: number, y: number): Building {
  return {
    id,
    kind,
    x,
    y,
    level: 1,
    priority: 'normal',
    active: true,
    stalled: false,
    stallReason: null,
  }
}

function carveRiver(tiles: Tile[], seed: number): void {
  let x = Math.floor(MAP_W * 0.38)
  let y = 3
  const rng = mulberry32(seed + 101)
  while (y < MAP_H - 2) {
    const tile = tileAt(tiles, x, y)
    if (tile && tile.kind !== 'ocean') {
      tile.kind = 'river'
      tile.elevation = 0
      tile.forestHealth = 40
      tile.biodiversity = 50
      tile.explored = true
      const bankL = tileAt(tiles, x - 1, y)
      const bankR = tileAt(tiles, x + 1, y)
      if (bankL && bankL.kind !== 'ocean' && bankL.kind !== 'river') {
        bankL.kind = bankL.kind === 'jungle' ? 'forest' : bankL.kind
      }
      if (bankR && bankR.kind !== 'ocean' && bankR.kind !== 'river') {
        bankR.kind = bankR.kind === 'jungle' ? 'forest' : bankR.kind
      }
    }
    y += 1
    const drift = rng()
    if (drift < 0.33) x -= 1
    else if (drift > 0.7) x += 1
    x = Math.max(3, Math.min(MAP_W - 4, x))
    const ahead = tileAt(tiles, x, y)
    if (ahead && ahead.kind === 'ocean' && y > MAP_H * 0.45) break
  }
}

function paintShores(tiles: Tile[]): void {
  for (const tile of tiles) {
    if (!isLand(tile.kind) || tile.kind === 'river') continue
    const nearOcean = neighbors(tile.x, tile.y).some((n) => tileAt(tiles, n.x, n.y)?.kind === 'ocean')
    if (nearOcean && tile.kind !== 'rock') {
      tile.kind = 'sand'
      tile.elevation = 0
      tile.forestHealth = Math.min(tile.forestHealth, 48)
    }
  }
}

function paintClearings(tiles: Tile[], seed: number): void {
  for (const tile of tiles) {
    if (tile.kind !== 'grass' && tile.kind !== 'forest') continue
    if (hash2(tile.x, tile.y, seed + 77) > 0.93) {
      tile.kind = 'clearing'
      tile.forestHealth = 44
    }
  }
}

function placeGroves(tiles: Tile[], seed: number): void {
  let placed = 0
  for (const tile of tiles) {
    if (tile.kind !== 'forest' && tile.kind !== 'jungle') continue
    if (hash2(tile.x, tile.y, seed + 55) < 0.78) continue
    const amount = 22 + Math.floor(hash2(tile.x, tile.y, seed + 56) * 18)
    tile.timber = amount
    tile.timberMax = amount
    placed++
  }
  if (placed < 8) {
    for (const tile of tiles) {
      if (placed >= 10) break
      if ((tile.kind === 'forest' || tile.kind === 'jungle') && tile.timber === 0) {
        tile.timber = 28
        tile.timberMax = 28
        placed++
      }
    }
  }
}

function placeHidden(tiles: Tile[], seed: number): void {
  const jungle = tiles.filter((t) => t.kind === 'jungle')
  jungle.sort((a, b) => hash2(a.x, a.y, seed + 8) - hash2(b.x, b.y, seed + 8))
  const sites: HiddenSiteId[] = ['sanctuary', 'orchids']
  for (let i = 0; i < sites.length; i++) {
    const tile = jungle[i + 2] ?? jungle[i]
    if (!tile) continue
    tile.hiddenSite = sites[i]
    tile.biodiversity = 96
    tile.forestHealth = 94
  }
}

function scarLogging(tiles: Tile[], seed: number): void {
  const origin = tiles.find((t) => t.kind === 'forest' && t.x > MAP_W * 0.62 && t.y < MAP_H * 0.38)
  if (!origin) return
  for (const tile of tiles) {
    if (Math.abs(tile.x - origin.x) + Math.abs(tile.y - origin.y) > 2) continue
    if (tile.kind === 'forest' || tile.kind === 'jungle') {
      tile.kind = 'clearing'
      tile.explored = true
      tile.forestHealth = 28
      tile.biodiversity = 30
      tile.pollution = 22
      tile.timber = Math.max(0, tile.timber - 10)
      tile.variant = Math.floor(hash2(tile.x, tile.y, seed + 1) * 4)
    }
  }
}

function placeCoastal(tiles: Tile[], tx: number, ty: number): { x: number; y: number } {
  let best = { x: Math.floor(tx), y: Math.floor(ty) }
  let bestScore = Infinity
  for (const tile of tiles) {
    if (tile.kind !== 'sand' && tile.kind !== 'grass') continue
    const nearOcean = neighbors(tile.x, tile.y).some((n) => tileAt(tiles, n.x, n.y)?.kind === 'ocean')
    if (!nearOcean) continue
    const score = Math.hypot(tile.x - tx, tile.y - ty)
    if (score < bestScore) {
      bestScore = score
      best = { x: tile.x, y: tile.y }
    }
  }
  return best
}

function placeNear(
  tiles: Tile[],
  tx: number,
  ty: number,
  kinds: TileKind[],
): { x: number; y: number } {
  let best = { x: Math.max(1, Math.floor(tx)), y: Math.max(1, Math.floor(ty)) }
  let bestScore = Infinity
  for (const tile of tiles) {
    if (!kinds.includes(tile.kind)) continue
    const score = Math.hypot(tile.x - tx, tile.y - ty)
    if (score < bestScore) {
      bestScore = score
      best = { x: tile.x, y: tile.y }
    }
  }
  return best
}

function flattenSite(tiles: Tile[], x: number, y: number, kind: TileKind): void {
  const tile = tileAt(tiles, x, y)
  if (!tile) return
  tile.kind = kind
  tile.elevation = 0
  tile.explored = true
  for (const n of neighbors(x, y)) {
    const other = tileAt(tiles, n.x, n.y)
    if (!other || other.kind === 'ocean' || other.kind === 'river') continue
    if (other.kind === 'jungle') other.kind = 'forest'
    other.explored = true
  }
}

export function revealAround(tiles: Tile[], x: number, y: number, radius: number): void {
  for (const tile of tiles) {
    if (Math.max(Math.abs(tile.x - x), Math.abs(tile.y - y)) <= radius) {
      tile.explored = true
    }
  }
}

function neighbors(x: number, y: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = []
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue
      if (inBounds(x + dx, y + dy)) out.push({ x: x + dx, y: y + dy })
    }
  }
  return out
}

export function tileIndex(x: number, y: number): number {
  return idx(x, y)
}
