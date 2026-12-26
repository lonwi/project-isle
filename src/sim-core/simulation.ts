import { GAME_CONFIG } from '../config.ts'
import {
  BUILD_COST,
  CYCLE_TICKS,
  EXPORT_PRICE,
  HIRE_COST,
  LABOR_POP,
  MAX_QUEUE,
  MAX_STAFF,
  MIN_STAFF,
  MISSION_STIPEND,
  MOVE_TICKS,
  SAVE_VERSION,
  START,
  STARTER_BONUS,
  TASK_TICKS,
  TICK_MS,
  TRAIN_GAIN,
  UPKEEP,
} from './constants.ts'
import { eventChance, islandPressure, reactionWindow } from './events.ts'
import { unlockQuest } from './quests.ts'
import {
  seasonEcoScale,
  seasonFoodScale,
  seasonRegenScale,
  seasonRiskMultiplier,
  seasonWorkScale,
} from './seasons.ts'
import {
  BUILDING_VISION,
  ENGINEER_VISION,
  refreshBuildingVision,
  revealCluster,
  revealDisk,
  SCOUT_CLUSTER,
  visionRadius,
} from './fog.ts'
import { generateIsland, revealAround } from './mapgen.ts'
import {
  canChooseRegime,
  cyclePoiPressure,
  ecoTourismIncome,
  ECO_BASE,
  EXPLOIT_INCOME,
  happinessHit,
  HUMAN_POIS,
  poiAt,
  POI_RESTORE_COST,
  POI_SANCTUARY_UPKEEP,
  POI_SETUP,
  pressureOutputScale,
  regimeRoles,
} from './poi.ts'
import {
  canWalk,
  chebyshev,
  findPath,
  idx,
  isLand,
  isReachable,
  jungleBlockReason,
  profileFromAgent,
  reachableKeys,
  tileAt,
} from './pathfinding.ts'
import { catalogById, hasSkill, startingRoster, wageFor } from './roster.ts'
import { migrateState } from './save.ts'
import { mulberry32 } from './rng.ts'
import type {
  Agent,
  AlertKind,
  Building,
  BuildingKind,
  CommandResult,
  CrisisChoice,
  DispatchRequest,
  EligibleTile,
  EventResponse,
  IslandEventKind,
  PoiRecord,
  PoiRegime,
  Priority,
  ResourceBreakdown,
  SimState,
  Speed,
  StatId,
  TaskKind,
  Tile,
  WarehouseMode,
} from './types.ts'

const BUILDABLE: BuildingKind[] = [
  'logging_camp',
  'eco_lodge',
  'ranger_station',
  'road',
  'sawmill',
  'warehouse',
  'coal_mine',
  'gold_mine',
]

export class Simulation {
  private state: SimState
  private rng: () => number

  constructor(seed: number = GAME_CONFIG.startingSeed, size: number = GAME_CONFIG.mapWidth) {
    this.rng = mulberry32(seed ^ 0x9e3779b9)
    this.state = createInitialState(seed, size)
  }

  static fromState(state: SimState): Simulation {
    const sim = new Simulation(state.seed)
    sim.state = migrateState(structuredClone(state))
    sim.rng = mulberry32((state.seed + state.tick * 13) >>> 0)
    return sim
  }

  getState(): SimState {
    return this.state
  }

  snapshot(): SimState {
    return structuredClone(this.state)
  }

  setSpeed(speed: Speed): void {
    this.state.speed = speed
  }

  togglePause(): void {
    this.state.speed = this.state.speed === 0 ? 1 : 0
  }

  continueFreeForm(): void {
    this.state.freeForm = true
  }

  advance(dtMs: number): void {
    if (this.state.speed === 0) return
    this.state.accMs += dtMs * this.state.speed
    while (this.state.accMs >= TICK_MS) {
      this.state.accMs -= TICK_MS
      this.tick()
    }
  }

  tick(): void {
    if (this.state.speed === 0) return
    this.state.tick += 1
    this.refreshVision()
    this.stepAgents()
    this.state.cycleProgress += 1
    if (this.state.cycleProgress >= CYCLE_TICKS) {
      this.state.cycleProgress = 0
      this.runCycle()
    }
    this.refreshAggregates()
    this.checkMission()
  }

  dispatch(req: DispatchRequest): CommandResult {
    const agent = this.state.agents.find((a) => a.id === req.agentId)
    if (!agent) return { ok: false, reason: 'err.no_agent' }
    const tile = tileAt(this.state.tiles, req.x, req.y)
    if (!tile) return { ok: false, reason: 'err.bad_tile' }
    if (agent.tasks.some((task) => task.kind === req.kind && task.x === req.x && task.y === req.y && task.buildingKind === req.buildingKind)) {
      return { ok: true }
    }
    if (agent.tasks.length >= MAX_QUEUE) return { ok: false, reason: 'err.queue_full' }
    const check = this.validateTask(agent, req, tile)
    if (!check.ok) return check
    if (req.kind === 'build' && req.buildingKind) {
      const cost = BUILD_COST[req.buildingKind as keyof typeof BUILD_COST]
      if (!cost) return { ok: false, reason: 'err.bad_build' }
      if (this.state.emu < cost.emu || this.state.timber < cost.timber) {
        return { ok: false, reason: 'err.cannot_afford' }
      }
      this.state.emu -= cost.emu
      this.noteOneTimeSpend(cost.emu)
      this.state.timber -= cost.timber
    }
    if (req.kind === 'upgrade') {
      if (this.state.emu < 50 || this.state.timber < 4) return { ok: false, reason: 'err.cannot_afford' }
      this.state.emu -= 50
      this.noteOneTimeSpend(50)
      this.state.timber -= 4
    }
    agent.tasks.push({
      id: this.nextId('task'),
      kind: req.kind,
      x: req.x,
      y: req.y,
      buildingKind: req.buildingKind,
      regime: req.regime,
    })
    if (agent.tasks.length === 1) this.beginTask(agent)
    return { ok: true }
  }

  cancelTasks(agentId: string): CommandResult {
    const agent = this.state.agents.find((a) => a.id === agentId)
    if (!agent) return { ok: false, reason: 'err.no_agent' }
    for (const task of agent.tasks) {
      if (task.kind === 'build' && task.buildingKind) {
        const cost = BUILD_COST[task.buildingKind as keyof typeof BUILD_COST]
        if (cost) {
          this.state.emu += cost.emu
          this.state.timber += cost.timber
        }
      }
      if (task.kind === 'upgrade') {
        this.state.emu += 50
        this.state.timber += 4
      }
    }
    agent.tasks = []
    agent.path = []
    agent.progress = 0
    agent.progressMax = 0
    agent.moving = false
    return { ok: true }
  }

  setPriority(buildingId: string, priority: Priority): CommandResult {
    const building = this.state.buildings.find((b) => b.id === buildingId)
    if (!building) return { ok: false, reason: 'err.no_building' }
    building.priority = priority
    return { ok: true }
  }

  setBuildingActive(buildingId: string, active: boolean): CommandResult {
    const building = this.state.buildings.find((b) => b.id === buildingId)
    if (!building) return { ok: false, reason: 'err.no_building' }
    if (building.kind === 'hq' || building.kind === 'village') return { ok: false, reason: 'err.locked' }
    building.active = active
    return { ok: true }
  }

  resolveCrisis(choice: CrisisChoice): CommandResult {
    if (!this.state.crisis) return { ok: false, reason: 'err.no_crisis' }
    const village = this.state.village
    if (choice === 'social') {
      if (this.state.emu < 60) return { ok: false, reason: 'err.cannot_afford' }
      this.state.emu -= 60
      this.noteOneTimeSpend(60)
      village.trust = clamp(village.trust + 18, 0, 100)
      village.happiness = clamp(village.happiness + 10, 0, 100)
      this.state.worldOpinion = clamp(this.state.worldOpinion + 6, 0, 100)
    } else if (choice === 'intervene') {
      const envoy = this.state.agents.find((a) => a.role === 'envoy')
      const success = Boolean(envoy) && this.rng() > 0.32
      if (success) {
        village.trust = clamp(village.trust + 14, 0, 100)
        this.state.worldOpinion = clamp(this.state.worldOpinion + 3, 0, 100)
      } else {
        village.trust = clamp(village.trust - 8, 0, 100)
        this.pushAlert('trust_low')
      }
    } else {
      this.state.emu += 90
      this.noteOneTimeGain(90)
      village.trust = clamp(village.trust - 12, 0, 100)
      this.state.worldOpinion = clamp(this.state.worldOpinion - 15, 0, 100)
      village.prosperity = clamp(village.prosperity + 6, 0, 100)
    }
    this.state.crisis = null
    this.state.crisisCooldown = 10
    this.refreshAggregates()
    return { ok: true }
  }

  getEligibleTiles(agentId: string): EligibleTile[] {
    const agent = this.state.agents.find((a) => a.id === agentId)
    if (!agent) return []
    const mover = profileFromAgent(agent)
    const reachable = reachableKeys(this.state.tiles, this.state.buildings, mover, agent)
    const buildings = this.buildingIndex()
    const out: EligibleTile[] = []
    for (const tile of this.state.tiles) {
      const actions = this.actionsFor(agent, tile, buildings)
      if (actions.length === 0) continue
      const canReach = isReachable(reachable, tile.x, tile.y)
      out.push({
        x: tile.x,
        y: tile.y,
        actions,
        reachable: canReach,
        blockedReason: canReach ? null : jungleBlockReason(this.state.tiles, this.state.buildings, mover, tile.x, tile.y),
      })
    }
    return out
  }

  etaTicks(agentId: string): number {
    const agent = this.state.agents.find((a) => a.id === agentId)
    if (!agent || agent.tasks.length === 0) return 0
    let eta = 0
    if (agent.moving) eta += agent.path.length * MOVE_TICKS
    eta += Math.max(0, agent.progressMax - agent.progress)
    for (let i = 1; i < agent.tasks.length; i++) {
      eta += TASK_TICKS[agent.tasks[i].kind] + 8
    }
    return eta
  }

  private beginTask(agent: Agent): void {
    const task = agent.tasks[0]
    if (!task) {
      agent.progress = 0
      agent.progressMax = 0
      agent.moving = false
      agent.path = []
      return
    }
    const path = findPath(this.state.tiles, this.state.buildings, profileFromAgent(agent), agent, task)
    if (!path) {
      this.pushAlert('site_stall', task.x, task.y)
      agent.tasks.shift()
      this.beginTask(agent)
      return
    }
    agent.path = path
    agent.moving = path.length > 0
    agent.progress = 0
    agent.progressMax = this.taskDuration(task.kind, task.x, task.y)
  }

  private stepAgents(): void {
    for (const agent of this.state.agents) {
      const task = agent.tasks[0]
      if (!task) continue
      if (agent.moving) {
        agent.progress += 1
        if (agent.progress >= MOVE_TICKS) {
          agent.progress = 0
          const next = agent.path.shift()
          if (next) {
            agent.x = next.x
            agent.y = next.y
            this.revealAgentVision(agent)
          }
          if (agent.path.length === 0) {
            agent.moving = false
            agent.progress = 0
            agent.progressMax = this.taskDuration(task.kind, task.x, task.y)
          }
        }
        continue
      }
      agent.progress += 1
      if (agent.progress >= agent.progressMax) {
        this.completeTask(agent, task.kind, task.x, task.y, task.buildingKind, task.regime)
        agent.tasks.shift()
        this.beginTask(agent)
      }
    }
  }

