import type { Agent, Building, SimState, Tile } from './types.ts'

export const HQ_REVEAL = 8
export const START_VILLAGE_REVEAL = 5
export const BUILDING_VISION = 3
export const SCOUT_VISION = 3
export const ENGINEER_VISION = 2
export const DIPLOMAT_VISION = 1
export const SCOUT_CLUSTER = 2

export function chebyshev(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y))
}

export function revealDisk(tiles: Tile[], x: number, y: number, radius: number): Tile[] {
  const revealed: Tile[] = []
  for (const tile of tiles) {
    if (chebyshev(tile, { x, y }) > radius) continue
    if (!tile.explored) revealed.push(tile)
    tile.explored = true
  }
  return revealed
}

export function revealCluster(tiles: Tile[], x: number, y: number, radius: number): Tile[] {
  const revealed: Tile[] = []
  for (const tile of tiles) {
    if (Math.hypot(tile.x - x, tile.y - y) > radius + 0.15) continue
    if (!tile.explored) revealed.push(tile)
    tile.explored = true
  }
  return revealed
}

export function applyStartingFog(tiles: Tile[], hq: { x: number; y: number }, village: { x: number; y: number }): void {
  for (const tile of tiles) tile.explored = false
  revealDisk(tiles, hq.x, hq.y, HQ_REVEAL)
  revealDisk(tiles, village.x, village.y, START_VILLAGE_REVEAL)
}

export function visionRadius(agent: Agent, tile: Tile | undefined): number {
  if (agent.role === 'scout') return SCOUT_VISION
  if (agent.role === 'builder') return ENGINEER_VISION
  if (tile?.kind === 'jungle') return DIPLOMAT_VISION
  return DIPLOMAT_VISION + 1
}

export function refreshBuildingVision(state: SimState): void {
  for (const building of state.buildings) {
    if (building.kind === 'road') continue
    revealDisk(state.tiles, building.x, building.y, BUILDING_VISION)
  }
}

export function tileAt(state: SimState, x: number, y: number): Tile | undefined {
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return undefined
  return state.tiles[y * state.width + x]
}

export function buildingOn(buildings: Building[], x: number, y: number): Building | undefined {
  return buildings.find((building) => building.x === x && building.y === y && building.kind !== 'road')
}
