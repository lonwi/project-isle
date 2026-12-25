import type { IslandEventKind, SimState } from './types.ts'

export const EVENT_BASE: Record<IslandEventKind, number> = {
  storm: 0.035,
  poaching: 0.04,
  oil_spill: 0.025,
  wildfire: 0.035,
}

export const EVENT_PMAX: Record<IslandEventKind, number> = {
  storm: 0.16,
  poaching: 0.2,
  oil_spill: 0.18,
  wildfire: 0.2,
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/** Bounded event chance. Pressure above 50 raises risk on a nonlinear curve, never past P_max. */
export function eventChance(kind: IslandEventKind, pressure: number, modifiers = 0): number {
  const base = EVENT_BASE[kind]
  const pMax = EVENT_PMAX[kind]
  let chance = base + modifiers
  if (pressure > 50) {
    const t = (pressure - 50) / 50
    chance += t * t * (pMax - base) * 0.85
  }
  return clamp(chance, 0, pMax)
}

export function islandPressure(state: SimState): number {
  if (state.pois.length === 0) return 0
  return Math.max(0, ...state.pois.map((poi) => poi.pressure))
}

export function reactionWindow(roll: number): number {
  return 2 + Math.floor(clamp(roll, 0, 0.999) * 3)
}
