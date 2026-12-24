import type { Agent, AgentRole, Building, MoveProfile, Tile, Vec2 } from './types.ts'
import { hasSkill } from './roster.ts'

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

export function gridWidth(tiles: Tile[]): number {
  if (tiles.length === 0) return 0
  return tiles[tiles.length - 1].x + 1
}

export function gridHeight(tiles: Tile[]): number {
  if (tiles.length === 0) return 0
  return tiles[tiles.length - 1].y + 1
}

export function idx(x: number, y: number, width: number): number {
  return y * width + x
}

export function inBounds(tiles: Tile[], x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < gridWidth(tiles) && y < gridHeight(tiles)
}

export function tileAt(tiles: Tile[], x: number, y: number): Tile | undefined {
  if (!inBounds(tiles, x, y)) return undefined
  return tiles[idx(x, y, gridWidth(tiles))]
}

export function isLand(kind: Tile['kind']): boolean {
  return kind !== 'ocean' && kind !== 'river'
}

export function hasRoad(buildings: Building[], x: number, y: number): boolean {
  return buildings.some((b) => b.kind === 'road' && b.x === x && b.y === y)
}

export function profileFromRole(role: AgentRole): MoveProfile {
  return {
    exploration: role === 'scout',
    construction: role === 'builder',
  }
}

export function profileFromAgent(agent: Pick<Agent, 'role' | 'skills'>): MoveProfile {
  return {
    exploration: hasSkill(agent.skills, 'exploration') || agent.role === 'scout',
    construction: hasSkill(agent.skills, 'construction') || agent.role === 'builder',
  }
}

function asProfile(mover: AgentRole | MoveProfile): MoveProfile {
  return typeof mover === 'string' ? profileFromRole(mover) : mover
}

export function jungleBlockReason(
  tiles: Tile[],
  buildings: Building[],
  mover: AgentRole | MoveProfile,
  x: number,
  y: number,
): string | null {
  const tile = tileAt(tiles, x, y)
  if (!tile) return 'err.bad_tile'
  if (tile.kind === 'ocean') return 'err.ocean'
  if (tile.kind === 'river' && !hasRoad(buildings, x, y)) return 'err.river'
  if (tile.kind !== 'jungle') return null
  if (hasRoad(buildings, x, y)) return null
  const profile = asProfile(mover)
  if (profile.exploration) return null
  if (profile.construction && jungleEdge(tiles, x, y)) return null
  if (profile.construction) return 'err.jungle_construction'
  return 'err.jungle_needs_explore'
}

function jungleEdge(tiles: Tile[], x: number, y: number): boolean {
  for (const d of DIRS) {
    const near = tileAt(tiles, x + d.x, y + d.y)
    if (near && near.kind !== 'jungle' && near.kind !== 'ocean') return true
  }
  return false
}

export function canWalk(
  tiles: Tile[],
  buildings: Building[],
  mover: AgentRole | MoveProfile,
  x: number,
  y: number,
): boolean {
  return jungleBlockReason(tiles, buildings, mover, x, y) === null
}

export function findPath(
  tiles: Tile[],
  buildings: Building[],
  mover: AgentRole | MoveProfile,
  start: Vec2,
  goal: Vec2,
): Vec2[] | null {
  if (start.x === goal.x && start.y === goal.y) return []
  const width = gridWidth(tiles)
  const target = resolveGoal(tiles, buildings, mover, start, goal)
  if (!target) return null
  if (start.x === target.x && start.y === target.y) return []

  const open: { x: number; y: number; g: number; f: number }[] = []
  const came = new Map<number, number>()
  const gScore = new Map<number, number>()
  const closed = new Set<number>()
  const startI = idx(start.x, start.y, width)
  gScore.set(startI, 0)
  open.push({ x: start.x, y: start.y, g: 0, f: heuristic(start, target) })

  while (open.length > 0) {
    let best = 0
    for (let i = 1; i < open.length; i++) {
      if (open[i].f < open[best].f) best = i
    }
    const current = open[best]
    open[best] = open[open.length - 1]
    open.pop()
    if (!current) break
    const currentI = idx(current.x, current.y, width)
    if (closed.has(currentI)) continue
    closed.add(currentI)
    if (current.x === target.x && current.y === target.y) {
      return reconstruct(came, currentI, startI, width)
    }
    for (const d of DIRS) {
      const nx = current.x + d.x
      const ny = current.y + d.y
      if (!canWalk(tiles, buildings, mover, nx, ny)) continue
      const step = d.x !== 0 && d.y !== 0 ? 1.4 : 1
      const roadBonus = hasRoad(buildings, nx, ny) ? 0.7 : 1
      const jungleCost = tileAt(tiles, nx, ny)?.kind === 'jungle' ? 1.25 : 1
      const tentative = current.g + step * roadBonus * jungleCost
      const ni = idx(nx, ny, width)
      if (closed.has(ni)) continue
      const prev = gScore.get(ni)
      if (prev !== undefined && tentative >= prev) continue
      came.set(ni, currentI)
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

function reconstruct(came: Map<number, number>, end: number, start: number, width: number): Vec2[] {
  const path: Vec2[] = []
  let cur = end
  while (cur !== start) {
    path.push({ x: cur % width, y: Math.floor(cur / width) })
    const prev = came.get(cur)
    if (prev === undefined) return []
    cur = prev
  }
  path.reverse()
  return path
}

function resolveGoal(
  tiles: Tile[],
  buildings: Building[],
  mover: AgentRole | MoveProfile,
  start: Vec2,
  goal: Vec2,
): Vec2 | null {
  if (canWalk(tiles, buildings, mover, goal.x, goal.y)) return goal
  let best: Vec2 | null = null
  let bestD = Infinity
  for (const d of [...DIRS, { x: 0, y: 0 }]) {
    const x = goal.x + d.x
    const y = goal.y + d.y
    if (!canWalk(tiles, buildings, mover, x, y)) continue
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
  mover: AgentRole | MoveProfile,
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
      if (seen.has(key) || !canWalk(tiles, buildings, mover, nx, ny)) continue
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
