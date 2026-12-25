import { fbm, hash2, mulberry32 } from './rng.ts'
import { gridHeight, gridWidth, idx, isLand, tileAt } from './pathfinding.ts'
import { applyStartingFog } from './fog.ts'
import type { Biome, Building, DepositKind, HiddenSiteId, LandmarkId, Tile, TileKind, VillageStyle } from './types.ts'

export interface GeneratedIsland {
  tiles: Tile[]
  buildings: Building[]
  hq: { x: number; y: number }
  village: { x: number; y: number }
  villages: { x: number; y: number }[]
  width: number
  height: number
}

export function generateIsland(seed: number, size = 96): GeneratedIsland {
  const width = size
  const height = size
  const tiles: Tile[] = []

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const land = isIslandLand(x, y, width, height, seed)
      const elevNoise = fbm(x * 0.11, y * 0.11, seed + 9)
      const ridge = fbm(x * 0.07 + 8, y * 0.07, seed + 21)
      let elevation = 0
      let kind: TileKind = 'ocean'
      if (land) {
        elevation = ridge > 0.7 ? 3 : elevNoise > 0.58 ? 2 : elevNoise > 0.4 ? 1 : 0
        const edge = edgeFactor(x, y, width, height, seed)
        if (edge > 0.9) {
          kind = 'sand'
          elevation = 0
        } else if (elevation >= 3 && ridge > 0.76) {
          kind = 'rock'
        } else if (elevation >= 2 || elevNoise > 0.62) {
          kind = 'jungle'
        } else if (elevNoise > 0.4) {
          kind = 'forest'
        } else {
          kind = 'grass'
        }
      }
      tiles.push({
        x,
        y,
        kind,
        biome: land ? biomeFor(kind, elevation) : 'beach',
        elevation,
        forestHealth: land ? 60 + Math.floor(elevNoise * 32) : 0,
        biodiversity: land ? 56 + Math.floor(hash2(x, y, seed + 3) * 34) : 0,
        pollution: 0,
        timber: 0,
        timberMax: 0,
        explored: false,
        hiddenSite: null,
        discovered: false,
        deposit: null,
        depositAmount: 0,
        surveyed: false,
        variant: Math.floor(hash2(x, y, seed) * 6),
        feature: null,
        featureHealth: 0,
      })
    }
  }

  carveRiver(tiles, seed, 0.34, 2)
  if (size >= 48) carveRiver(tiles, seed + 17, 0.62, Math.floor(height * 0.28))
  paintShores(tiles)
  paintClearings(tiles, seed)
  paintValleys(tiles, seed)
  placeGroves(tiles, seed)

  const villageCount = size >= 48 ? 3 : 2
  const villages = placeVillages(tiles, villageCount)
  const home = villages[0]
  const hq = placeNear(tiles, home.x - 2, home.y - 2, ['grass', 'clearing', 'forest', 'sand'])
  for (const village of villages) flattenSite(tiles, village.x, village.y, village === home ? 'sand' : 'grass')
  flattenSite(tiles, hq.x, hq.y, 'clearing')
  connectSites(tiles, [hq, ...villages])
  for (const village of villages) carveTrail(tiles, hq, village)
  openHqYard(tiles, hq)
  placeHidden(tiles, seed, hq)
  scarLogging(tiles, seed, width, height)
  paintBiomes(tiles)
  placeDeposits(tiles, seed)
  placeLandmarks(tiles, seed, villages)
  applyStartingFog(tiles, hq, home)

  const buildings: Building[] = [
    makeBuilding('hq-1', 'hq', hq.x, hq.y),
    ...villages.map((village, i) =>
      makeBuilding(`village-${i + 1}`, 'village', village.x, village.y, villageStyle(i)),
    ),
  ]

  return { tiles, buildings, hq, village: home, villages, width, height }
}