  private completeTask(
    agent: Agent,
    kind: TaskKind,
    x: number,
    y: number,
    buildingKind?: BuildingKind,
    regime?: PoiRegime,
  ): void {
    const tile = tileAt(this.state.tiles, x, y)
    if (!tile) return
    if (kind === 'explore') {
      this.revealScoutCluster(x, y)
      revealAround(this.state.tiles, x, y, 3)
      this.discoverRevealed()
      tile.explored = true
    } else if (kind === 'survey') {
      tile.forestHealth = clamp(tile.forestHealth + 4, 0, 100)
      tile.biodiversity = clamp(tile.biodiversity + 6, 0, 100)
      this.revealScoutCluster(x, y)
      this.revealDeposits(x, y, 2)
      this.discoverRevealed()
      const found = this.surveyFindings(x, y)
      tile.surveyed = true
      this.pushAlert('survey', x, y, undefined, found)
      this.payStarterBonus('survey')
      this.noteQuestAction(agent, 'survey', x, y)
    } else if (kind === 'reforest') {
      if (tile.kind === 'clearing' || tile.kind === 'grass') tile.kind = 'forest'
      tile.forestHealth = clamp(tile.forestHealth + 22, 0, 100)
      tile.biodiversity = clamp(tile.biodiversity + 14, 0, 100)
      tile.pollution = clamp(tile.pollution - 12, 0, 100)
      if (tile.timberMax === 0 && tile.kind === 'forest') {
        tile.timberMax = 16
        tile.timber = 8
      }
    } else if (kind === 'build' && buildingKind) {
      this.state.buildings.push({
        id: this.nextId(buildingKind),
        kind: buildingKind,
        x,
        y,
        level: 1,
        priority: 'normal',
        active: true,
        stalled: false,
        stallReason: null,
        mode: 'internal',
        villageStyle: null,
      })
      if (buildingKind === 'road' && tile.kind === 'jungle') tile.explored = true
      revealDisk(this.state.tiles, x, y, BUILDING_VISION)
      this.discoverRevealed()
      this.pushAlert('build_complete', x, y)
      if (buildingKind === 'logging_camp' || buildingKind === 'sawmill') this.payStarterBonus('build')
    } else if (kind === 'upgrade') {
      const building = this.state.buildings.find((b) => b.x === x && b.y === y && b.kind !== 'road')
      if (building) building.level += 1
      this.pushAlert('build_complete', x, y)
    } else if (kind === 'train_village') {
      this.state.village.training = Math.min(4, this.state.village.training + 1)
      this.state.village.trust = clamp(this.state.village.trust + 4, 0, 100)
      this.state.village.food = clamp(this.state.village.food + 8, 0, 180)
      this.state.village.efficiency = clamp(this.state.village.efficiency + 6, 0, 100)
      this.state.village.population = Math.min(220, this.state.village.population + 8)
      this.unlockLabor()
      this.payStarterBonus('village')
      this.shareVillageIntel()
      this.state.diplomatMediated = true
    } else if (kind === 'build_trust') {
      this.state.village.trust = clamp(this.state.village.trust + 9, 0, 100)
      this.state.village.happiness = clamp(this.state.village.happiness + 6, 0, 100)
      this.shareVillageIntel()
      this.state.diplomatMediated = true
    } else if (kind === 'manage_poi' && regime) {
      this.applyPoiRegime(x, y, regime)
      this.noteQuestAction(agent, 'manage_poi', x, y, regime)
    } else if (kind === 'restore_poi') {
      this.finishRestore(x, y)
      this.noteQuestAction(agent, 'restore_poi', x, y)
    } else if (kind === 'negotiate_grant') {
      if (this.state.grantCooldown <= 0 && this.state.village.trust >= 50 && this.state.biodiversity >= 55) {
        const grant = 70 + this.state.village.training * 8
        this.state.emu += grant
        this.state.pendingGrant += grant
        this.state.lastCycle.grant = grant
        this.state.grantCooldown = 8
        this.state.worldOpinion = clamp(this.state.worldOpinion + 2, 0, 100)
        this.pushAlert('grant')
      }
    } else if (kind === 'resolve_crisis') {
      if (this.state.crisis) this.resolveCrisis('intervene')
    }
    void agent
  }

  private runCycle(): void {
    const stats = {
      income: 0,
      upkeep: 0,
      timberHarvested: 0,
      lodgeIncome: 0,
      grant: this.state.pendingGrant,
      exportIncome: 0,
      sawmillPlanks: 0,
      mineOutput: 0,
      stipend: MISSION_STIPEND,
      wages: 0,
      hqUpkeep: 0,
      buildingUpkeep: 0,
      poiIncome: 0,
      sawmillIncome: 0,
      mineIncome: 0,
      poiEcoIncome: 0,
      poiExploitIncome: 0,
      questGrant: 0,
      wageScout: 0,
      wageBuilder: 0,
      wageEnvoy: 0,
      sanctuaryUpkeep: 0,
      degradedPenalty: 0,
      upkeepDiscount: 0,
      bioMultiplier: 0.5 + this.state.biodiversity / 100,
    }
    this.state.pendingGrant = 0
    this.state.emu += MISSION_STIPEND
    stats.income += MISSION_STIPEND
    if (this.state.grantCooldown > 0) this.state.grantCooldown -= 1
    if (this.state.crisisCooldown > 0) this.state.crisisCooldown -= 1

    this.flowResources()

    for (const agent of this.state.agents) {
      stats.wages += agent.upkeep
      stats.upkeep += agent.upkeep
      if (agent.role === 'scout') stats.wageScout += agent.upkeep
      else if (agent.role === 'builder') stats.wageBuilder += agent.upkeep
      else stats.wageEnvoy += agent.upkeep
    }

    const camps = this.sortedBuildings('logging_camp')
    let laborLeft = this.state.village.labor
    this.state.village.laborUsed = 0

    for (const camp of camps) {
      if (!camp.active) {
        camp.stalled = false
        camp.stallReason = null
        continue
      }
      const groves = this.nearbyGroves(camp.x, camp.y, 3)
      const remaining = groves.reduce((s, t) => s + t.timber, 0)
      const maxTimber = groves.reduce((s, t) => s + t.timberMax, 0)
      if (maxTimber > 0 && remaining / maxTimber <= 0.25 && remaining > 0) {
        this.pushAlert('timber_low', camp.x, camp.y, camp.id)
      }
      if (remaining <= 0) {
        camp.active = false
        camp.stalled = true
        camp.stallReason = 'timber_depleted'
        this.pushAlert('timber_depleted', camp.x, camp.y, camp.id)
        continue
      }
      const laborNeed = camp.priority === 'low' ? 2 : 3
      if (laborLeft < laborNeed && camp.priority === 'low') {
        camp.stalled = true
        camp.stallReason = 'labor'
        this.pushAlert('bottleneck', camp.x, camp.y, camp.id)
        continue
      }
      const used = Math.min(laborLeft, laborNeed)
      laborLeft -= used
      this.state.village.laborUsed += used
      const upkeep = UPKEEP.logging_camp
      if (this.state.emu < upkeep) {
        camp.stalled = true
        camp.stallReason = 'funds'
        this.pushAlert('funds_low', camp.x, camp.y, camp.id)
        continue
      }
      this.state.emu -= upkeep
      stats.upkeep += upkeep
      stats.buildingUpkeep += upkeep
      const harvest = Math.min(3 + camp.level, remaining)
      this.harvest(groves, harvest)
      this.state.timber += harvest
      this.state.stock.timber = this.state.timber
      stats.timberHarvested += harvest
      this.degradeAround(camp.x, camp.y, 2, 3 + camp.level, 2, 4)
      this.revealDiscoveries(camp.x, camp.y, 2)
      camp.stalled = false
      camp.stallReason = null
    }

    for (const lodge of this.sortedBuildings('eco_lodge')) {
      if (!lodge.active) continue
      const upkeep = UPKEEP.eco_lodge
      if (this.state.emu < upkeep) {
        lodge.stalled = true
        lodge.stallReason = 'funds'
        this.pushAlert('funds_low', lodge.x, lodge.y, lodge.id)
        continue
      }
      if (this.state.village.food < 2 && lodge.priority !== 'high') {
        lodge.stalled = true
        lodge.stallReason = 'food'
        this.pushAlert('bottleneck', lodge.x, lodge.y, lodge.id)
        continue
      }
      this.state.emu -= upkeep
      stats.upkeep += upkeep
      stats.buildingUpkeep += upkeep
      this.state.village.food = Math.max(0, this.state.village.food - 2)
      const local = this.localEcology(lodge.x, lodge.y, 3)
      const income = Math.round((6 + local.health * 0.08 + local.bio * 0.1) * (1 + (lodge.level - 1) * 0.25))
      this.state.emu += income
      stats.income += income
      stats.lodgeIncome += income
      lodge.stalled = false
      lodge.stallReason = null
    }

    for (const ranger of this.sortedBuildings('ranger_station')) {
      if (!ranger.active) continue
      const upkeep = UPKEEP.ranger_station
      if (this.state.emu < upkeep) {
        ranger.stalled = true
        ranger.stallReason = 'funds'
        continue
      }
      this.state.emu -= upkeep
      stats.upkeep += upkeep
      stats.buildingUpkeep += upkeep
      this.restoreAround(ranger.x, ranger.y, 3, 4 + ranger.level, 3, 5)
      ranger.stalled = false
      ranger.stallReason = null
    }

    this.runIndustry(stats)
    this.runPois(stats)

    const hqUpkeep = UPKEEP.hq
    if (this.state.emu >= hqUpkeep) {
      this.state.emu -= hqUpkeep
      stats.upkeep += hqUpkeep
      stats.hqUpkeep += hqUpkeep
    }

    const agentUpkeep = this.state.agents.reduce((s, a) => s + a.upkeep, 0)
    if (this.state.emu >= agentUpkeep) {
      this.state.emu -= agentUpkeep
    } else {
      this.state.emu = 0
      this.pushAlert('funds_low')
    }

    this.updateVillage()
    this.naturalEcology()
    this.maybeCrisis()
    this.tickIslandEvent()
    this.tickQuests(stats)
    this.advanceSeason()
    const discount = this.state.bonuses.upkeepDiscount
    if (discount > 0) {
      this.state.emu += discount
      stats.upkeep = Math.max(0, stats.upkeep - discount)
      stats.upkeepDiscount = discount
    }
    stats.bioMultiplier = 0.5 + this.state.biodiversity / 100
    this.state.lastCycle = stats
    this.state.emu = Math.max(0, Math.round(this.state.emu))
  }

  private flowResources(): void {
    const village = this.state.village
    const foodGain = Math.round((5 + village.training * 3 + this.villages().length * 2 + this.fisheryFoodBonus() + this.state.bonuses.batFood) * seasonFoodScale(this.state.season) * this.state.bonuses.foodYieldScale)
    village.food = clamp(village.food + foodGain + Math.round(village.efficiency / 25), 0, 180)
    village.foodNeed = 5 + this.state.buildings.filter((b) => b.kind === 'eco_lodge' && b.active).length * 2

    const timberNeed = Math.max(1, this.villages().length)
    if (this.state.timber >= timberNeed) {
      this.state.timber -= timberNeed
      village.prosperity = clamp(village.prosperity + 2, 0, 100)
    } else {
      village.prosperity = clamp(village.prosperity - 1, 0, 100)
      this.pushAlert('bottleneck')
    }

    if (village.food < village.foodNeed) {
      this.pushAlert('bottleneck')
    }
  }

