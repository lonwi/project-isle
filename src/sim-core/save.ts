import { SAVE_VERSION } from './constants.ts'
import type { SimState } from './types.ts'

export function serializeState(state: SimState): string {
  return JSON.stringify(state)
}

export function deserializeState(raw: string): SimState {
  const parsed = JSON.parse(raw) as SimState
  if (!parsed || parsed.version !== SAVE_VERSION) {
    throw new Error('save.bad_version')
  }
  if (!Array.isArray(parsed.tiles) || !Array.isArray(parsed.agents) || !Array.isArray(parsed.buildings)) {
    throw new Error('save.corrupt')
  }
  return parsed
}