function isIslandLand(x: number, y: number, width: number, height: number, seed: number): boolean {
  const cx = (width - 1) / 2
  const cy = (height - 1) / 2
  const nx = (x - cx) / (width * 0.4)
  const ny = (y - cy) / (height * 0.38)
  const warpX = (fbm(x * 0.08, y * 0.08, seed) - 0.5) * 0.34
  const warpY = (fbm(x * 0.08 + 12, y * 0.08, seed + 5) - 0.5) * 0.34
  const body = Math.hypot(nx + warpX, ny + warpY)
  const peninsula = Math.hypot((x - width * 0.28) / (width * 0.16), (y - height * 0.62) / (height * 0.12))
  const lobe = Math.hypot((x - width * 0.7) / (width * 0.14), (y - height * 0.34) / (height * 0.13))
  let land = body < 1 || peninsula < 1 || lobe < 0.92
  const coves = [
    [0.74, 0.7, 0.11, 0.1],
    [0.22, 0.3, 0.09, 0.08],
    [0.58, 0.18, 0.08, 0.07],
  ]
  for (const [ux, uy, rx, ry] of coves) {
    if (Math.hypot((x - width * ux) / (width * rx), (y - height * uy) / (height * ry)) < 1) land = false
  }
  if (x < 2 || y < 2 || x > width - 3 || y > height - 3) return false
  return land
}

function edgeFactor(x: number, y: number, width: number, height: number, seed: number): number {
  const cx = (width - 1) / 2
  const cy = (height - 1) / 2
  const nx = (x - cx) / (width * 0.4)
  const ny = (y - cy) / (height * 0.38)
  return Math.hypot(nx, ny) + (fbm(x * 0.1, y * 0.1, seed + 2) - 0.5) * 0.15
}

function makeBuilding(
  id: string,
  kind: Building['kind'],
  x: number,
  y: number,
  villageStyle: VillageStyle | null = null,
): Building {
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
    mode: 'internal',
    villageStyle,
  }
}

function villageStyle(index: number): VillageStyle {
  if (index === 0) return 'coastal'
  if (index === 1) return 'fish'
  return 'farm'
}

function biomeFor(kind: TileKind, elevation: number): Biome {
  if (kind === 'sand') return 'beach'
  if (kind === 'rock' || elevation >= 3) return 'montane'
  if (kind === 'jungle' || kind === 'forest') return 'dipterocarp'
  if (kind === 'river') return 'mangrove'
  if (kind === 'grass' || kind === 'clearing') return 'grass'
  return 'beach'
}

function carveRiver(tiles: Tile[], seed: number, startFrac: number, startY: number): void {
  const width = gridWidth(tiles)
  const height = gridHeight(tiles)
  let x = Math.floor(width * startFrac)
  let y = Math.max(2, startY)
  const rng = mulberry32(seed + 101)
  while (y < height - 2) {
    const tile = tileAt(tiles, x, y)
    if (tile && tile.kind !== 'ocean') {
      tile.kind = 'river'
      tile.elevation = 0
      tile.forestHealth = 42
      tile.biodiversity = 52
      for (const dx of [-1, 1]) {
        const bank = tileAt(tiles, x + dx, y)
        if (bank && bank.kind === 'jungle') bank.kind = 'forest'
      }
    }
    y += 1
    const drift = rng()
    if (drift < 0.34) x -= 1
    else if (drift > 0.68) x += 1
    x = Math.max(3, Math.min(width - 4, x))
    const ahead = tileAt(tiles, x, y)
    if (ahead && ahead.kind === 'ocean' && y > height * 0.42) break
  }
}

function paintShores(tiles: Tile[]): void {
  for (const tile of tiles) {
    if (!isLand(tile.kind) || tile.kind === 'river') continue
    const nearOcean = neighbors(tiles, tile.x, tile.y).some((n) => tileAt(tiles, n.x, n.y)?.kind === 'ocean')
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
    if (hash2(tile.x, tile.y, seed + 77) > 0.94) {
      tile.kind = 'clearing'
      tile.forestHealth = 44
    }
  }
}

function paintValleys(tiles: Tile[], seed: number): void {
  for (const tile of tiles) {
    if (tile.kind !== 'forest' && tile.kind !== 'jungle') continue
    if (tile.elevation > 1) continue
    if (hash2(tile.x, tile.y, seed + 91) > 0.965) {
      tile.kind = 'grass'
      tile.forestHealth = 58
    }
  }
}

function placeGroves(tiles: Tile[], seed: number): void {
  let placed = 0
  for (const tile of tiles) {
    if (tile.kind !== 'forest' && tile.kind !== 'jungle') continue
    if (hash2(tile.x, tile.y, seed + 55) < 0.8) continue
    const amount = 20 + Math.floor(hash2(tile.x, tile.y, seed + 56) * 22)
    tile.timber = amount
    tile.timberMax = amount
    placed++
  }
  const minGroves = Math.max(12, Math.floor(tiles.length / 90))
  if (placed < minGroves) {
    for (const tile of tiles) {
      if (placed >= minGroves) break
      if ((tile.kind === 'forest' || tile.kind === 'jungle') && tile.timber === 0) {
        tile.timber = 26
        tile.timberMax = 26
        placed++
      }
    }
  }
}