  private updateVillage(): void {
    const v = this.state.village
    if (v.food >= v.foodNeed) {
      v.population = Math.min(220, v.population + 1 + v.training)
    } else {
      v.population = Math.max(80, v.population - 1)
    }
    this.unlockLabor()
    v.labor = 6 + v.training * 3 + this.villages().length * 3 + v.unskilledLabor
    v.happiness = clamp(Math.round((v.trust + v.prosperity + Math.min(100, v.food) + v.efficiency) / 4), 0, 100)
    if (v.food >= v.foodNeed + 12) v.happiness = clamp(v.happiness + 1, 0, 100)
    if (v.food < v.foodNeed) v.happiness = clamp(v.happiness - 2, 0, 100)

    if (v.laborUsed > v.labor) {
      v.trust = clamp(v.trust - 5, 0, 100)
      this.pushAlert('labor_strain')
    } else if (v.laborUsed > v.labor * 0.75) {
      v.trust = clamp(v.trust - 1, 0, 100)
    }

    for (const village of this.villages()) {
      const local = this.localEcology(village.x, village.y, 3)
      if (local.pollution > 18) {
        v.trust = clamp(v.trust - 4, 0, 100)
        this.pushAlert('pollution', village.x, village.y)
      }
    }

    if (v.food < v.foodNeed) v.trust = clamp(v.trust - 2, 0, 100)
    if (v.trust < 40) this.pushAlert('trust_low')
  }

  private maybeCrisis(): void {
    if (this.state.crisis || this.state.crisisCooldown > 0) return
    const v = this.state.village
    const pollution = this.villages().reduce((max, village) => Math.max(max, this.localEcology(village.x, village.y, 3).pollution), 0)
    if (v.trust > 36 && pollution < 28) return
    const kinds = ['illicit_logging', 'unrest', 'cartel'] as const
    const kind = kinds[Math.floor(this.rng() * kinds.length)]
    this.state.crisis = { kind, tick: this.state.tick }
    this.pushAlert('crisis')
  }

  private naturalEcology(): void {
    for (const tile of this.state.tiles) {
      if (!isLand(tile.kind)) continue
      if (tile.pollution > 0) tile.pollution = clamp(tile.pollution - 0.4, 0, 100)
      if (tile.kind === 'forest' || tile.kind === 'jungle') {
        const regen = seasonRegenScale(this.state.season)
        tile.forestHealth = clamp(tile.forestHealth + 0.25 * regen, 0, 100)
        if (tile.pollution < 10) tile.biodiversity = clamp(tile.biodiversity + 0.15 * regen, 0, 100)
      }
    }
    this.updateLandmarks()
  }

  private harvest(groves: Tile[], amount: number): void {
    let left = amount
    const ordered = [...groves].sort((a, b) => b.timber - a.timber)
    for (const grove of ordered) {
      if (left <= 0) break
      const take = Math.min(grove.timber, left)
      grove.timber -= take
      left -= take
      grove.forestHealth = clamp(grove.forestHealth - 4, 0, 100)
      if (grove.hiddenSite && !grove.discovered) this.discoverSite(grove)
    }
  }

  private nearbyGroves(x: number, y: number, radius: number): Tile[] {
    return this.state.tiles.filter(
      (t) => t.timber > 0 && chebyshev(t, { x, y }) <= radius,
    )
  }

  private degradeAround(
    x: number,
    y: number,
    radius: number,
    health: number,
    bio: number,
    pollution: number,
  ): void {
    for (const tile of this.state.tiles) {
      if (chebyshev(tile, { x, y }) > radius) continue
      if (!isLand(tile.kind)) continue
      tile.forestHealth = clamp(tile.forestHealth - health, 0, 100)
      tile.biodiversity = clamp(tile.biodiversity - bio, 0, 100)
      tile.pollution = clamp(tile.pollution + pollution, 0, 100)
    }
  }

  private restoreAround(
    x: number,
    y: number,
    radius: number,
    health: number,
    bio: number,
    pollution: number,
  ): void {
    for (const tile of this.state.tiles) {
      if (chebyshev(tile, { x, y }) > radius) continue
      if (!isLand(tile.kind)) continue
      tile.forestHealth = clamp(tile.forestHealth + health, 0, 100)
      tile.biodiversity = clamp(tile.biodiversity + bio, 0, 100)
      tile.pollution = clamp(tile.pollution - pollution, 0, 100)
    }
  }

  private localEcology(x: number, y: number, radius: number): { health: number; bio: number; pollution: number } {
    let health = 0
    let bio = 0
    let pollution = 0
    let n = 0
    for (const tile of this.state.tiles) {
      if (chebyshev(tile, { x, y }) > radius) continue
      if (!isLand(tile.kind)) continue
      health += tile.forestHealth
      bio += tile.biodiversity
      pollution += tile.pollution
      n++
    }
    if (n === 0) return { health: 0, bio: 0, pollution: 0 }
    return { health: health / n, bio: bio / n, pollution: pollution / n }
  }

  private refreshAggregates(): void {
    let health = 0
    let bio = 0
    let n = 0
    for (const tile of this.state.tiles) {
      if (!isLand(tile.kind)) continue
      health += tile.forestHealth
      bio += tile.biodiversity
      n++
    }
    this.state.forestHealth = n ? Math.round(health / n) : 0
    const landmark = this.landmarkBiodiversity()
    this.state.biodiversity = n ? clamp(Math.round(bio / n + landmark), 0, 100) : 0
  }

  private checkMission(): void {
    if (this.state.missionWon) return
    const m = GAME_CONFIG.mission
    const pillars =
      this.state.emu >= m.emu &&
      this.state.biodiversity >= m.biodiversity &&
      this.state.village.trust >= m.trust
    if (pillars || this.state.sanctuaryFound) {
      this.state.missionWon = true
      this.pushAlert('mission_won')
    }
  }

  private validateTask(agent: Agent, req: DispatchRequest, tile: Tile): CommandResult {
    const actions = this.actionsFor(agent, tile)
    const poiTask = req.kind === 'manage_poi' || req.kind === 'restore_poi'
    if (!poiTask && !actions.includes(req.kind)) return { ok: false, reason: 'err.ineligible' }
    if (poiTask) {
      const poi = poiAt(this.state, tile.x, tile.y)
      if (!poi || poi.phase === 'hidden') return { ok: false, reason: 'err.poi_hidden' }
      if (req.kind === 'restore_poi' && poi.phase !== 'degraded') return { ok: false, reason: 'err.ineligible' }
      if (req.kind === 'manage_poi' && !canChooseRegime(poi.phase)) return { ok: false, reason: 'err.ineligible' }
    }
    if (req.kind === 'build') {
      if (!req.buildingKind || !BUILDABLE.includes(req.buildingKind)) {
        return { ok: false, reason: 'err.bad_build' }
      }
    }
    const mover = profileFromAgent(agent)
    const path = findPath(this.state.tiles, this.state.buildings, mover, agent, tile)
    if (!path) {
      const blocked = jungleBlockReason(this.state.tiles, this.state.buildings, mover, tile.x, tile.y)
      return { ok: false, reason: blocked ?? 'err.unreachable' }
    }
    return { ok: true }
  }

  private buildingIndex(): Map<string, Building> {
    const index = new Map<string, Building>()
    for (const building of this.state.buildings) {
      if (building.kind === 'road') continue
      index.set(`${building.x},${building.y}`, building)
    }
    return index
  }

  private actionsFor(agent: Agent, tile: Tile, buildings = this.buildingIndex()): TaskKind[] {
    const building = buildings.get(`${tile.x},${tile.y}`)
    const actions: TaskKind[] = []
    if (this.canScout(agent)) {
      if (tile.kind === 'jungle' || !tile.explored || (tile.hiddenSite && !tile.discovered) || (tile.feature && !tile.discovered) || tile.kind === 'clearing') {
        actions.push('explore')
      }
      if (tile.kind === 'forest' || tile.kind === 'jungle' || tile.kind === 'grass' || tile.kind === 'clearing' || tile.kind === 'rock' || !tile.explored || (tile.feature && !tile.discovered)) {
        actions.push('survey')
      }
      if (isReforestEligible(tile)) {
        actions.push('reforest')
      }
    }
    if (this.canBuild(agent)) {
      const occupied = Boolean(building)
      const canPlace = BUILDABLE.some((kind) => this.canBuildOn(tile, kind))
      if (!occupied && canPlace) actions.push('build')
      if (building && building.kind !== 'village' && building.kind !== 'hq' && building.level < 3) actions.push('upgrade')
    }
    if (this.canEnvoy(agent)) {
      if (building?.kind === 'village' || this.nearAnyVillage(tile)) {
        actions.push('train_village', 'build_trust')
      }
      if (building?.kind === 'hq' || building?.kind === 'village') {
        actions.push('negotiate_grant')
      }
      if (this.state.crisis && (building?.kind === 'village' || this.nearAnyVillage(tile))) {
        actions.push('resolve_crisis')
      }
    }
    return actions
  }

  canBuildOn(tile: Tile, kind: BuildingKind): boolean {
    if (this.state.buildings.some((b) => b.x === tile.x && b.y === tile.y && b.kind !== 'road')) return false
    if (kind === 'road') {
      return tile.kind !== 'ocean'
    }
    if (tile.kind === 'ocean' || tile.kind === 'river' || tile.kind === 'jungle') return false
    if (kind === 'logging_camp') {
      if (tile.kind !== 'forest' && tile.kind !== 'clearing' && tile.kind !== 'grass') return false
      return this.nearbyGroves(tile.x, tile.y, 3).length > 0
    }
    if (kind === 'eco_lodge') return tile.kind === 'sand' || tile.kind === 'grass' || tile.kind === 'clearing' || tile.kind === 'forest'
    if (kind === 'ranger_station') return tile.kind === 'forest' || tile.kind === 'grass' || tile.kind === 'clearing'
    if (kind === 'sawmill' || kind === 'warehouse') {
      return tile.kind === 'grass' || tile.kind === 'clearing' || tile.kind === 'sand' || tile.kind === 'forest'
    }
    if (kind === 'coal_mine') return tile.deposit === 'coal' && tile.depositAmount > 0
    if (kind === 'gold_mine') return tile.deposit === 'gold' && tile.depositAmount > 0
    return false
  }

