import type { PoiKind, PoiPhase, PoiRecord, PoiRegime, SimState, Tile } from './types.ts'

export const HUMAN_POIS: PoiKind[] = ['botanical_outpost', 'terrace_shrine', 'bauxite_pit']

export const POI_SETUP: Record<PoiRegime, number> = {
  sanctuary: 24,
  eco_tourism: 48,
  exploitation: 36,
}

export const POI_RESTORE_COST = 80
export const POI_SANCTUARY_UPKEEP = 2

export const EXPLOIT_INCOME: Record<PoiKind, number> = {
  waterfall: 12,
  bat_cave: 11,
  turtle_beach: 10,
  coral_reef: 11,
  bauxite_pit: 18,
  botanical_outpost: 12,
  terrace_shrine: 13,
  hot_springs: 16,
  fishing_bank: 15,
}

export const ECO_BASE: Record<PoiKind, number> = {
  waterfall: 8,
  bat_cave: 6,
  turtle_beach: 7,
  coral_reef: 7,
  bauxite_pit: 5,
  botanical_outpost: 8,
  terrace_shrine: 9,
  hot_springs: 8,
  fishing_bank: 7,
}

export function ecoTourismIncome(base: number, islandBio: number): number {
  return Math.round(base * (0.5 + islandBio / 100))
}

export function pressureOutputScale(pressure: number): number {
  return pressure >= 50 ? 0.75 : 1
}

export function happinessHit(base: number, pressure: number): number {
  return pressure >= 80 ? base * 2 : base
}

export function poiAt(state: SimState, x: number, y: number): PoiRecord | undefined {
  return state.pois.find((poi) => poi.x === x && poi.y === y)
}

export function syncPoiFromTile(poi: PoiRecord, tile: Tile): void {
  poi.health = tile.featureHealth
  tile.discovered = poi.phase !== 'hidden'
}

export function canChooseRegime(phase: PoiPhase): boolean {
  return phase === 'discovered' || phase === 'sanctuary' || phase === 'eco_tourism' || phase === 'exploitation'
}

export function regimeRoles(regime: PoiRegime, kind: PoiKind): Array<'scout' | 'builder' | 'envoy'> {
  if (regime === 'sanctuary') return ['scout', 'envoy']
  if (regime === 'exploitation') return ['builder']
  if (kind === 'terrace_shrine' || kind === 'turtle_beach') return ['envoy', 'builder']
  return ['builder', 'envoy']
}

export function regimeRole(regime: PoiRegime): 'scout' | 'builder' | 'envoy' {
  return regimeRoles(regime, 'waterfall')[0] ?? 'builder'
}

export function cyclePoiPressure(poi: PoiRecord, mitigated: boolean): void {
  if (poi.phase === 'exploitation') poi.pressure = Math.min(100, poi.pressure + 4)
  else if (poi.phase === 'eco_tourism') poi.pressure = Math.min(100, poi.pressure + (mitigated ? 0 : 1))
  else if (poi.phase === 'sanctuary') poi.pressure = Math.max(0, poi.pressure - 2)
  else if (poi.phase === 'degraded') poi.pressure = 100
  const cap = poi.pressureCap ?? 100
  if (poi.pressure > cap) poi.pressure = cap
  if (poi.pressure >= 100 && poi.phase !== 'hidden' && poi.phase !== 'discovered') {
    poi.phase = 'degraded'
  }
}

export function migratePoiKind(kind: string | null): PoiKind | null {
  if (!kind) return null
  if (kind === 'reef') return 'coral_reef'
  if (kind === 'turtle') return 'turtle_beach'
  if (kind === 'fishery') return 'fishing_bank'
  const kinds: PoiKind[] = [
    'waterfall',
    'bat_cave',
    'turtle_beach',
    'coral_reef',
    'bauxite_pit',
    'botanical_outpost',
    'terrace_shrine',
    'hot_springs',
    'fishing_bank',
  ]
  return kinds.includes(kind as PoiKind) ? (kind as PoiKind) : null
}