function placeVillages(tiles: Tile[], count: number): { x: number; y: number }[] {
  const width = gridWidth(tiles)
  const height = gridHeight(tiles)
  const targets = [
    { x: width * 0.62, y: height * 0.7 },
    { x: width * 0.28, y: height * 0.58 },
    { x: width * 0.5, y: height * 0.42 },
  ]
  const placed: { x: number; y: number }[] = []
  for (let i = 0; i < count; i++) {
    const target = targets[i]
    const spot = i < 2 ? placeCoastal(tiles, target.x, target.y, placed) : placeInland(tiles, target.x, target.y, placed)
    placed.push(spot)
  }
  return placed
}

function placeHidden(tiles: Tile[], seed: number, hq: { x: number; y: number }): void {
  const jungle = tiles.filter((t) => t.kind === 'jungle')
  jungle.sort((a, b) => {
    const da = Math.hypot(a.x - hq.x, a.y - hq.y)
    const db = Math.hypot(b.x - hq.x, b.y - hq.y)
    return db - da || hash2(a.x, a.y, seed + 8) - hash2(b.x, b.y, seed + 8)
  })
  const sites: HiddenSiteId[] = ['sanctuary', 'orchids', 'ruins', 'rich_deposit']
  for (let i = 0; i < sites.length; i++) {
    const tile = jungle[i * 3] ?? jungle[i]
    if (!tile) continue
    tile.hiddenSite = sites[i]
    tile.biodiversity = 96
    tile.forestHealth = 94
    tile.discovered = false
  }
}

function paintBiomes(tiles: Tile[]): void {
  for (const tile of tiles) {
    if (tile.kind === 'ocean') {
      tile.biome = 'beach'
      continue
    }
    const nearRiver = neighbors(tiles, tile.x, tile.y).some((n) => tileAt(tiles, n.x, n.y)?.kind === 'river')
    const nearOcean = neighbors(tiles, tile.x, tile.y).some((n) => tileAt(tiles, n.x, n.y)?.kind === 'ocean')
    if (tile.kind === 'sand' || nearOcean) tile.biome = 'beach'
    else if (nearRiver && tile.elevation <= 1) tile.biome = tile.kind === 'grass' ? 'swamp' : 'mangrove'
    else if (tile.kind === 'rock' || tile.elevation >= 3) tile.biome = 'montane'
    else if (tile.kind === 'jungle' || tile.kind === 'forest') tile.biome = 'dipterocarp'
    else tile.biome = 'grass'
  }
}

function placeDeposits(tiles: Tile[], seed: number): void {
  const land = tiles.filter((tile) => tile.kind !== 'ocean' && tile.kind !== 'river')
  const place = (kind: DepositKind, pred: (tile: Tile) => boolean, count: number, amount: number) => {
    const spots = land
      .filter((tile) => pred(tile) && !tile.deposit && tile.kind !== 'clearing')
      .sort((a, b) => hash2(a.x, a.y, seed + kind.length * 17) - hash2(b.x, b.y, seed + kind.length * 17))
    for (const tile of spots.slice(0, count)) {
      tile.deposit = kind
      tile.depositAmount = amount + Math.floor(hash2(tile.x, tile.y, seed + 44) * amount)
      if (kind === 'timber') {
        tile.timber = Math.max(tile.timber, tile.depositAmount)
        tile.timberMax = Math.max(tile.timberMax, tile.timber)
      }
    }
  }
  const scale = Math.max(1, Math.round(tiles.length / (48 * 48)))
  place('timber', (tile) => tile.kind === 'forest' || tile.kind === 'jungle', 8 * scale, 28)
  place('coal', (tile) => tile.kind === 'rock' || tile.biome === 'montane', 4 * scale, 40)
  place('iron', (tile) => tile.kind === 'rock' || tile.elevation >= 2, 3 * scale, 32)
  place('gold', (tile) => tile.kind === 'jungle' || tile.kind === 'rock', 2 * scale, 18)
  place('oil', (tile) => tile.biome === 'swamp' || tile.biome === 'mangrove' || tile.kind === 'sand', 2 * scale, 24)
}