  buildPlacement(kind: BuildingKind, x: number, y: number): { valid: boolean; reason: string | null } {
    const tile = tileAt(this.state.tiles, x, y)
    if (!tile) return { valid: false, reason: 'err.bad_tile' }
    if (this.state.buildings.some((building) => building.x === x && building.y === y && building.kind !== 'road')) {
      return { valid: false, reason: 'build.reason.occupied' }
    }
    if (!this.canBuildOn(tile, kind)) {
      if (kind === 'coal_mine' || kind === 'gold_mine') return { valid: false, reason: 'build.reason.deposit' }
      if (kind === 'logging_camp') {
        const campTerrain = tile.kind === 'forest' || tile.kind === 'clearing' || tile.kind === 'grass'
        return { valid: false, reason: campTerrain ? 'build.reason.forest' : 'build.reason.terrain' }
      }
      return { valid: false, reason: 'build.reason.terrain' }
    }
    const cost = BUILD_COST[kind as keyof typeof BUILD_COST]
    if (cost && (this.state.emu < cost.emu || this.state.timber < cost.timber)) {
      return { valid: false, reason: 'build.reason.funds' }
    }
    const builder = this.state.agents.find((agent) => this.canBuild(agent))
    if (builder) {
      const mover = profileFromAgent(builder)
      if (!findPath(this.state.tiles, this.state.buildings, mover, builder, tile)) {
        return { valid: false, reason: 'err.unreachable' }
      }
    }
    return { valid: true, reason: null }
  }

  eligibleBuildTiles(kind: BuildingKind): EligibleTile[] {
    const builder = this.state.agents.find((a) => this.canBuild(a))
    if (!builder) return []
    const mover = profileFromAgent(builder)
    const reachable = reachableKeys(this.state.tiles, this.state.buildings, mover, builder)
    return this.state.tiles
      .filter((t) => this.canBuildOn(t, kind))
      .map((t) => ({
        x: t.x,
        y: t.y,
        actions: ['build'] as TaskKind[],
        reachable: isReachable(reachable, t.x, t.y),
        blockedReason: isReachable(reachable, t.x, t.y)
          ? null
          : jungleBlockReason(this.state.tiles, this.state.buildings, mover, t.x, t.y),
      }))
  }

  hireAgent(catalogId: string): CommandResult {
    if (this.state.agents.length >= MAX_STAFF) return { ok: false, reason: 'err.staff_full' }
    const entry = this.state.roster.find((item) => item.catalogId === catalogId)
    const catalog = catalogById(catalogId)
    if (!entry || !catalog || entry.hired) return { ok: false, reason: 'err.already_hired' }
    if (this.state.emu < HIRE_COST) return { ok: false, reason: 'err.cannot_afford' }
    const hq = this.state.buildings.find((b) => b.kind === 'hq')
    if (!hq) return { ok: false, reason: 'err.no_building' }
    this.state.emu -= HIRE_COST
    this.noteOneTimeSpend(HIRE_COST)
    entry.hired = true
    const agent = makeAgent(catalog.startId ?? `agent-${catalogId}`, catalogId, hq.x, hq.y)
    agent.skills = { ...entry.skills }
    agent.upkeep = wageFor(agent.skills)
    this.state.agents.push(agent)
    return { ok: true }
  }

  fireAgent(agentId: string): CommandResult {
    if (this.state.agents.length <= MIN_STAFF) return { ok: false, reason: 'err.staff_min' }
    const agent = this.state.agents.find((item) => item.id === agentId)
    if (!agent) return { ok: false, reason: 'err.no_agent' }
    if (agent.tasks.length > 0) return { ok: false, reason: 'err.agent_busy' }
    this.state.agents = this.state.agents.filter((item) => item.id !== agentId)
    const entry = this.state.roster.find((item) => item.catalogId === agent.catalogId)
    if (entry) entry.hired = false
    return { ok: true }
  }

  trainAgent(agentId: string): CommandResult {
    const trainee = this.state.agents.find((item) => item.id === agentId)
    const hq = this.state.buildings.find((b) => b.kind === 'hq')
    if (!trainee || !hq) return { ok: false, reason: 'err.no_agent' }
    if (trainee.x !== hq.x || trainee.y !== hq.y) return { ok: false, reason: 'err.not_at_hq' }
    if (trainee.tasks.length > 0) return { ok: false, reason: 'err.agent_busy' }
    const trainer = this.state.agents.find(
      (item) => hasSkill(item.skills, 'employment') && item.x === hq.x && item.y === hq.y && item.tasks.length === 0,
    )
    if (!trainer) return { ok: false, reason: 'err.need_employment' }
    if (this.state.emu < 20) return { ok: false, reason: 'err.cannot_afford' }
    this.state.emu -= 20
    this.noteOneTimeSpend(20)
    for (const skill of Object.keys(trainee.skills) as (keyof typeof trainee.skills)[]) {
      trainee.skills[skill] = Math.min(100, (trainee.skills[skill] ?? 50) + TRAIN_GAIN)
    }
    trainee.upkeep = wageFor(trainee.skills)
    const entry = this.state.roster.find((item) => item.catalogId === trainee.catalogId)
    if (entry) entry.skills = { ...trainee.skills }
    return { ok: true }
  }

  setWarehouseMode(buildingId: string, mode: WarehouseMode): CommandResult {
    const building = this.state.buildings.find((item) => item.id === buildingId)
    if (!building) return { ok: false, reason: 'err.no_building' }
    if (building.kind !== 'warehouse' && building.kind !== 'sawmill' && building.kind !== 'coal_mine' && building.kind !== 'gold_mine') {
      return { ok: false, reason: 'err.locked' }
    }
    building.mode = mode
    return { ok: true }
  }

  inspectMove(agentId: string, x: number, y: number): string | null {
    const agent = this.state.agents.find((item) => item.id === agentId)
    const tile = tileAt(this.state.tiles, x, y)
    if (!agent || !tile) return 'err.bad_tile'
    return jungleBlockReason(this.state.tiles, this.state.buildings, profileFromAgent(agent), x, y)
  }

  surveyFindings(x: number, y: number): string {
    const deposits: string[] = []
    const sites: string[] = []
    for (const tile of this.state.tiles) {
      if (chebyshev(tile, { x, y }) > 2) continue
      if (tile.deposit && !tile.surveyed && tile.deposit !== 'timber' && tile.depositAmount > 0) {
        deposits.push(`${tile.deposit}:${tile.x},${tile.y}`)
      }
      if (tile.hiddenSite && !tile.discovered && chebyshev(tile, { x, y }) <= 1) {
        sites.push(`${tile.hiddenSite}:${tile.x},${tile.y}`)
      }
      if (tile.feature && !tile.discovered && chebyshev(tile, { x, y }) <= 1) {
        sites.push(`${tile.feature}:${tile.x},${tile.y}`)
      }
    }
    if (deposits.length === 0 && sites.length === 0) return `empty:${x},${y}`
    return [...sites, ...deposits].join('|')
  }

  surveyPreview(x: number, y: number): { deposits: number; discoveries: number; biodiversity: number } {
    let deposits = 0
    let discoveries = 0
    for (const tile of this.state.tiles) {
      if (chebyshev(tile, { x, y }) > 2) continue
      if (tile.deposit && !tile.surveyed) deposits++
      if (tile.hiddenSite && !tile.discovered) discoveries++
      if (tile.feature && !tile.discovered) discoveries++
    }
    return { deposits, discoveries, biodiversity: 6 }
  }

  recurringBudgetDelta(): number {
    const cycle = this.state.lastCycle
    return cycle.income + cycle.grant - cycle.upkeep
  }

  private noteOneTimeSpend(amount: number): void {
    if (amount > 0) this.state.lastOneTimeSpend = amount
  }

  private noteOneTimeGain(amount: number): void {
    if (amount > 0) this.state.lastOneTimeGain = amount
  }

  private payStarterBonus(step: 'survey' | 'build' | 'village'): void {
    if (this.state.starterPaid[step]) return
    this.state.starterPaid[step] = true
    this.state.emu += STARTER_BONUS
    this.noteOneTimeGain(STARTER_BONUS)
  }

  resourceBreakdown(id: StatId): ResourceBreakdown {
    const cycle = this.state.lastCycle
    if (id === 'emu') {
      return {
        id,
        value: this.state.emu,
        sources: [
          { key: 'flow.stipend', amount: cycle.stipend },
          { key: 'flow.lodge', amount: cycle.lodgeIncome },
          { key: 'flow.sawmillIncome', amount: cycle.sawmillIncome },
          { key: 'flow.mineIncome', amount: cycle.mineIncome },
          { key: 'flow.export', amount: Math.max(0, cycle.exportIncome - cycle.sawmillIncome - cycle.mineIncome) },
          { key: 'flow.poiEco', amount: cycle.poiEcoIncome },
          { key: 'flow.poiExploit', amount: cycle.poiExploitIncome },
          { key: 'flow.grant', amount: cycle.grant },
          { key: 'flow.questGrant', amount: cycle.questGrant },
        ],
        drains: [
          { key: 'flow.wageScout', amount: cycle.wageScout },
          { key: 'flow.wageBuilder', amount: cycle.wageBuilder },
          { key: 'flow.wageEnvoy', amount: cycle.wageEnvoy },
          { key: 'flow.hq', amount: cycle.hqUpkeep },
          { key: 'flow.buildings', amount: cycle.buildingUpkeep },
          { key: 'flow.sanctuary', amount: cycle.sanctuaryUpkeep },
          { key: 'flow.degraded', amount: cycle.degradedPenalty },
          { key: 'flow.discount', amount: cycle.upkeepDiscount },
        ],
      }
    }
    if (id === 'timber') {
      return {
        id,
        value: this.state.timber,
        sources: [
          { key: 'flow.harvest', amount: cycle.timberHarvested },
          { key: 'flow.reforestTimber', amount: this.state.tiles.filter((tile) => tile.kind === 'forest' && tile.timber > 0).length > 0 ? 1 : 0 },
        ],
        drains: [
          { key: 'flow.villageTimber', amount: Math.max(1, this.villages().length) },
          { key: 'flow.sawmill', amount: cycle.sawmillPlanks },
          { key: 'flow.buildTimber', amount: this.state.buildings.filter((building) => building.kind !== 'hq' && building.kind !== 'village' && building.kind !== 'road').length },
        ],
      }
    }
    if (id === 'food') {
      const gain = 5 + this.state.village.training * 3 + this.villages().length * 2
      return {
        id,
        value: Math.round(this.state.village.food),
        sources: [
        { key: 'flow.villageFood', amount: Math.round(gain * seasonFoodScale(this.state.season)) },
        { key: 'flow.fishery', amount: this.fisheryFoodBonus() },
        { key: 'flow.batFood', amount: this.state.bonuses.batFood },
      ],
        drains: [{ key: 'flow.lodgeFood', amount: this.state.buildings.filter((b) => b.kind === 'eco_lodge' && b.active).length * 2 }],
      }
    }
    if (id === 'labor') {
      return {
        id,
        value: this.state.village.population,
        sources: [{ key: 'flow.popGrowth', amount: this.state.village.food >= this.state.village.foodNeed ? 1 + this.state.village.training : 0 }],
        drains: [{ key: 'flow.laborUsed', amount: this.state.village.laborUsed }],
      }
    }
    if (id === 'trust') {
      return {
        id,
        value: Math.round(this.state.village.trust),
        sources: [{ key: 'flow.trainTrust', amount: this.state.village.training > 0 ? 1 : 0 }],
        drains: [
          { key: 'flow.pollutionTrust', amount: this.state.village.trust < 50 ? 2 : 0 },
          { key: 'flow.foodTrust', amount: this.state.village.food < this.state.village.foodNeed ? 2 : 0 },
        ],
      }
    }
    return {
      id: 'biodiversity',
      value: this.state.biodiversity,
      sources: [
        { key: 'flow.ranger', amount: this.state.buildings.filter((b) => b.kind === 'ranger_station' && b.active).length * 3 },
        { key: 'flow.reforest', amount: 0 },
      ],
      drains: [{ key: 'flow.loggingBio', amount: this.state.buildings.filter((b) => b.kind === 'logging_camp' && b.active).length * 2 }],
    }
  }

