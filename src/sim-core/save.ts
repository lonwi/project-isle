import { LEGACY_SAVE_VERSION, SAVE_VERSION } from './constants.ts'
import type { SimState } from './types.ts'

const MIN_MAP = 16

export function serializeState(state: SimState): string {
  return JSON.stringify(state)
}

export function deserializeState(raw: string): SimState {
  const parsed = JSON.parse(raw) as SimState
  if (!parsed || (parsed.version !== SAVE_VERSION && parsed.version !== LEGACY_SAVE_VERSION)) {
    throw new Error('save.bad_version')
  }
  if (!Array.isArray(parsed.tiles) || !Array.isArray(parsed.agents) || !Array.isArray(parsed.buildings)) {
    throw new Error('save.corrupt')
  }
  return migrateState(parsed)
}

export function migrateState(state: SimState): SimState {
  const inferred = inferSquareSize(state.tiles.length)
  const width = state.width || inferred
  const height = state.height || inferred
  if (!width || !height || width < MIN_MAP || height < MIN_MAP || width * height !== state.tiles.length) {
    throw new Error('save.bad_map')
  }
  if (state.agents.length === 0 || state.buildings.length === 0) {
    throw new Error('save.bad_map')
  }
  for (let i = 0; i < state.tiles.length; i++) {
    const tile = state.tiles[i]
    const x = i % width
    const y = Math.floor(i / width)
    if (!tile || tile.x !== x || tile.y !== y || typeof tile.kind !== 'string') {
      throw new Error('save.bad_map')
    }
  }
  state.width = width
  state.height = height
  state.version = SAVE_VERSION
  return state
}

function inferSquareSize(tileCount: number): number {
  const size = Math.round(Math.sqrt(tileCount))
  return size * size === tileCount ? size : 0
}
