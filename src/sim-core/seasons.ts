import type { IslandEventKind, SeasonId } from './types.ts'

export const SEASON_CYCLES = 24
export const SEASON_ORDER: SeasonId[] = ['dry', 'rainy', 'cyclone']

export function seasonAt(cycle: number): SeasonId {
  const index = Math.floor(Math.max(0, cycle) / SEASON_CYCLES) % SEASON_ORDER.length
  return SEASON_ORDER[index] ?? 'dry'
}

export function seasonRiskMultiplier(season: SeasonId, kind: IslandEventKind): number {
  if (season === 'dry' && kind === 'wildfire') return 1.8
  if (season === 'rainy' && kind === 'wildfire') return 0.45
  if (season === 'cyclone' && kind === 'storm') return 2.2
  return 1
}

export function seasonRegenScale(season: SeasonId): number {
  if (season === 'dry') return 0.72
  if (season === 'rainy') return 1.4
  return 1
}

export function seasonEcoScale(season: SeasonId): number {
  return season === 'dry' ? 1.15 : 1
}

export function seasonFoodScale(season: SeasonId): number {
  return season === 'rainy' ? 1.15 : 1
}

export function seasonWorkScale(season: SeasonId, coastal: boolean): number {
  return season === 'cyclone' && coastal ? 1.4 : 1
}