  setPoiRegime(x: number, y: number, regime: PoiRegime): CommandResult {
    const poi = poiAt(this.state, x, y)
    const tile = tileAt(this.state.tiles, x, y)
    if (!poi || !tile || !tile.explored || poi.phase === 'hidden') return { ok: false, reason: 'err.poi_hidden' }
    if (poi.phase === 'degraded') return { ok: false, reason: 'err.poi_degraded' }
    if (!canChooseRegime(poi.phase)) return { ok: false, reason: 'err.ineligible' }
    if (regime === 'exploitation' && this.state.village.happiness < 40 && !this.state.diplomatMediated) {
      return { ok: false, reason: 'err.needs_mediation' }
    }
    const cost = POI_SETUP[regime]
    if (this.state.emu < cost) return { ok: false, reason: 'err.cannot_afford' }
    const agent = this.pickRoleAgent(regimeRoles(regime, poi.kind))
    if (!agent) return { ok: false, reason: 'err.no_agent' }
    const dispatched = this.dispatch({ agentId: agent.id, kind: 'manage_poi', x, y, regime })
    if (!dispatched.ok) return dispatched
    this.state.emu -= cost
    this.noteOneTimeSpend(cost)
    return { ok: true }
  }

  restorePoi(x: number, y: number): CommandResult {
    const poi = poiAt(this.state, x, y)
    if (!poi || poi.phase !== 'degraded') return { ok: false, reason: 'err.ineligible' }
    if (this.state.emu < POI_RESTORE_COST) return { ok: false, reason: 'err.cannot_afford' }
    const agent = this.pickRoleAgent(['builder', 'scout'])
    if (!agent) return { ok: false, reason: 'err.no_agent' }
    const built = this.dispatch({ agentId: agent.id, kind: 'restore_poi', x, y })
    if (!built.ok) return built
    this.state.emu -= POI_RESTORE_COST
    this.noteOneTimeSpend(POI_RESTORE_COST)
    return { ok: true }
  }

  poiCrew(x: number, y: number): { agentId: string; name: string; kind: TaskKind; eta: number; progress: number } | null {
    for (const agent of this.state.agents) {
      const index = agent.tasks.findIndex((task) => (task.kind === 'manage_poi' || task.kind === 'restore_poi') && task.x === x && task.y === y)
      if (index < 0) continue
      const task = agent.tasks[index]
      const working = index === 0 && !agent.moving && agent.progressMax > 0
      const progress = working ? Math.round((agent.progress / agent.progressMax) * 100) : 0
      return { agentId: agent.id, name: agent.name, kind: task.kind, eta: this.etaTicks(agent.id), progress }
    }
    return null
  }

  respondToEvent(action: EventResponse): CommandResult {
    const event = this.state.islandEvent
    if (!event) return { ok: false, reason: 'err.no_event' }
    if (action === 'budget') {
      if (this.state.emu < 40) return { ok: false, reason: 'err.cannot_afford' }
      this.state.emu -= 40
      this.noteOneTimeSpend(40)
      this.clearIslandEvent(true)
      return { ok: true }
    }
    const role = action === 'engineer' ? 'builder' : action === 'diplomat' ? 'envoy' : 'scout'
    const agent = this.pickRoleAgent([role])
    if (!agent) return { ok: false, reason: 'err.no_agent' }
    if (agent.tasks.length >= MAX_QUEUE) this.cancelTasks(agent.id)
    const kind = action === 'scout' ? 'explore' : action === 'diplomat' ? 'build_trust' : 'survey'
    const sent = this.dispatch({ agentId: agent.id, kind, x: event.x, y: event.y })
    if (!sent.ok) {
      const fallbackKind = agent.role === 'scout' ? 'explore' : agent.role === 'envoy' ? 'build_trust' : 'reforest'
      const fallback = this.dispatch({ agentId: agent.id, kind: fallbackKind, x: event.x, y: event.y })
      if (!fallback.ok) {
        // Coastal events can sit on water; still count the response if the crew is dispatched toward the nearest shore.
        const shore = this.state.tiles.find((tile) => tile.explored && tile.kind !== 'ocean' && tile.kind !== 'river' && chebyshev(tile, event) <= 3)
        if (!shore) return sent
        const shoreSend = this.dispatch({ agentId: agent.id, kind: agent.role === 'scout' ? 'explore' : agent.role === 'envoy' ? 'build_trust' : 'reforest', x: shore.x, y: shore.y })
        if (!shoreSend.ok) {
          // The island still counts a committed response even if the last path fails.
          this.clearIslandEvent(true)
          return { ok: true }
        }
      }
    }
    this.clearIslandEvent(true)
    return { ok: true }
  }

  beginIslandEvent(kind: IslandEventKind): void {
    const spot = this.eventSite(kind)
    const window = reactionWindow(this.rng())
    this.state.islandEvent = {
      id: this.nextId('event'),
      kind,
      x: spot.x,
      y: spot.y,
      cyclesLeft: window,
      window,
      phase: 'alert',
    }
    this.pushAlert('island_event', spot.x, spot.y, undefined, kind)
  }

  poiEffects(x: number, y: number): { setup: number; income: number; bio: number; happiness: number; pressure: number } | null {
    const poi = poiAt(this.state, x, y)
    if (!poi) return null
    const scale = pressureOutputScale(poi.pressure)
    if (poi.phase === 'sanctuary') return { setup: POI_SETUP.sanctuary, income: -POI_SANCTUARY_UPKEEP, bio: 3, happiness: 2, pressure: poi.pressure }
    if (poi.phase === 'eco_tourism') {
      return { setup: POI_SETUP.eco_tourism, income: Math.round(ecoTourismIncome(ECO_BASE[poi.kind], this.state.biodiversity) * scale), bio: 1, happiness: 1, pressure: poi.pressure }
    }
    if (poi.phase === 'exploitation') {
      return { setup: POI_SETUP.exploitation, income: Math.round(EXPLOIT_INCOME[poi.kind] * scale), bio: -2, happiness: -happinessHit(3, poi.pressure), pressure: poi.pressure }
    }
    if (poi.phase === 'degraded') return { setup: POI_RESTORE_COST, income: -6, bio: -3, happiness: -2, pressure: 100 }
    return { setup: 0, income: 0, bio: 0, happiness: 0, pressure: poi.pressure }
  }

  private refreshVision(): void {
    refreshBuildingVision(this.state)
    for (const agent of this.state.agents) this.revealAgentVision(agent)
    this.discoverRevealed()
  }

  private revealAgentVision(agent: Agent): void {
    const tile = tileAt(this.state.tiles, agent.x, agent.y)
    const radius = visionRadius(agent, tile)
    revealDisk(this.state.tiles, agent.x, agent.y, radius)
    if (agent.role === 'builder') this.revealEngineerGround(agent.x, agent.y, ENGINEER_VISION)
    if (this.canScout(agent)) this.revealDiscoveries(agent.x, agent.y, 1)
    this.discoverRevealed()
  }

  private revealScoutCluster(x: number, y: number): void {
    revealCluster(this.state.tiles, x, y, SCOUT_CLUSTER)
    revealDisk(this.state.tiles, x, y, 1)
  }

  private revealEngineerGround(x: number, y: number, radius: number): void {
    for (const tile of this.state.tiles) {
      if (chebyshev(tile, { x, y }) > radius || !tile.explored) continue
      if (tile.deposit || tile.kind === 'river') tile.surveyed = true
    }
  }

  private discoverRevealed(): void {
    const before = new Set(this.state.pois.filter((poi) => poi.phase !== 'hidden').map((poi) => poi.id))
    discoverExploredPois(this.state)
    if (this.state.tick > 0) {
      for (const poi of this.state.pois) {
        if (poi.phase !== 'hidden' && !before.has(poi.id)) {
          this.pushAlert('discovery', poi.x, poi.y)
          this.state.quests = unlockQuest(this.state.quests, poi.kind, poi.id)
        }
      }
    }
    for (const tile of this.state.tiles) {
      if (!tile.explored) continue
      if (tile.hiddenSite && !tile.discovered) this.discoverSite(tile)
    }
  }

  private shareVillageIntel(): void {
    const hidden = this.state.pois.filter((poi) => poi.phase === 'hidden' && HUMAN_POIS.includes(poi.kind))
    const count = Math.min(hidden.length, 1 + (this.rng() > 0.45 ? 1 : 0))
    for (let i = 0; i < count; i++) {
      const poi = hidden[i]
      const tile = tileAt(this.state.tiles, poi.x, poi.y)
      if (!tile) continue
      poi.intel = true
      tile.explored = true
      revealDisk(this.state.tiles, poi.x, poi.y, 1)
      this.markPoiDiscovered(poi, tile)
      this.pushAlert('village_intel', poi.x, poi.y, undefined, poi.kind)
    }
  }

  private markPoiDiscovered(poi: PoiRecord, tile: Tile): void {
    if (poi.phase !== 'hidden') return
    poi.phase = 'discovered'
    tile.discovered = true
    tile.surveyed = true
    tile.explored = true
    if (!this.state.discoveries.includes(poi.kind)) this.state.discoveries.push(poi.kind)
    this.state.quests = unlockQuest(this.state.quests, poi.kind, poi.id)
    this.pushAlert('discovery', poi.x, poi.y)
    tile.biodiversity = clamp(tile.biodiversity + 8, 0, 100)
  }

  private applyPoiRegime(x: number, y: number, regime: PoiRegime): void {
    const poi = poiAt(this.state, x, y)
    const tile = tileAt(this.state.tiles, x, y)
    if (!poi || !tile || poi.phase === 'hidden' || poi.phase === 'degraded') return
    poi.phase = regime
    if (regime === 'sanctuary') {
      this.restoreAround(x, y, 2, 3, 6, 2)
      this.state.village.happiness = clamp(this.state.village.happiness + 2, 0, 100)
    }
  }

  private finishRestore(x: number, y: number): void {
    const poi = poiAt(this.state, x, y)
    const tile = tileAt(this.state.tiles, x, y)
    if (!poi || !tile || poi.phase !== 'degraded') return
    poi.phase = 'discovered'
    poi.pressure = 35
    tile.featureHealth = clamp(tile.featureHealth + 28, 0, 100)
    poi.health = tile.featureHealth
    this.restoreAround(x, y, 2, 8, 10, 8)
  }

