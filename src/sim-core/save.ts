import { LEGACY_SAVE_VERSION, SAVE_VERSION, START } from './constants.ts'
import { refreshBuildingVision } from './fog.ts'
import { placeLandmarks } from './mapgen.ts'
import { migratePoiKind } from './poi.ts'
import { unlockQuest } from './quests.ts'
import { startingRoster, wageFor } from './roster.ts'
import type { Agent, AgentRole, Biome, Building, PoiRecord, SimState, Tile, VillageStyle } from './types.ts'

const MIN_MAP = 16

export function serializeState(state: SimState): string {
  return JSON.stringify(state)
}

export function deserializeState(raw: string): SimState {
  const parsed = JSON.parse(raw) as SimState
  const version = parsed?.version
  if (!parsed || typeof version !== 'number' || version < LEGACY_SAVE_VERSION || version > SAVE_VERSION) {
    throw new Error('save.bad_version')
  }
  if (!Array.isArray(parsed.tiles) || !Array.isArray(parsed.agents) || !Array.isArray(parsed.buildings)) {
    throw new Error('save.corrupt')
  }
  return migrateState(parsed)
}

export function migrateState(state: SimState): SimState {
  const incomingVersion = state.version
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
    migrateTile(tile, incomingVersion)
  }
  if (!state.tiles.some((tile) => tile.feature)) {
    const villages = state.buildings.filter((building) => building.kind === 'village').map((building) => ({ x: building.x, y: building.y }))
    placeLandmarks(state.tiles, state.seed ?? 1995, villages)
  }
  for (const building of state.buildings) migrateBuilding(building)
  for (const agent of state.agents) migrateAgent(agent)
  if (!state.roster || state.roster.length === 0) {
    state.roster = startingRoster().map((entry) => ({
      ...entry,
      hired: state.agents.some((agent) => agent.catalogId === entry.catalogId || agent.role === entry.role),
    }))
  }
  state.village = {
    food: state.village?.food ?? START.food,
    foodNeed: state.village?.foodNeed ?? 5,
    labor: state.village?.labor ?? 8,
    laborUsed: state.village?.laborUsed ?? 0,
    prosperity: state.village?.prosperity ?? 46,
    trust: state.village?.trust ?? START.trust,
    training: state.village?.training ?? 0,
    happiness: state.village?.happiness ?? START.happiness,
    population: state.village?.population ?? START.population,
    unskilledLabor: state.village?.unskilledLabor ?? 0,
    efficiency: state.village?.efficiency ?? START.efficiency,
  }
  state.stock = {
    timber: state.stock?.timber ?? state.timber ?? START.timber,
    planks: state.stock?.planks ?? 0,
    coal: state.stock?.coal ?? 0,
    iron: state.stock?.iron ?? 0,
    gold: state.stock?.gold ?? 0,
    oil: state.stock?.oil ?? 0,
  }
  state.lastCycle = {
    income: state.lastCycle?.income ?? 0,
    upkeep: state.lastCycle?.upkeep ?? 0,
    timberHarvested: state.lastCycle?.timberHarvested ?? 0,
    lodgeIncome: state.lastCycle?.lodgeIncome ?? 0,
    grant: state.lastCycle?.grant ?? 0,
    exportIncome: state.lastCycle?.exportIncome ?? 0,
    sawmillPlanks: state.lastCycle?.sawmillPlanks ?? 0,
    mineOutput: state.lastCycle?.mineOutput ?? 0,
    stipend: state.lastCycle?.stipend ?? 0,
    wages: state.lastCycle?.wages ?? 0,
    hqUpkeep: state.lastCycle?.hqUpkeep ?? 0,
    buildingUpkeep: state.lastCycle?.buildingUpkeep ?? 0,
    poiIncome: state.lastCycle?.poiIncome ?? 0,
    sawmillIncome: state.lastCycle?.sawmillIncome ?? 0,
    mineIncome: state.lastCycle?.mineIncome ?? 0,
    poiEcoIncome: state.lastCycle?.poiEcoIncome ?? 0,
    poiExploitIncome: state.lastCycle?.poiExploitIncome ?? 0,
    questGrant: state.lastCycle?.questGrant ?? 0,
    wageScout: state.lastCycle?.wageScout ?? 0,
    wageBuilder: state.lastCycle?.wageBuilder ?? 0,
    wageEnvoy: state.lastCycle?.wageEnvoy ?? 0,
    sanctuaryUpkeep: state.lastCycle?.sanctuaryUpkeep ?? 0,
    degradedPenalty: state.lastCycle?.degradedPenalty ?? 0,
    upkeepDiscount: state.lastCycle?.upkeepDiscount ?? 0,
    bioMultiplier: state.lastCycle?.bioMultiplier ?? 0.5 + (state.biodiversity ?? 0) / 100,
  }
  state.pendingGrant = state.pendingGrant ?? 0
  state.lastOneTimeSpend = state.lastOneTimeSpend ?? 0
  state.lastOneTimeGain = state.lastOneTimeGain ?? 0
  state.starterPaid = state.starterPaid ?? {
    survey: state.tiles.some((tile) => tile.surveyed),
    build: state.buildings.some((building) => building.kind === 'logging_camp' || building.kind === 'sawmill'),
    village: (state.village?.training ?? 0) > 0,
  }
  if (!Array.isArray(state.discoveries)) state.discoveries = []
  if (!Array.isArray(state.alerts)) state.alerts = []
  state.discoveries = state.discoveries.map((id) => migratePoiKind(id) ?? id) as SimState['discoveries']
  state.pois = Array.isArray(state.pois) ? state.pois : []
  state.islandEvent = state.islandEvent ?? null
  state.eventCooldown = state.eventCooldown ?? 8
  state.diplomatMediated = Boolean(state.diplomatMediated)
  state.season = state.season === 'rainy' || state.season === 'cyclone' ? state.season : 'dry'
  state.seasonCycles = state.seasonCycles ?? 0
  state.quests = Array.isArray(state.quests) ? state.quests : []
  state.questsCompleted = state.questsCompleted ?? state.quests.filter((quest) => quest.done).length
  state.bonuses = {
    batFood: state.bonuses?.batFood ?? 0,
    surveyScale: state.bonuses?.surveyScale ?? 1,
    fishingBonus: state.bonuses?.fishingBonus ?? 0,
    foodYieldScale: state.bonuses?.foodYieldScale ?? 1,
    upkeepDiscount: state.bonuses?.upkeepDiscount ?? 0,
  }
  if (state.pois.length === 0) state.pois = poisFromTiles(state, incomingVersion)
  if (incomingVersion < 5) {
    for (const tile of state.tiles) tile.explored = true
  } else {
    refreshBuildingVision(state)
  }
  for (const poi of state.pois) {
    const tile = state.tiles[poi.y * width + poi.x]
    if (!tile) continue
    poi.kind = migratePoiKind(poi.kind) ?? poi.kind
    if (tile.explored && poi.phase === 'hidden') poi.phase = 'discovered'
    tile.discovered = poi.phase !== 'hidden'
    tile.feature = poi.kind
    tile.featureHealth = poi.health
    if (poi.phase !== 'hidden') state.quests = unlockQuest(state.quests, poi.kind, poi.id)
  }
  state.width = width
  state.height = height
  state.version = SAVE_VERSION
  return state
}