function scarLogging(tiles: Tile[], seed: number, width: number, height: number): void {
  const origin = tiles.find((t) => t.kind === 'forest' && t.x > width * 0.62 && t.y < height * 0.38)
  if (!origin) return
  for (const tile of tiles) {
    if (Math.abs(tile.x - origin.x) + Math.abs(tile.y - origin.y) > 2) continue
    if (tile.kind === 'forest' || tile.kind === 'jungle') {
      tile.kind = 'clearing'
      tile.forestHealth = 28
      tile.biodiversity = 30
      tile.pollution = 22
      tile.timber = Math.max(0, tile.timber - 10)
      tile.variant = Math.floor(hash2(tile.x, tile.y, seed + 1) * 4)
    }
  }
}

function placeCoastal(
  tiles: Tile[],
  tx: number,
  ty: number,
  avoid: { x: number; y: number }[],
): { x: number; y: number } {
  let best = { x: Math.floor(tx), y: Math.floor(ty) }
  let bestScore = Infinity
  for (const tile of tiles) {
    if (tile.kind !== 'sand' && tile.kind !== 'grass') continue
    const nearOcean = neighbors(tiles, tile.x, tile.y).some((n) => tileAt(tiles, n.x, n.y)?.kind === 'ocean')
    if (!nearOcean) continue
    if (avoid.some((p) => Math.hypot(p.x - tile.x, p.y - tile.y) < 8)) continue
    const score = Math.hypot(tile.x - tx, tile.y - ty)
    if (score < bestScore) {
      bestScore = score
      best = { x: tile.x, y: tile.y }
    }
  }
  return best
}

function placeInland(
  tiles: Tile[],
  tx: number,
  ty: number,
  avoid: { x: number; y: number }[],
): { x: number; y: number } {
  let best = placeNear(tiles, tx, ty, ['grass', 'clearing', 'forest'])
  let bestScore = Infinity
  for (const tile of tiles) {
    if (tile.kind !== 'grass' && tile.kind !== 'clearing' && tile.kind !== 'forest') continue
    if (avoid.some((p) => Math.hypot(p.x - tile.x, p.y - tile.y) < 8)) continue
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
  tile.biome = kind === 'sand' ? 'beach' : 'grass'
  for (const n of neighbors(tiles, x, y)) {
    const other = tileAt(tiles, n.x, n.y)
    if (!other || other.kind === 'ocean' || other.kind === 'river') continue
    if (other.kind === 'jungle') other.kind = 'forest'
  }
}

function connectSites(tiles: Tile[], sites: { x: number; y: number }[]): void {
  const start = sites[0]
  for (let i = 1; i < sites.length; i++) {
    if (landReachable(tiles, start, sites[i])) continue
    carveLandBridge(tiles, start, sites[i])
  }
}

function landReachable(tiles: Tile[], start: { x: number; y: number }, goal: { x: number; y: number }): boolean {
  const width = gridWidth(tiles)
  const seen = new Set<number>()
  const queue = [start]
  seen.add(idx(start.x, start.y, width))
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]
  while (queue.length > 0) {
    const cur = queue.shift()
    if (!cur) break
    if (cur.x === goal.x && cur.y === goal.y) return true
    for (const [dx, dy] of dirs) {
      const tile = tileAt(tiles, cur.x + dx, cur.y + dy)
      if (!tile || tile.kind === 'ocean' || tile.kind === 'river') continue
      const key = idx(tile.x, tile.y, width)
      if (seen.has(key)) continue
      seen.add(key)
      queue.push({ x: tile.x, y: tile.y })
    }
  }
  return false
}

function carveTrail(tiles: Tile[], start: { x: number; y: number }, goal: { x: number; y: number }): void {
  const width = gridWidth(tiles)
  const came = new Map<number, number>()
  const queue = [start]
  const startI = idx(start.x, start.y, width)
  came.set(startI, startI)
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]
  let found = false
  while (queue.length > 0) {
    const cur = queue.shift()
    if (!cur) break
    if (cur.x === goal.x && cur.y === goal.y) {
      found = true
      break
    }
    for (const [dx, dy] of dirs) {
      const tile = tileAt(tiles, cur.x + dx, cur.y + dy)
      if (!tile) continue
      const key = idx(tile.x, tile.y, width)
      if (came.has(key)) continue
      came.set(key, idx(cur.x, cur.y, width))
      queue.push({ x: tile.x, y: tile.y })
    }
  }
  if (!found) return
  let cursor = idx(goal.x, goal.y, width)
  while (cursor !== startI) {
    const x = cursor % width
    const y = Math.floor(cursor / width)
    openTrailTile(tiles, x, y)
    const prev = came.get(cursor)
    if (prev === undefined) break
    cursor = prev
  }
  openTrailTile(tiles, start.x, start.y)
}