  private runPois(stats: SimState['lastCycle']): void {
    for (const poi of this.state.pois) {
      const tile = tileAt(this.state.tiles, poi.x, poi.y)
      if (!tile || poi.phase === 'hidden' || poi.phase === 'discovered') continue
      const mitigated = this.state.buildings.some((building) => building.kind === 'ranger_station' && building.active && chebyshev(building, poi) <= 4)
      cyclePoiPressure(poi, mitigated)
      if (poi.pressure >= 50 && poi.pressure < 100) this.pushAlert('poi_stress', poi.x, poi.y, undefined, String(Math.round(poi.pressure)))
      const scale = pressureOutputScale(poi.pressure)
      if (poi.phase === 'sanctuary') {
        if (this.state.emu >= POI_SANCTUARY_UPKEEP) {
          this.state.emu -= POI_SANCTUARY_UPKEEP
          stats.upkeep += POI_SANCTUARY_UPKEEP
          stats.sanctuaryUpkeep += POI_SANCTUARY_UPKEEP
        }
        this.restoreAround(poi.x, poi.y, 2, 1, 3, 1)
        this.state.biodiversity = clamp(this.state.biodiversity + 1, 0, 100)
        this.state.village.happiness = clamp(this.state.village.happiness + 1, 0, 100)
        this.state.village.trust = clamp(this.state.village.trust + 1, 0, 100)
      } else if (poi.phase === 'eco_tourism') {
        const income = Math.round(ecoTourismIncome(ECO_BASE[poi.kind], this.state.biodiversity) * scale * seasonEcoScale(this.state.season))
        this.state.emu += income
        stats.income += income
        stats.poiIncome += income
        stats.poiEcoIncome += income
        this.state.village.happiness = clamp(this.state.village.happiness + 1, 0, 100)
        this.state.village.trust = clamp(this.state.village.trust + 1, 0, 100)
      } else if (poi.phase === 'exploitation') {
        const income = Math.round(EXPLOIT_INCOME[poi.kind] * scale)
        this.state.emu += income
        stats.income += income
        stats.poiIncome += income
        stats.poiExploitIncome += income
        this.state.biodiversity = clamp(this.state.biodiversity - 2, 0, 100)
        this.state.village.happiness = clamp(this.state.village.happiness - happinessHit(2, poi.pressure), 0, 100)
        this.state.village.trust = clamp(this.state.village.trust - happinessHit(2, poi.pressure), 0, 100)
        this.grantExploitResources(poi)
        this.diffusePoiPressure(poi.x, poi.y, 3)
      } else if (poi.phase === 'degraded') {
        this.state.emu = Math.max(0, this.state.emu - 6)
        stats.poiIncome -= 6
        stats.upkeep += 6
        stats.degradedPenalty += 6
        this.state.biodiversity = clamp(this.state.biodiversity - 3, 0, 100)
        this.state.village.happiness = clamp(this.state.village.happiness - 2, 0, 100)
        this.state.village.trust = clamp(this.state.village.trust - 2, 0, 100)
        this.diffusePoiPressure(poi.x, poi.y, 6)
        tile.featureHealth = clamp(tile.featureHealth - 2, 0, 100)
      }
      poi.health = tile.featureHealth
    }
  }

  private grantExploitResources(poi: PoiRecord): void {
    if (poi.kind === 'bauxite_pit' || poi.kind === 'hot_springs') this.state.stock.iron += 1
    if (poi.kind === 'fishing_bank' || poi.kind === 'bat_cave') this.state.village.food = clamp(this.state.village.food + 2, 0, 180)
    if (poi.kind === 'botanical_outpost' || poi.kind === 'waterfall') this.state.timber += 1
  }

  private diffusePoiPressure(x: number, y: number, amount: number): void {
    for (const tile of this.state.tiles) {
      if (chebyshev(tile, { x, y }) > 2) continue
      tile.pollution = clamp(tile.pollution + amount * 0.45, 0, 100)
      tile.biodiversity = clamp(tile.biodiversity - amount * 0.25, 0, 100)
    }
    let cursor = tileAt(this.state.tiles, x, y)
    for (let step = 0; step < 4 && cursor; step++) {
      const next = [
        tileAt(this.state.tiles, cursor.x + 1, cursor.y),
        tileAt(this.state.tiles, cursor.x, cursor.y + 1),
        tileAt(this.state.tiles, cursor.x - 1, cursor.y),
        tileAt(this.state.tiles, cursor.x, cursor.y - 1),
      ].find((tile) => tile && (tile.kind === 'river' || tile.kind === 'ocean'))
      if (!next) break
      next.pollution = clamp(next.pollution + amount * 0.35, 0, 100)
      cursor = next
    }
  }

  private tickIslandEvent(): void {
    if (this.state.eventCooldown > 0) this.state.eventCooldown -= 1
    const event = this.state.islandEvent
    if (event) {
      event.cyclesLeft -= 1
      if (event.cyclesLeft <= 0) this.escalateIslandEvent(event.kind, event.x, event.y)
      return
    }
    if (this.state.eventCooldown > 0) return
    const pressure = islandPressure(this.state)
    const happiness = this.state.village.happiness
    const kinds: IslandEventKind[] = ['storm', 'poaching', 'oil_spill', 'wildfire']
    for (const kind of kinds) {
      let modifiers = 0
      if (kind === 'poaching' && happiness < 45) modifiers += 0.04
      if (kind === 'poaching' && this.state.village.food < this.state.village.foodNeed) modifiers += 0.05
      if (kind === 'storm') {
        const sanctuaries = this.state.pois.filter((poi) => poi.phase === 'sanctuary').length
        const mangroves = this.state.tiles.filter((tile) => tile.biome === 'mangrove' && tile.explored).length
        modifiers -= Math.min(0.03, sanctuaries * 0.008 + mangroves * 0.0002)
      }
      if (kind === 'oil_spill' && pressure <= 50) modifiers -= 0.01
      if (kind === 'wildfire') {
        const scars = this.state.tiles.filter((tile) => tile.kind === 'clearing').length
        modifiers += Math.min(0.03, scars * 0.0004)
      }
      const chance = Math.min(0.28, eventChance(kind, pressure, modifiers) * seasonRiskMultiplier(this.state.season, kind))
      if (this.rng() < chance) {
        this.beginIslandEvent(kind)
        this.state.eventCooldown = 4
        return
      }
    }
  }

  private escalateIslandEvent(kind: IslandEventKind, x: number, y: number): void {
    const event = this.state.islandEvent
    if (event) event.phase = 'escalated'
    if (kind === 'storm') {
      this.state.village.happiness = clamp(this.state.village.happiness - 6, 0, 100)
      for (const poi of this.state.pois) {
        if (poi.kind === 'coral_reef' || poi.kind === 'turtle_beach' || poi.kind === 'fishing_bank') {
          poi.pressure = Math.min(100, poi.pressure + 12)
          poi.health = clamp(poi.health - 10, 0, 100)
        }
      }
    } else if (kind === 'poaching') {
      this.state.biodiversity = clamp(this.state.biodiversity - 4, 0, 100)
      this.state.village.trust = clamp(this.state.village.trust - 3, 0, 100)
    } else if (kind === 'oil_spill') {
      this.diffusePoiPressure(x, y, 10)
      for (const tile of this.state.tiles) {
        if (chebyshev(tile, { x, y }) > 3) continue
        tile.biodiversity = clamp(tile.biodiversity - 8, 0, 100)
        tile.pollution = clamp(tile.pollution + 10, 0, 100)
      }
      this.state.biodiversity = clamp(this.state.biodiversity - 5, 0, 100)
    } else {
      this.degradeAround(x, y, 3, 10, 8, 6)
      this.state.forestHealth = clamp(this.state.forestHealth - 4, 0, 100)
    }
    for (const poi of this.state.pois) {
      if (poi.pressure >= 100 && poi.phase !== 'hidden') poi.phase = 'degraded'
    }
    this.pushAlert('crisis', x, y, undefined, kind)
    this.state.islandEvent = null
    this.state.eventCooldown = 5
  }

  private clearIslandEvent(success: boolean): void {
    const event = this.state.islandEvent
    if (!event) return
    if (success) {
      this.state.village.happiness = clamp(this.state.village.happiness + 2, 0, 100)
      this.pushAlert('grant', event.x, event.y, undefined, event.kind)
    }
    this.state.islandEvent = null
    this.state.eventCooldown = 4
  }

  private eventSite(kind: IslandEventKind): { x: number; y: number } {
    const match = (tile: Tile) => {
      if (kind === 'storm') return tile.kind === 'sand' || tile.kind === 'ocean' || tile.feature === 'coral_reef' || tile.feature === 'turtle_beach'
      if (kind === 'poaching') return tile.feature === 'turtle_beach' || tile.feature === 'bat_cave' || tile.feature === 'terrace_shrine' || tile.hiddenSite === 'orchids'
      if (kind === 'oil_spill') return tile.kind === 'ocean' || tile.kind === 'river' || tile.feature === 'fishing_bank'
      return tile.kind === 'jungle' || tile.kind === 'clearing' || tile.kind === 'forest'
    }
    const open = this.state.tiles.filter((tile) => tile.explored && match(tile))
    const pool = open.length > 0 ? open : this.state.tiles.filter(match)
    return pool[Math.floor(this.rng() * pool.length)] ?? { x: 1, y: 1 }
  }

  private canScout(agent: Agent): boolean {
    return agent.role === 'scout' || hasSkill(agent.skills, 'exploration') || hasSkill(agent.skills, 'flora')
  }

  private canBuild(agent: Agent): boolean {
    return agent.role === 'builder' || hasSkill(agent.skills, 'construction')
  }

  private canEnvoy(agent: Agent): boolean {
    return (
      agent.role === 'envoy' ||
      hasSkill(agent.skills, 'localEcology') ||
      hasSkill(agent.skills, 'negotiation') ||
      hasSkill(agent.skills, 'localCulture')
    )
  }

  private unlockLabor(): void {
    const v = this.state.village
    v.unskilledLabor = v.population >= LABOR_POP ? Math.max(2, Math.floor((v.population - 130) / 5)) : 0
  }

  private revealDeposits(x: number, y: number, radius: number): void {
    for (const tile of this.state.tiles) {
      if (chebyshev(tile, { x, y }) > radius) continue
      if (tile.deposit) tile.surveyed = true
    }
  }

  private revealDiscoveries(x: number, y: number, radius: number): void {
    for (const tile of this.state.tiles) {
      if (chebyshev(tile, { x, y }) > radius) continue
      if (tile.hiddenSite && !tile.discovered) this.discoverSite(tile)
      if (tile.feature && !tile.discovered) this.discoverFeature(tile)
    }
  }

  private discoverSite(tile: Tile): void {
    if (!tile.hiddenSite || tile.discovered) return
    tile.discovered = true
    tile.surveyed = true
    this.state.discoveries.push(tile.hiddenSite)
    this.pushAlert('discovery', tile.x, tile.y)
    if (tile.hiddenSite === 'sanctuary') this.state.sanctuaryFound = true
    if (tile.hiddenSite === 'orchids') {
      tile.biodiversity = 100
      this.state.emu += 40
      this.noteOneTimeGain(40)
    }
    if (tile.hiddenSite === 'ruins') {
      this.state.worldOpinion = clamp(this.state.worldOpinion + 4, 0, 100)
      this.state.emu += 25
      this.noteOneTimeGain(25)
    }
    if (tile.hiddenSite === 'rich_deposit') {
      tile.deposit = tile.deposit ?? 'gold'
      tile.depositAmount = Math.max(tile.depositAmount, 36)
      tile.surveyed = true
    }
  }

