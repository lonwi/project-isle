import { GAME_CONFIG } from '../config.ts'
import { deserializeState, serializeState, type SimState } from '../sim-core/index.ts'

export function saveLocal(state: SimState): void {
  localStorage.setItem(GAME_CONFIG.saveKey, serializeState(state))
}

export function loadLocal(): SimState | null {
  const raw = localStorage.getItem(GAME_CONFIG.saveKey)
  if (!raw) return null
  return deserializeState(raw)
}

export function clearLocal(): void {
  localStorage.removeItem(GAME_CONFIG.saveKey)
}

export function exportSave(state: SimState): void {
  const blob = new Blob([serializeState(state)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `selva-accord-${state.seed}-${state.tick}.json`
  a.click()
  URL.revokeObjectURL(url)
}

export async function importSave(file: File): Promise<SimState> {
  const raw = await file.text()
  return deserializeState(raw)
}
