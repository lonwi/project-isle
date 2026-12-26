export type TileKind =
  | 'ocean'
  | 'sand'
  | 'grass'
  | 'forest'
  | 'jungle'
  | 'river'
  | 'rock'
  | 'clearing'

export type Biome = 'beach' | 'mangrove' | 'swamp' | 'grass' | 'dipterocarp' | 'montane'

export type DepositKind = 'timber' | 'coal' | 'iron' | 'gold' | 'oil'

export type BuildingKind =
  | 'hq'
  | 'village'
  | 'logging_camp'
  | 'eco_lodge'
  | 'ranger_station'
  | 'road'
  | 'sawmill'
  | 'warehouse'
  | 'coal_mine'
  | 'gold_mine'

export type AgentRole = 'scout' | 'builder' | 'envoy'

export type SkillId =
  | 'construction'
  | 'exploration'
  | 'localEcology'
  | 'fauna'
  | 'flora'
  | 'localCulture'
  | 'negotiation'
  | 'employment'
  | 'industrial'
  | 'criminal'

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
  | 'manage_poi'
  | 'restore_poi'

export type Priority = 'high' | 'normal' | 'low'
export type Speed = 0 | 1 | 2 | 3
export type OverlayMode = 'default' | 'ecology' | 'resources' | 'deposits' | 'height' | 'survey'
export type HiddenSiteId = 'sanctuary' | 'orchids' | 'ruins' | 'rich_deposit'
export type PoiKind =
  | 'waterfall'
  | 'bat_cave'
  | 'turtle_beach'
  | 'coral_reef'
  | 'bauxite_pit'
  | 'botanical_outpost'
  | 'terrace_shrine'
  | 'hot_springs'
  | 'fishing_bank'
export type LandmarkId = PoiKind
export type DiscoveryId = HiddenSiteId | PoiKind
export type PoiPhase = 'hidden' | 'discovered' | 'sanctuary' | 'eco_tourism' | 'exploitation' | 'degraded'
export type PoiRegime = 'sanctuary' | 'eco_tourism' | 'exploitation'
export type IslandEventKind = 'storm' | 'poaching' | 'oil_spill' | 'wildfire'
export type SeasonId = 'dry' | 'rainy' | 'cyclone'
export type EventResponse = 'engineer' | 'diplomat' | 'scout' | 'budget'
export type CrisisKind = 'illicit_logging' | 'unrest' | 'cartel'
export type CrisisChoice = 'social' | 'intervene' | 'compromise'
export type WarehouseMode = 'internal' | 'export'
export type VillageStyle = 'coastal' | 'farm' | 'fish'
export type StatId = 'biodiversity' | 'emu' | 'timber' | 'food' | 'labor' | 'trust'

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
  | 'idle_reason'
  | 'survey'
  | 'village_intel'
  | 'poi_stress'
  | 'island_event'
  | 'quest_complete'

export interface Vec2 {
  x: number
  y: number
}

export interface Tile {
  x: number
  y: number
  kind: TileKind
  biome: Biome
  elevation: number
  forestHealth: number
  biodiversity: number
  pollution: number
  timber: number
  timberMax: number
  explored: boolean
  hiddenSite: HiddenSiteId | null
  discovered: boolean
  deposit: DepositKind | null
  depositAmount: number
  surveyed: boolean
  variant: number
  feature: LandmarkId | null
  featureHealth: number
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
  mode: WarehouseMode
  villageStyle: VillageStyle | null
}

export interface AgentTask {
  id: string
  kind: TaskKind
  x: number
  y: number
  buildingKind?: BuildingKind
  regime?: PoiRegime
}

export interface Agent {
  id: string
  catalogId: string
  name: string
  role: AgentRole
  skills: Partial<Record<SkillId, number>>
  x: number
  y: number
  path: Vec2[]
  tasks: AgentTask[]
  progress: number
  progressMax: number
  moving: boolean
  upkeep: number
}

export interface RosterEntry {
  catalogId: string
  name: string
  role: AgentRole
  skills: Partial<Record<SkillId, number>>
  hired: boolean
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
  population: number
  unskilledLabor: number
  efficiency: number
}

export interface StockState {
  timber: number
  planks: number
  coal: number
  iron: number
  gold: number
  oil: number
}

export interface Alert {
  id: string
  kind: AlertKind
  tick: number
  x?: number
  y?: number
  buildingId?: string
  detail?: string
}

export interface CrisisState {
  kind: CrisisKind
  tick: number
}

export interface PoiRecord {
  id: string
  kind: PoiKind
  x: number
  y: number
  phase: PoiPhase
  pressure: number
  health: number
  intel: boolean
  pressureCap?: number
}

export interface PoiQuest {
  id: string
  poiId: string
  kind: PoiKind
  progress: number
  goal: number
  done: boolean
}

export interface IslandBonuses {
  batFood: number
  surveyScale: number
  fishingBonus: number
  foodYieldScale: number
  upkeepDiscount: number
}

export interface IslandEvent {
  id: string
  kind: IslandEventKind
  x: number
  y: number
  cyclesLeft: number
  window: number
  phase: 'alert' | 'escalated'
}

export interface CycleStats {
  income: number
  upkeep: number
  timberHarvested: number
  lodgeIncome: number
  grant: number
  exportIncome: number
  sawmillPlanks: number
  mineOutput: number
  stipend: number
  wages: number
  hqUpkeep: number
  buildingUpkeep: number
  poiIncome: number
  sawmillIncome: number
  mineIncome: number
  poiEcoIncome: number
  poiExploitIncome: number
  questGrant: number
  wageScout: number
  wageBuilder: number
  wageEnvoy: number
  sanctuaryUpkeep: number
  degradedPenalty: number
  upkeepDiscount: number
  bioMultiplier: number
}

export interface EligibleTile {
  x: number
  y: number
  actions: TaskKind[]
  reachable: boolean
  blockedReason: string | null
}

export interface FlowLine {
  key: string
  amount: number
}

export interface ResourceBreakdown {
  id: StatId
  value: number
  sources: FlowLine[]
  drains: FlowLine[]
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
  roster: RosterEntry[]
  village: VillageState
  stock: StockState
  alerts: Alert[]
  crisis: CrisisState | null
  crisisCooldown: number
  grantCooldown: number
  missionWon: boolean
  freeForm: boolean
  sanctuaryFound: boolean
  discoveries: DiscoveryId[]
  pois: PoiRecord[]
  islandEvent: IslandEvent | null
  eventCooldown: number
  diplomatMediated: boolean
  season: SeasonId
  seasonCycles: number
  quests: PoiQuest[]
  questsCompleted: number
  bonuses: IslandBonuses
  nextId: number
  cycleProgress: number
  lastCycle: CycleStats
  accMs: number
  pendingGrant: number
  lastOneTimeSpend: number
  lastOneTimeGain: number
  starterPaid: { survey: boolean; build: boolean; village: boolean }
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
  regime?: PoiRegime
}

export interface MoveProfile {
  exploration: boolean
  construction: boolean
}