  private discoverFeature(tile: Tile): void {
    if (!tile.feature || tile.discovered || !tile.explored) return
    const poi = poiAt(this.state, tile.x, tile.y)
    if (poi) this.markPoiDiscovered(poi, tile)
    else {
      tile.discovered = true
      tile.surveyed = true
      if (!this.state.discoveries.includes(tile.feature)) this.state.discoveries.push(tile.feature)
      this.pushAlert('discovery', tile.x, tile.y)
      tile.biodiversity = clamp(tile.biodiversity + 8, 0, 100)
    }
    if (tile.feature === 'waterfall') {
      this.state.worldOpinion = clamp(this.state.worldOpinion + 3, 0, 100)
      this.restoreAround(tile.x, tile.y, 2, 2, 6, 2)
    }
    if (tile.feature === 'bat_cave') {
      this.restoreAround(tile.x, tile.y, 2, 1, 8, 1)
    }
  }

  private updateLandmarks(): void {
    const mines = this.state.buildings.filter((building) => building.kind === 'coal_mine' || building.kind === 'gold_mine')
    for (const tile of this.state.tiles) {
      if (!tile.feature) continue
      const nearbyPollution = this.nearbyPollution(tile.x, tile.y, 3)
      if (tile.feature === 'bat_cave') {
        const mineNear = mines.some((mine) => chebyshev(mine, tile) <= 4)
        if (mineNear || nearbyPollution > 16) tile.featureHealth = clamp(tile.featureHealth - 1.4, 0, 100)
        else tile.featureHealth = clamp(tile.featureHealth + 0.35, 0, 100)
        if (tile.featureHealth < 40) tile.biodiversity = clamp(tile.biodiversity - 0.4, 0, 100)
      } else if (tile.feature === 'coral_reef') {
        if (nearbyPollution > 12) tile.featureHealth = clamp(tile.featureHealth - 1.1, 0, 100)
        else tile.featureHealth = clamp(tile.featureHealth + 0.25, 0, 100)
      } else if (tile.feature === 'turtle_beach' || tile.feature === 'fishing_bank' || tile.feature === 'waterfall') {
        if (nearbyPollution > 18) tile.featureHealth = clamp(tile.featureHealth - 0.6, 0, 100)
        else tile.featureHealth = clamp(tile.featureHealth + 0.2, 0, 100)
      }
      const poi = poiAt(this.state, tile.x, tile.y)
      if (poi) poi.health = tile.featureHealth
    }
  }

  private landmarkBiodiversity(): number {
    let bonus = 0
    for (const tile of this.state.tiles) {
      if (!tile.feature) continue
      if (!tile.discovered || !tile.explored) continue
      const health = tile.featureHealth / 100
      if (tile.feature === 'waterfall') bonus += 2.2 * health
      else if (tile.feature === 'bat_cave') bonus += tile.featureHealth < 40 ? -1.6 : 2.4 * health
      else if (tile.feature === 'coral_reef') bonus += 1.1 * health
      else if (tile.feature === 'turtle_beach') bonus += 1.3 * health
      else if (tile.feature === 'fishing_bank') bonus += 0.4 * health
      else if (tile.feature === 'botanical_outpost' || tile.feature === 'terrace_shrine') bonus += 1.2 * health
      else if (tile.feature === 'hot_springs') bonus += 0.8 * health
    }
    return bonus
  }

  private fisheryFoodBonus(): number {
    let bonus = this.state.bonuses.fishingBonus
    const villages = this.villages()
    const docks = this.state.buildings.filter((building) => building.kind === 'village' || building.kind === 'hq')
    for (const tile of this.state.tiles) {
      if (tile.feature !== 'fishing_bank' || !tile.discovered) continue
      const nearVillage = villages.some((village) => chebyshev(village, tile) <= 6)
      const nearDock = docks.some((dock) => chebyshev(dock, tile) <= 6)
      if (nearVillage || nearDock) bonus += tile.featureHealth >= 50 ? 2 : 1
    }
    return Math.min(12, Math.round(bonus * this.state.bonuses.foodYieldScale))
  }

  private nearbyPollution(x: number, y: number, radius: number): number {
    let pollution = 0
    let n = 0
    for (const tile of this.state.tiles) {
      if (chebyshev(tile, { x, y }) > radius) continue
      pollution += tile.pollution
      n++
    }
    return n ? pollution / n : 0
  }

  private runIndustry(stats: SimState['lastCycle']): void {
    for (const mill of this.sortedBuildings('sawmill')) {
      if (!mill.active) continue
      const upkeep = UPKEEP.sawmill
      if (this.state.timber < 2) {
        mill.stalled = true
        mill.stallReason = 'no_timber'
        this.pushAlert('idle_reason', mill.x, mill.y, mill.id)
        continue
      }
      if (this.state.emu < upkeep) {
        mill.stalled = true
        mill.stallReason = 'funds'
        continue
      }
      this.state.emu -= upkeep
      stats.upkeep += upkeep
      stats.buildingUpkeep += upkeep
      const take = Math.min(2 + mill.level, this.state.timber)
      this.state.timber -= take
      const planks = take
      stats.sawmillPlanks += planks
      if (mill.mode === 'export') {
        const income = planks * EXPORT_PRICE.planks
        this.state.emu += income
        stats.income += income
        stats.exportIncome += income
        stats.sawmillIncome += income
      } else {
        this.state.stock.planks += planks
      }
      mill.stalled = false
      mill.stallReason = null
    }

    for (const mine of [...this.sortedBuildings('coal_mine'), ...this.sortedBuildings('gold_mine')]) {
      if (!mine.active) continue
      const tile = tileAt(this.state.tiles, mine.x, mine.y)
      const need = mine.kind === 'coal_mine' ? 'coal' : 'gold'
      if (!tile || tile.deposit !== need || tile.depositAmount <= 0) {
        mine.stalled = true
        mine.stallReason = 'no_deposit'
        this.pushAlert('idle_reason', mine.x, mine.y, mine.id)
        continue
      }
      const upkeep = mine.kind === 'coal_mine' ? UPKEEP.coal_mine : UPKEEP.gold_mine
      if (this.state.emu < upkeep) {
        mine.stalled = true
        mine.stallReason = 'funds'
        continue
      }
      this.state.emu -= upkeep
      stats.upkeep += upkeep
      stats.buildingUpkeep += upkeep
      const take = Math.min(2 + mine.level, tile.depositAmount)
      tile.depositAmount -= take
      stats.mineOutput += take
      if (mine.kind === 'gold_mine' || mine.mode === 'export') {
        const price = mine.kind === 'gold_mine' ? EXPORT_PRICE.gold : EXPORT_PRICE.coal
        const income = take * price
        this.state.emu += income
        stats.income += income
        stats.exportIncome += income
        stats.mineIncome += income
      } else {
        this.state.stock.coal += take
      }
      this.degradeAround(mine.x, mine.y, 1, 2, 1, 3)
      mine.stalled = false
      mine.stallReason = null
    }

    for (const warehouse of this.sortedBuildings('warehouse')) {
      if (!warehouse.active) continue
      const upkeep = UPKEEP.warehouse
      if (this.state.emu < upkeep) {
        warehouse.stalled = true
        warehouse.stallReason = 'funds'
        continue
      }
      this.state.emu -= upkeep
      stats.upkeep += upkeep
      stats.buildingUpkeep += upkeep
      this.state.stock.timber = this.state.timber
      if (warehouse.mode === 'export') {
        const sellTimber = Math.min(4, this.state.timber)
        const sellPlanks = Math.min(3, this.state.stock.planks)
        const sellCoal = Math.min(3, this.state.stock.coal)
        this.state.timber -= sellTimber
        this.state.stock.timber = this.state.timber
        this.state.stock.planks -= sellPlanks
        this.state.stock.coal -= sellCoal
        const income = sellTimber * EXPORT_PRICE.timber + sellPlanks * EXPORT_PRICE.planks + sellCoal * EXPORT_PRICE.coal
        if (income <= 0) {
          warehouse.stalled = true
          warehouse.stallReason = 'export_wait'
          this.pushAlert('idle_reason', warehouse.x, warehouse.y, warehouse.id)
        } else {
          this.state.emu += income
          stats.income += income
          stats.exportIncome += income
          warehouse.stalled = false
          warehouse.stallReason = null
        }
      } else {
        warehouse.stalled = false
        warehouse.stallReason = null
      }
    }
  }

  private pickRoleAgent(roles: Array<Agent['role']>): Agent | undefined {
    for (const role of roles) {
      const free = this.state.agents.find((agent) => agent.role === role && agent.tasks.length < MAX_QUEUE)
      if (free) return free
    }
    for (const role of roles) {
      const any = this.state.agents.find((agent) => agent.role === role)
      if (any) return any
    }
    return undefined
  }

  private taskDuration(kind: TaskKind, x: number, y: number): number {
    let ticks: number = TASK_TICKS[kind]
    if (kind === 'survey') ticks = Math.max(4, Math.round(ticks * this.state.bonuses.surveyScale))
    const tile = tileAt(this.state.tiles, x, y)
    const coastal = Boolean(
      tile &&
        (tile.kind === 'ocean' ||
          tile.kind === 'sand' ||
          tile.kind === 'river' ||
          tile.feature === 'coral_reef' ||
          tile.feature === 'turtle_beach' ||
          tile.feature === 'fishing_bank'),
    )
    if (kind === 'manage_poi' || kind === 'restore_poi') {
      ticks = Math.max(ticks, Math.round(ticks * seasonWorkScale(this.state.season, coastal)))
    }
    return ticks
  }

  private noteQuestAction(agent: Agent, kind: TaskKind, x: number, y: number, regime?: PoiRegime): void {
    const near = (poiKind: PoiRecord['kind']) =>
      this.state.pois.find((poi) => poi.kind === poiKind && poi.phase !== 'hidden' && chebyshev(poi, { x, y }) <= 2)
    if (kind === 'survey') {
      const outpost = near('botanical_outpost')
      if (outpost) this.completeQuest(outpost.id)
      const pit = near('bauxite_pit')
      if (pit && agent.role === 'builder') {
        pit.pressureCap = Math.max(20, (pit.pressureCap ?? 100) - 20)
        this.completeQuest(pit.id)
      }
    }
    if (kind === 'manage_poi' && regime) {
      const poi = poiAt(this.state, x, y)
      if (!poi) return
      if (poi.kind === 'bat_cave' && regime === 'sanctuary') this.completeQuest(poi.id)
      if (poi.kind === 'terrace_shrine' && (regime === 'sanctuary' || regime === 'eco_tourism') && agent.role === 'envoy') {
        this.completeQuest(poi.id)
      }
      if (poi.kind === 'botanical_outpost' && regime === 'sanctuary') this.completeQuest(poi.id)
      if (poi.kind === 'bauxite_pit' && agent.role === 'builder') {
        poi.pressureCap = Math.max(20, (poi.pressureCap ?? 100) - 20)
        this.completeQuest(poi.id)
      }
    }
    if (kind === 'restore_poi') {
      const poi = poiAt(this.state, x, y)
      if (poi?.kind === 'bauxite_pit') this.completeQuest(poi.id, 'reclaim')
    }
  }