function openTrailTile(tiles: Tile[], x: number, y: number): void {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (Math.abs(dx) + Math.abs(dy) > 1) continue
      const tile = tileAt(tiles, x + dx, y + dy)
      if (!tile) continue
      if (tile.kind === 'ocean') {
        tile.kind = 'sand'
        tile.elevation = 0
      } else if (tile.kind === 'river') {
        tile.kind = 'grass'
        tile.elevation = 0
        tile.forestHealth = 48
        tile.biodiversity = 50
      } else if (tile.kind === 'jungle') {
        tile.kind = 'forest'
      }
    }
  }
}

function openHqYard(tiles: Tile[], hq: { x: number; y: number }): void {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const tile = tileAt(tiles, hq.x + dx, hq.y + dy)
      if (!tile || tile.kind === 'ocean') continue
      if (tile.kind === 'river') {
        tile.kind = 'grass'
        tile.elevation = 0
      } else if (tile.kind === 'jungle' || tile.kind === 'rock') {
        tile.kind = Math.abs(dx) + Math.abs(dy) <= 1 ? 'clearing' : 'forest'
      }
      tile.explored = true
    }
  }
}

function carveLandBridge(tiles: Tile[], start: { x: number; y: number }, goal: { x: number; y: number }): void {
  let x = start.x
  let y = start.y
  while (x !== goal.x || y !== goal.y) {
    if (x !== goal.x) x += Math.sign(goal.x - x)
    else if (y !== goal.y) y += Math.sign(goal.y - y)
    const tile = tileAt(tiles, x, y)
    if (!tile) break
    if (tile.kind === 'ocean' || tile.kind === 'river') {
      tile.kind = tile.kind === 'river' ? 'grass' : 'sand'
      tile.elevation = 0
      tile.forestHealth = 40
      tile.biodiversity = 40
    }
  }
}

