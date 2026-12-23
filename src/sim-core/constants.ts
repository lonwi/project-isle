import { GAME_CONFIG } from '../config.ts'

export const MAP_W = GAME_CONFIG.mapWidth
export const MAP_H = GAME_CONFIG.mapHeight
export const TICK_MS = GAME_CONFIG.tickMs
export const CYCLE_TICKS = GAME_CONFIG.cycleTicks
export const MAX_QUEUE = GAME_CONFIG.maxQueue
export const SAVE_VERSION = 2
export const LEGACY_SAVE_VERSION = 1

export const START = {
  emu: 360,
  timber: 48,
  food: 82,
  biodiversity: 72,
  trust: 58,
  worldOpinion: 74,
} as const

export const UPKEEP = {
  scout: 4,
  builder: 5,
  envoy: 4,
  hq: 2,
  logging_camp: 3,
  eco_lodge: 2,
  ranger_station: 4,
  road: 0,
  village: 0,
} as const

export const BUILD_COST = {
  logging_camp: { emu: 80, timber: 8 },
  eco_lodge: { emu: 120, timber: 10 },
  ranger_station: { emu: 90, timber: 6 },
  road: { emu: 15, timber: 2 },
} as const

export const TASK_TICKS = {
  explore: 10,
  survey: 12,
  reforest: 14,
  build: 22,
  upgrade: 16,
  train_village: 14,
  build_trust: 12,
  negotiate_grant: 18,
  resolve_crisis: 16,
  move: 2,
} as const

export const MOVE_TICKS = 1