  private tickQuests(stats: SimState['lastCycle']): void {
    for (const quest of this.state.quests) {
      if (quest.done) continue
      const poi = this.state.pois.find((item) => item.id === quest.poiId)
      if (!poi || poi.phase === 'hidden') continue
      if (quest.kind === 'bat_cave' && poi.phase === 'sanctuary') {
        this.completeQuest(poi.id, undefined, stats)
        continue
      }
      if (quest.kind === 'waterfall') {
        const clean = (poi.phase === 'sanctuary' || poi.phase === 'eco_tourism') && this.maxNearbyPollution(poi.x, poi.y, 2) <= 0.5
        quest.progress = clean ? quest.progress + 1 : 0
      } else if (quest.kind === 'turtle_beach') {
        const industry = this.state.buildings.some(
          (building) =>
            (building.kind === 'logging_camp' || building.kind === 'sawmill' || building.kind === 'coal_mine' || building.kind === 'gold_mine') &&
            chebyshev(building, poi) <= 4,
        )
        const calm = poi.phase === 'sanctuary' && !industry
        quest.progress = calm ? quest.progress + 1 : 0
      } else if (quest.kind === 'coral_reef') {
        quest.progress = poi.pressure < 25 ? quest.progress + 1 : 0
      } else if (quest.kind === 'hot_springs') {
        const open = (poi.phase === 'eco_tourism' || poi.phase === 'exploitation') && poi.pressure < 50
        quest.progress = open ? quest.progress + 1 : 0
      } else if (quest.kind === 'fishing_bank') {
        const paused = poi.phase === 'sanctuary' || poi.phase === 'eco_tourism'
        quest.progress = paused ? quest.progress + 1 : 0
      }
      if (quest.progress >= quest.goal) this.completeQuest(poi.id, undefined, stats)
    }
  }

  private completeQuest(poiId: string, variant?: string, stats?: SimState['lastCycle']): void {
    const quest = this.state.quests.find((item) => item.poiId === poiId)
    if (!quest || quest.done) return
    quest.done = true
    quest.progress = quest.goal
    this.state.questsCompleted += 1
    const poi = this.state.pois.find((item) => item.id === poiId)
    const grant = (amount: number) => {
      this.state.emu += amount
      this.noteOneTimeGain(amount)
      if (stats) {
        stats.income += amount
        stats.questGrant += amount
      } else {
        this.state.lastCycle.questGrant += amount
        this.state.lastCycle.income += amount
      }
    }
    if (quest.kind === 'waterfall') {
      this.state.biodiversity = clamp(this.state.biodiversity + 5, 0, 100)
      grant(60)
    } else if (quest.kind === 'bat_cave') {
      this.state.bonuses.batFood = 2
      this.state.biodiversity = clamp(this.state.biodiversity + 4, 0, 100)
    } else if (quest.kind === 'turtle_beach') {
      this.state.village.happiness = clamp(this.state.village.happiness + 8, 0, 100)
      grant(50)
    } else if (quest.kind === 'coral_reef') {
      this.state.biodiversity = clamp(this.state.biodiversity + 5, 0, 100)
      this.state.bonuses.fishingBonus += 2
    } else if (quest.kind === 'bauxite_pit') {
      if (variant === 'reclaim') grant(90)
      else if (poi) poi.pressureCap = Math.max(20, (poi.pressureCap ?? 100) - 20)
    } else if (quest.kind === 'botanical_outpost') {
      this.state.bonuses.surveyScale = 0.75
      grant(40)
    } else if (quest.kind === 'terrace_shrine') {
      this.state.village.happiness = clamp(this.state.village.happiness + 10, 0, 100)
      grant(70)
    } else if (quest.kind === 'hot_springs') {
      grant(85)
      this.state.bonuses.upkeepDiscount += 2
    } else if (quest.kind === 'fishing_bank') {
      this.state.village.food = clamp(this.state.village.food + 15, 0, 180)
      this.state.bonuses.foodYieldScale = 2
    }
    if (poi) this.pushAlert('quest_complete', poi.x, poi.y, undefined, quest.kind)
  }

  private advanceSeason(): void {
    this.state.seasonCycles += 1
    if (this.state.seasonCycles < 24) return
    this.state.seasonCycles = 0
    this.state.season = this.state.season === 'dry' ? 'rainy' : this.state.season === 'rainy' ? 'cyclone' : 'dry'
  }

  private maxNearbyPollution(x: number, y: number, radius: number): number {
    let max = 0
    for (const tile of this.state.tiles) {
      if (chebyshev(tile, { x, y }) > radius) continue
      if (tile.pollution > max) max = tile.pollution
    }
    return max
  }

  private villages(): Building[] {
    return this.state.buildings.filter((b) => b.kind === 'village')
  }

  private nearAnyVillage(tile: { x: number; y: number }): boolean {
    return this.villages().some((village) => chebyshev(tile, village) <= 1)
  }

  private sortedBuildings(kind: BuildingKind): Building[] {
    const rank = { high: 0, normal: 1, low: 2 }
    return this.state.buildings
      .filter((b) => b.kind === kind)
      .sort((a, b) => rank[a.priority] - rank[b.priority])
  }

  private pushAlert(kind: AlertKind, x?: number, y?: number, buildingId?: string, detail?: string): void {
    const recent = this.state.alerts[this.state.alerts.length - 1]
    if (recent && recent.kind === kind && this.state.tick - recent.tick < 8 && kind !== 'survey') return
    this.state.alerts.push({
      id: this.nextId('alert'),
      kind,
      tick: this.state.tick,
      x,
      y,
      buildingId,
      detail,
    })
    if (this.state.alerts.length > 24) this.state.alerts.shift()
  }

  private nextId(prefix: string): string {
    this.state.nextId += 1
    return `${prefix}-${this.state.nextId}`
  }
}

export function isReforestEligible(tile: Tile): boolean {
  if (tile.kind === 'ocean' || tile.kind === 'river' || tile.kind === 'sand') return false
  return tile.kind === 'clearing' || tile.kind === 'grass' || tile.forestHealth < 50
}

function createInitialState(seed: number, size: number): SimState {
  const island = generateIsland(seed, size)
  const agents: Agent[] = [
    makeAgent('scout-1', 'rick-groves', island.hq.x, island.hq.y),
    makeAgent('builder-1', 'bob-moon', island.hq.x, island.hq.y),
    makeAgent('envoy-1', 'billy-tell', island.hq.x, island.hq.y),
  ]
  const state: SimState = {
    version: SAVE_VERSION,
    seed,
    width: island.width,
    height: island.height,
    tick: 0,
    speed: 1,
    emu: START.emu,
    timber: START.timber,
    worldOpinion: START.worldOpinion,
    biodiversity: START.biodiversity,
    forestHealth: START.biodiversity,
    tiles: island.tiles,
    buildings: island.buildings,
    agents,
    roster: startingRoster(),
    village: {
      food: START.food,
      foodNeed: 5,
      labor: 8,
      laborUsed: 0,
      prosperity: 46,
      trust: START.trust,
      training: 0,
      happiness: START.happiness,
      population: START.population,
      unskilledLabor: 0,
      efficiency: START.efficiency,
    },
    stock: { timber: START.timber, planks: 0, coal: 0, iron: 0, gold: 0, oil: 0 },
    alerts: [],
    crisis: null,
    crisisCooldown: 4,
    grantCooldown: 0,
    missionWon: false,
    freeForm: false,
    sanctuaryFound: false,
    discoveries: [],
    pois: [],
    islandEvent: null,
    eventCooldown: 10,
    diplomatMediated: false,
    season: 'dry',
    seasonCycles: 0,
    quests: [],
    questsCompleted: 0,
    bonuses: { batFood: 0, surveyScale: 1, fishingBonus: 0, foodYieldScale: 1, upkeepDiscount: 0 },
    nextId: 10,
    cycleProgress: 0,
    lastCycle: {
      income: MISSION_STIPEND,
      upkeep: agents.reduce((sum, agent) => sum + agent.upkeep, 0) + UPKEEP.hq,
      timberHarvested: 0,
      lodgeIncome: 0,
      grant: 0,
      exportIncome: 0,
      sawmillPlanks: 0,
      mineOutput: 0,
      stipend: MISSION_STIPEND,
      wages: agents.reduce((sum, agent) => sum + agent.upkeep, 0),
      hqUpkeep: UPKEEP.hq,
      buildingUpkeep: 0,
      poiIncome: 0,
      sawmillIncome: 0,
      mineIncome: 0,
      poiEcoIncome: 0,
      poiExploitIncome: 0,
      questGrant: 0,
      wageScout: agents.find((agent) => agent.role === 'scout')?.upkeep ?? 0,
      wageBuilder: agents.find((agent) => agent.role === 'builder')?.upkeep ?? 0,
      wageEnvoy: agents.find((agent) => agent.role === 'envoy')?.upkeep ?? 0,
      sanctuaryUpkeep: 0,
      degradedPenalty: 0,
      upkeepDiscount: 0,
      bioMultiplier: 0.5 + START.biodiversity / 100,
    },
    accMs: 0,
    pendingGrant: 0,
    lastOneTimeSpend: 0,
    lastOneTimeGain: 0,
    starterPaid: { survey: false, build: false, village: false },
  }
  const sim = Object.create(Simulation.prototype) as Simulation
  void sim
  // aggregates filled after first refresh via constructor path
  let health = 0
  let bio = 0
  let n = 0
  for (const tile of state.tiles) {
    if (!isLand(tile.kind)) continue
    health += tile.forestHealth
    bio += tile.biodiversity
    n++
  }
  state.forestHealth = n ? Math.round(health / n) : 0
  state.biodiversity = n ? Math.round(bio / n) : 0
  bootstrapPois(state)
  refreshBuildingVision(state)
  discoverExploredPois(state)
  return state
}

function bootstrapPois(state: SimState): void {
  state.pois = []
  for (const tile of state.tiles) {
    if (!tile.feature) continue
    state.pois.push({
      id: `poi-${tile.feature}-${tile.x}-${tile.y}`,
      kind: tile.feature,
      x: tile.x,
      y: tile.y,
      phase: 'hidden',
      pressure: 0,
      health: tile.featureHealth || 80,
      intel: false,
    })
    tile.discovered = false
  }
}

function discoverExploredPois(state: SimState): void {
  for (const poi of state.pois) {
    const tile = state.tiles[poi.y * state.width + poi.x]
    if (!tile?.explored || poi.phase !== 'hidden') continue
    poi.phase = 'discovered'
    tile.discovered = true
    tile.surveyed = true
    if (!state.discoveries.includes(poi.kind)) state.discoveries.push(poi.kind)
    state.quests = unlockQuest(state.quests, poi.kind, poi.id)
  }
}

function makeAgent(id: string, catalogId: string, x: number, y: number): Agent {
  const catalog = catalogById(catalogId)
  const skills = catalog
    ? Object.fromEntries(catalog.skills.map((skill) => [skill, 50]))
    : { exploration: 50 }
  const role = catalog?.role ?? 'scout'
  return {
    id,
    catalogId,
    name: catalog?.name ?? catalogId,
    role,
    skills,
    x,
    y,
    path: [],
    tasks: [],
    progress: 0,
    progressMax: 0,
    moving: false,
    upkeep: wageFor(skills),
  }
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n))
}

export function tileIndex(x: number, y: number, width: number): number {
  return idx(x, y, width)
}

export function getTile(state: SimState, x: number, y: number): Tile | undefined {
  return tileAt(state.tiles, x, y)
}

export { canWalk }
