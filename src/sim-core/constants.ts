import { GAME_CONFIG } from '../config.ts'

export const MAP_W = GAME_CONFIG.mapWidth
export const MAP_H = GAME_CONFIG.mapHeight
/** Real-time length of one simulation tick at 1×. 2× and 3× scale from this baseline. */
export const TICK_MS = GAME_CONFIG.tickMs
export const CYCLE_TICKS = GAME_CONFIG.cycleTicks
export const MAX_QUEUE = GAME_CONFIG.maxQueue
export const SAVE_VERSION = 5
export const PREVIOUS_SAVE_VERSION = 4
export const LEGACY_SAVE_VERSION = 1
export const TERRAIN_CHUNK = 16
export const MAX_STAFF = 10
export const MIN_STAFF = 1
export const HIRE_COST = 40
export const LABOR_POP = 140
export const TRAIN_GAIN = 8
export const MISSION_STIPEND = 12
export const STARTER_BONUS = 24

export const START = {
  emu: 480,
  timber: 48,
  food: 82,
  biodiversity: 72,
  trust: 58,
  worldOpinion: 74,
  population: 124,
  happiness: 58,
  efficiency: 52,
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
  sawmill: 3,
  warehouse: 2,
  coal_mine: 4,
  gold_mine: 5,
} as const

export const BUILD_COST = {
  logging_camp: { emu: 80, timber: 8 },
  eco_lodge: { emu: 120, timber: 10 },
  ranger_station: { emu: 90, timber: 6 },
  road: { emu: 15, timber: 2 },
  sawmill: { emu: 110, timber: 12 },
  warehouse: { emu: 90, timber: 10 },
  coal_mine: { emu: 130, timber: 8 },
  gold_mine: { emu: 150, timber: 8 },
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
  manage_poi: 14,
  restore_poi: 36,
  move: 2,
} as const

export const MOVE_TICKS = 1

export const EXPORT_PRICE = {
  timber: 3,
  planks: 6,
  coal: 4,
  iron: 5,
  gold: 12,
  oil: 8,
} as const