export function placeLandmarks(tiles: Tile[], seed: number, villages: { x: number; y: number }[] = []): void {
  if (tiles.some((tile) => tile.feature)) return
  const placed: { x: number; y: number }[] = []
  const farEnough = (tile: Tile, gap: number) =>
    placed.every((spot) => Math.max(Math.abs(spot.x - tile.x), Math.abs(spot.y - tile.y)) >= gap)

  const mark = (tile: Tile, feature: LandmarkId, discovered: boolean, health: number) => {
    if (tile.feature) return false
    tile.feature = feature
    tile.featureHealth = health
    if (discovered) tile.discovered = true
    if (feature === 'waterfall' || feature === 'bat_cave' || feature === 'coral_reef' || feature === 'turtle_beach') {
      tile.biodiversity = Math.max(tile.biodiversity, feature === 'coral_reef' ? 78 : 86)
    }
    placed.push({ x: tile.x, y: tile.y })
    return true
  }

  const fallSpots = tiles
    .filter((tile) => {
      if (tile.kind !== 'river') return false
      return neighbors(tiles, tile.x, tile.y).some((n) => {
        const other = tileAt(tiles, n.x, n.y)
        return Boolean(other && (other.kind === 'rock' || other.elevation >= 2))
      })
    })
    .sort((a, b) => hash2(a.x, a.y, seed + 201) - hash2(b.x, b.y, seed + 201))
  let falls = 0
  for (const tile of fallSpots) {
    if (falls >= 2) break
    if (!farEnough(tile, 8)) continue
    if (mark(tile, 'waterfall', false, 94)) falls++
  }
  if (falls === 0) {
    const river = tiles.find((tile) => tile.kind === 'river')
    if (river) {
      mark(river, 'waterfall', false, 90)
      falls = 1
    }
  }

  const caveSpots = tiles
    .filter((tile) => (tile.kind === 'rock' || tile.elevation >= 3) && !tile.hiddenSite && tile.kind !== 'ocean' && tile.kind !== 'river')
    .sort((a, b) => hash2(a.x, a.y, seed + 211) - hash2(b.x, b.y, seed + 211))
  let caves = 0
  for (const tile of caveSpots) {
    if (caves >= 2) break
    if (!farEnough(tile, 7)) continue
    if (mark(tile, 'bat_cave', false, 88)) caves++
  }
  if (caves === 0) {
    const highland = tiles.find((tile) => tile.kind !== 'ocean' && tile.kind !== 'river' && tile.elevation >= 2 && !tile.feature)
    if (highland) mark(highland, 'bat_cave', false, 84)
  }

  const reefSpots = tiles
    .filter((tile) => tile.kind === 'ocean' && neighbors(tiles, tile.x, tile.y).some((n) => tileAt(tiles, n.x, n.y)?.kind === 'sand'))
    .sort((a, b) => hash2(a.x, a.y, seed + 221) - hash2(b.x, b.y, seed + 221))
  let reefs = 0
  for (const tile of reefSpots) {
    if (reefs >= 6) break
    if (!farEnough(tile, 5)) continue
    if (mark(tile, 'coral_reef', false, 90)) reefs++
  }

  const turtleSpots = tiles
    .filter((tile) => tile.kind === 'sand' && neighbors(tiles, tile.x, tile.y).some((n) => tileAt(tiles, n.x, n.y)?.kind === 'ocean'))
    .sort((a, b) => hash2(a.x, a.y, seed + 231) - hash2(b.x, b.y, seed + 231))
  let turtles = 0
  for (const tile of turtleSpots) {
    if (turtles >= 3) break
    if (!farEnough(tile, 6)) continue
    if (mark(tile, 'turtle_beach', false, 86)) turtles++
  }

  const fisherySpots = tiles
    .filter((tile) => {
      if (tile.kind !== 'ocean') return false
      return villages.some((village) => Math.max(Math.abs(village.x - tile.x), Math.abs(village.y - tile.y)) <= 5)
        || neighbors(tiles, tile.x, tile.y).some((n) => tileAt(tiles, n.x, n.y)?.kind === 'sand')
    })
    .sort((a, b) => hash2(a.x, a.y, seed + 241) - hash2(b.x, b.y, seed + 241))
  let fisheries = 0
  for (const tile of fisherySpots) {
    if (fisheries >= 3) break
    if (!farEnough(tile, 6)) continue
    if (mark(tile, 'fishing_bank', false, 82)) fisheries++
  }

  const rockSpots = tiles
    .filter((tile) => (tile.kind === 'rock' || tile.elevation >= 2) && !tile.hiddenSite && tile.kind !== 'ocean' && tile.kind !== 'river' && !tile.feature)
    .sort((a, b) => hash2(a.x, a.y, seed + 251) - hash2(b.x, b.y, seed + 251))
  const bauxite = rockSpots.find((tile) => farEnough(tile, 6))
  if (bauxite) mark(bauxite, 'bauxite_pit', false, 70)
  const springs = rockSpots.find((tile) => farEnough(tile, 6) && tile !== bauxite)
  if (springs) mark(springs, 'hot_springs', false, 84)

  const jungleSpots = tiles
    .filter((tile) => (tile.kind === 'jungle' || tile.kind === 'forest') && !tile.hiddenSite && !tile.feature)
    .sort((a, b) => hash2(a.x, a.y, seed + 261) - hash2(b.x, b.y, seed + 261))
  const outpost = jungleSpots.find((tile) => farEnough(tile, 6))
  if (outpost) mark(outpost, 'botanical_outpost', false, 88)
  const shrine = tiles
    .filter((tile) => (tile.kind === 'jungle' || tile.elevation >= 2) && tile.kind !== 'ocean' && tile.kind !== 'river' && !tile.hiddenSite && !tile.feature)
    .sort((a, b) => hash2(a.x, a.y, seed + 271) - hash2(b.x, b.y, seed + 271))
    .find((tile) => farEnough(tile, 6))
  if (shrine) mark(shrine, 'terrace_shrine', false, 90)
}

export function revealAround(tiles: Tile[], x: number, y: number, radius: number): void {
  for (const tile of tiles) {
    if (Math.max(Math.abs(tile.x - x), Math.abs(tile.y - y)) <= radius) {
      tile.explored = true
    }
  }
}

function neighbors(tiles: Tile[], x: number, y: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = []
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue
      if (tileAt(tiles, x + dx, y + dy)) out.push({ x: x + dx, y: y + dy })
    }
  }
  return out
}

export function tileIndex(x: number, y: number, width: number): number {
  return idx(x, y, width)
}
