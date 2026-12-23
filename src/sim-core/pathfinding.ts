import { MAP_H, MAP_W } from './constants.ts'
import type { AgentRole, Building, Tile, Vec2 } from './types.ts'

const DIRS: Vec2[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
  { x: 1, y: 1 },
  { x: 1, y: -1 },
  { x: -1, y: 1 },
  { x: -1, y: -1 },
]

export function idx(x: number, y: number): number {
  return y * MAP_W + x
}

export function inBounds(x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < MAP_W && y < MAP_H
}

export function tileAt(tiles: Tile[], x: number, y: number): Tile | undefined {
  if (!inBounds(x, y)) return undefined
  return tiles[idx(x, y)]
}

export function isLand(kind: Tile['kind']): boolean {
  return kind !== 'ocean' && kind !== 'river'
}

export function hasRoad(buildings: Building[], x: number, y: number): boolean {
  return buildings.some((b) => b.kind === 'road' && b.x === x && b.y === y)
}

export function canWalk(
  tiles: Tile[],
  buildings: Building[],
  role: AgentRole,
  x: number,
  y: number,
): boolean {
  const tile = tileAt(tiles, x, y)
  if (!tile) return false
  if (tile.kind === 'ocean') return false
  if (tile.kind === 'river') return hasRoad(buildings, x, y)
  if (tile.kind === 'jungle' && role !== 'scout') {
    return tile.explored && hasRoad(buildings, x, y)
  }
  return true
}

export function findPath(
  tiles: Tile[],
  buildings: Building[],
  role: AgentRole,
  start: Vec2,
  goal: Vec2,
): Vec2[] | null {
  if (start.x === goal.x && start.y === goal.y) return []
  if (!canWalk(tiles, buildings, role, goal.x, goal.y) && !adjacentWalkable(tiles, buildings, role, goal)) {
    // Allow targeting an unwalkable work tile if a neighbor is walkable; path to neighbor.
  }

  const target = resolveGoal(tiles, buildings, role, start, goal)
  if (!target) return null
  if (start.x === target.x && start.y === target.y) return []

  const open: { x: number; y: number; g: number; f: number }[] = []
  const came = new Map<number, number>()
  const gScore = new Map<number, number>()
  const startI = idx(start.x, start.y)
  gScore.set(startI, 0)
  open.push({ x: start.x, y: start.y, g: 0, f: heuristic(start, target) })

  while (open.length > 0) {
    open.sort((a, b) => a.f - b.f)
    const current = open.shift()
    if (!current) break
    if (current.x === target.x && current.y === target.y) {
      return reconstruct(came, idx(current.x, current.y), startI)
    }
    for (const d of DIRS) {
      const nx = current.x + d.x
      const ny = current.y + d.y
      if (!canWalk(tiles, buildings, role, nx, ny)) continue
      if (d.x !== 0 && d.y !== 0) {
        if (!canWalk(tiles, buildings, role, current.x + d.x, current.y)) continue
        if (!canWalk(tiles, buildings, role, current.x, current.y + d.y)) continue
      }
      const step = d.x !== 0 && d.y !== 0 ? 1.4 : 1
      const roadBonus = hasRoad(buildings, nx, ny) ? 0.7 : 1
      const tentative = current.g + step * roadBonus
      const ni = idx(nx, ny)
      const prev = gScore.get(ni)
      if (prev !== undefined && tentative >= prev) continue
      came.set(ni, idx(current.x, current.y))
      gScore.set(ni, tentative)
      open.push({ x: nx, y: ny, g: tentative, f: tentative + heuristic({ x: nx, y: ny }, target) })
    }
  }
  return null
}

function heuristic(a: Vec2, b: Vec2): number {
  const dx = Math.abs(a.x - b.x)
  const dy = Math.abs(a.y - b.y)
  return Math.max(dx, dy) + Math.min(dx, dy) * 0.4
}

function reconstruct(came: Map<number, number>, end: number, start: number): Vec2[] {
  const path: Vec2[] = []
  let cur = end
  while (cur !== start) {
    path.push({ x: cur % MAP_W, y: Math.floor(cur / MAP_W) })
    const prev = came.get(cur)
    if (prev === undefined) break
    cur = prev
  }
  path.reverse()
  return path
}

function adjacentWalkable(
  tiles: Tile[],
  buildings: Building[],
  role: AgentRole,
  goal: Vec2,
): boolean {
  for (const d of DIRS) {
    if (canWalk(tiles, buildings, role, goal.x + d.x, goal.y + d.y)) return true
  }
  return canWalk(tiles, buildings, role, goal.x, goal.y)
}

function resolveGoal(
  tiles: Tile[],
  buildings: Building[],
  role: AgentRole,
  start: Vec2,
  goal: Vec2,
): Vec2 | null {
  if (canWalk(tiles, buildings, role, goal.x, goal.y)) return goal
  let best: Vec2 | null = null
  let bestD = Infinity
  for (const d of [...DIRS, { x: 0, y: 0 }]) {
    const x = goal.x + d.x
    const y = goal.y + d.y
    if (!canWalk(tiles, buildings, role, x, y)) continue
    const dist = Math.abs(x - start.x) + Math.abs(y - start.y)
    if (dist < bestD) {
      bestD = dist
      best = { x, y }
    }
  }
  return best
}

export function chebyshev(a: Vec2, b: Vec2): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y))
}

export function reachableKeys(
  tiles: Tile[],
  buildings: Building[],
  role: AgentRole,
  start: Vec2,
): Set<string> {
  const seen = new Set<string>()
  const queue: Vec2[] = [start]
  seen.add(`${start.x},${start.y}`)
  while (queue.length > 0) {
    const cur = queue.shift()
    if (!cur) break
    for (const d of DIRS) {
      const nx = cur.x + d.x
      const ny = cur.y + d.y
      const key = `${nx},${ny}`
      if (seen.has(key) || !canWalk(tiles, buildings, role, nx, ny)) continue
      seen.add(key)
      queue.push({ x: nx, y: ny })
    }
  }
  return seen
}

export function isReachable(reachable: Set<string>, x: number, y: number): boolean {
  if (reachable.has(`${x},${y}`)) return true
  for (const d of DIRS) {
    if (reachable.has(`${x + d.x},${y + d.y}`)) return true
  }
  return false
}
