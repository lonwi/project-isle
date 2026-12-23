export type TileKind =
  | 'ocean'
  | 'sand'
  | 'grass'
  | 'forest'
  | 'jungle'
  | 'river'
  | 'rock'
  | 'clearing'

export type BuildingKind =
  | 'hq'
  | 'village'
  | 'logging_camp'
  | 'eco_lodge'
  | 'ranger_station'
  | 'road'

export type AgentRole = 'scout' | 'builder' | 'envoy'

export type TaskKind =
  | 'explore'
  | 'survey'
  | 'reforest'
  | 'build'
  | 'upgrade'
  | 'train_village'
  | 'build_trust'
  | 'negotiate_grant'
  | 'resolve_crisis'

export type Priority = 'high' | 'normal' | 'low'
export type Speed = 0 | 1 | 2 | 3
export type OverlayMode = 'default' | 'ecology' | 'resources'
export type HiddenSiteId = 'sanctuary' | 'orchids'
export type CrisisKind = 'illicit_logging' | 'unrest' | 'cartel'
export type CrisisChoice = 'social' | 'intervene' | 'compromise'

export type AlertKind =
  | 'timber_low'
  | 'timber_depleted'
  | 'site_stall'
  | 'bottleneck'
  | 'trust_low'
  | 'pollution'
  | 'discovery'
  | 'build_complete'
  | 'grant'
  | 'mission_won'
  | 'funds_low'
  | 'labor_strain'
  | 'crisis'

export interface Vec2 {
  x: number
  y: number
}

export interface Tile {
  x: number
  y: number
  kind: TileKind
  elevation: number
  forestHealth: number
  biodiversity: number
  pollution: number
  timber: number
  timberMax: number
  explored: boolean
  hiddenSite: HiddenSiteId | null
  discovered: boolean
  variant: number
}

export interface Building {
  id: string
  kind: BuildingKind
  x: number
  y: number
  level: number
  priority: Priority
  active: boolean
  stalled: boolean
  stallReason: string | null
}

export interface AgentTask {
  id: string
  kind: TaskKind
  x: number
  y: number
  buildingKind?: BuildingKind
}

export interface Agent {
  id: string
  role: AgentRole
  x: number
  y: number
  path: Vec2[]
  tasks: AgentTask[]
  progress: number
  progressMax: number
  moving: boolean
  upkeep: number
}

export interface VillageState {
  food: number
  foodNeed: number
  labor: number
  laborUsed: number
  prosperity: number
  trust: number
  training: number
  happiness: number
}

export interface Alert {
  id: string
  kind: AlertKind
  tick: number
  x?: number
  y?: number
  buildingId?: string
}

export interface CrisisState {
  kind: CrisisKind
  tick: number
}

export interface CycleStats {
  income: number
  upkeep: number
  timberHarvested: number
  lodgeIncome: number
  grant: number
}

export interface EligibleTile {
  x: number
  y: number
  actions: TaskKind[]
  reachable: boolean
}

export interface SimState {
  version: number
  seed: number
  width: number
  height: number
  tick: number
  speed: Speed
  emu: number
  timber: number
  worldOpinion: number
  biodiversity: number
  forestHealth: number
  tiles: Tile[]
  buildings: Building[]
  agents: Agent[]
  village: VillageState
  alerts: Alert[]
  crisis: CrisisState | null
  crisisCooldown: number
  grantCooldown: number
  missionWon: boolean
  freeForm: boolean
  sanctuaryFound: boolean
  discoveries: HiddenSiteId[]
  nextId: number
  cycleProgress: number
  lastCycle: CycleStats
  accMs: number
}

export type CommandResult =
  | { ok: true }
  | { ok: false; reason: string }

export interface DispatchRequest {
  agentId: string
  kind: TaskKind
  x: number
  y: number
  buildingKind?: BuildingKind
}