function poisFromTiles(state: SimState, version: number): PoiRecord[] {
  const pois: PoiRecord[] = []
  for (const tile of state.tiles) {
    const kind = migratePoiKind(tile.feature)
    if (!kind) continue
    tile.feature = kind
    const revealed = version < 5 ? Boolean(tile.discovered) || tile.feature === 'coral_reef' || tile.feature === 'turtle_beach' || tile.feature === 'fishing_bank' : tile.explored && tile.discovered
    pois.push({
      id: `poi-${kind}-${tile.x}-${tile.y}`,
      kind,
      x: tile.x,
      y: tile.y,
      phase: revealed ? 'discovered' : 'hidden',
      pressure: 0,
      health: tile.featureHealth || 80,
      intel: false,
    })
    tile.discovered = revealed
  }
  return pois
}

function migrateTile(tile: Tile, version: number): void {
  tile.explored = version < 5 ? true : Boolean(tile.explored)
  tile.biome = tile.biome ?? biomeFromKind(tile)
  tile.deposit = tile.deposit ?? (tile.timber > 0 ? 'timber' : null)
  tile.depositAmount = tile.depositAmount ?? (tile.deposit === 'timber' ? tile.timber : 0)
  tile.surveyed = tile.surveyed ?? false
  tile.hiddenSite = tile.hiddenSite ?? null
  tile.discovered = Boolean(tile.discovered)
  tile.feature = migratePoiKind(tile.feature)
  tile.featureHealth = tile.featureHealth ?? (tile.feature ? 80 : 0)
}

function migrateBuilding(building: Building): void {
  building.mode = building.mode ?? 'internal'
  building.villageStyle = building.villageStyle ?? (building.kind === 'village' ? villageStyleFor(building.id) : null)
  building.stallReason = building.stallReason ?? null
}

function migrateAgent(agent: Agent): void {
  const role = (agent.role ?? 'scout') as AgentRole
  agent.role = role
  agent.catalogId = agent.catalogId ?? defaultCatalog(role)
  agent.name = agent.name ?? defaultName(role)
  agent.skills = agent.skills ?? defaultSkills(role)
  agent.upkeep = wageFor(agent.skills)
  agent.path = agent.path ?? []
  agent.tasks = agent.tasks ?? []
}

function biomeFromKind(tile: Tile): Biome {
  if (tile.kind === 'sand' || tile.kind === 'ocean') return 'beach'
  if (tile.kind === 'rock' || tile.elevation >= 3) return 'montane'
  if (tile.kind === 'jungle' || tile.kind === 'forest') return 'dipterocarp'
  if (tile.kind === 'river') return 'mangrove'
  return 'grass'
}

function villageStyleFor(id: string): VillageStyle {
  if (id.endsWith('2')) return 'fish'
  if (id.endsWith('3')) return 'farm'
  return 'coastal'
}

function defaultCatalog(role: AgentRole): string {
  if (role === 'builder') return 'bob-moon'
  if (role === 'envoy') return 'billy-tell'
  return 'rick-groves'
}

function defaultName(role: AgentRole): string {
  if (role === 'builder') return 'Bob Moon'
  if (role === 'envoy') return 'Billy Tell'
  return 'Rick Groves'
}

function defaultSkills(role: AgentRole): Agent['skills'] {
  if (role === 'builder') return { industrial: 50, construction: 50 }
  if (role === 'envoy') return { negotiation: 50, localCulture: 50 }
  return { exploration: 50, flora: 50 }
}

function inferSquareSize(tileCount: number): number {
  const size = Math.round(Math.sqrt(tileCount))
  return size * size === tileCount ? size : 0
}
