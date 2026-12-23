import { GAME_CONFIG } from '../config.ts'
import {
  BUILD_COST,
  CYCLE_TICKS,
  MAX_QUEUE,
  MOVE_TICKS,
  SAVE_VERSION,
  START,
  TASK_TICKS,
  TICK_MS,
  UPKEEP,
} from './constants.ts'
import { generateIsland, revealAround } from './mapgen.ts'
import {
  canWalk,
  chebyshev,
  findPath,
  idx,
  isLand,
  isReachable,
  reachableKeys,
  tileAt,
} from './pathfinding.ts'
import { migrateState } from './save.ts'
import { mulberry32 } from './rng.ts'
import type {
  Agent,
  AgentRole,
  AlertKind,
  Building,
  BuildingKind,
  CommandResult,
  CrisisChoice,
  DispatchRequest,
  EligibleTile,
  Priority,
  SimState,
  Speed,
  TaskKind,
  Tile,
} from './types.ts'

const BUILDABLE: BuildingKind[] = ['logging_camp', 'eco_lodge', 'ranger_station', 'road']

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
    if (agent.tasks.length >= MAX_QUEUE) return { ok: false, reason: 'err.queue_full' }
    const tile = tileAt(this.state.tiles, req.x, req.y)
    if (!tile) return { ok: false, reason: 'err.bad_tile' }
    const check = this.validateTask(agent, req, tile)
    if (!check.ok) return check
    if (req.kind === 'build' && req.buildingKind) {
      const cost = BUILD_COST[req.buildingKind as keyof typeof BUILD_COST]
      if (!cost) return { ok: false, reason: 'err.bad_build' }
      if (this.state.emu < cost.emu || this.state.timber < cost.timber) {
        return { ok: false, reason: 'err.cannot_afford' }
      }
      this.state.emu -= cost.emu
      this.state.timber -= cost.timber
    }
    if (req.kind === 'upgrade') {
      if (this.state.emu < 50 || this.state.timber < 4) return { ok: false, reason: 'err.cannot_afford' }
      this.state.emu -= 50
      this.state.timber -= 4
    }
    agent.tasks.push({
      id: this.nextId('task'),
      kind: req.kind,
      x: req.x,
      y: req.y,
      buildingKind: req.buildingKind,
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
    const reachable = reachableKeys(this.state.tiles, this.state.buildings, agent.role, agent)
    const out: EligibleTile[] = []
    for (const tile of this.state.tiles) {
      const actions = this.actionsFor(agent, tile)
      if (actions.length === 0) continue
      out.push({
        x: tile.x,
        y: tile.y,
        actions,
        reachable: isReachable(reachable, tile.x, tile.y),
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
    const path = findPath(this.state.tiles, this.state.buildings, agent.role, agent, task)
    if (!path) {
      this.pushAlert('site_stall', task.x, task.y)
      agent.tasks.shift()
      this.beginTask(agent)
      return
    }
    agent.path = path
    agent.moving = path.length > 0
    agent.progress = 0
    agent.progressMax = TASK_TICKS[task.kind]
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
            if (agent.role === 'scout') revealAround(this.state.tiles, agent.x, agent.y, 2)
          }
          if (agent.path.length === 0) {
            agent.moving = false
            agent.progress = 0
            agent.progressMax = TASK_TICKS[task.kind]
          }
        }
        continue
      }
      agent.progress += 1
      if (agent.progress >= agent.progressMax) {
        this.completeTask(agent, task.kind, task.x, task.y, task.buildingKind)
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
  ): void {
    const tile = tileAt(this.state.tiles, x, y)
    if (!tile) return
    if (kind === 'explore') {
      revealAround(this.state.tiles, x, y, 3)
      tile.explored = true
      if (tile.hiddenSite && !tile.discovered) {
        tile.discovered = true
        this.state.discoveries.push(tile.hiddenSite)
        this.pushAlert('discovery', x, y)
        if (tile.hiddenSite === 'sanctuary') this.state.sanctuaryFound = true
        if (tile.hiddenSite === 'orchids') {
          tile.biodiversity = 100
          this.state.emu += 40
        }
      }
    } else if (kind === 'survey') {
      tile.forestHealth = clamp(tile.forestHealth + 4, 0, 100)
      tile.biodiversity = clamp(tile.biodiversity + 6, 0, 100)
      revealAround(this.state.tiles, x, y, 1)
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
      })
      if (buildingKind === 'road' && tile.kind === 'jungle') tile.explored = true
      this.pushAlert('build_complete', x, y)
    } else if (kind === 'upgrade') {
      const building = this.state.buildings.find((b) => b.x === x && b.y === y && b.kind !== 'road')
      if (building) building.level += 1
      this.pushAlert('build_complete', x, y)
    } else if (kind === 'train_village') {
      this.state.village.training = Math.min(4, this.state.village.training + 1)
      this.state.village.trust = clamp(this.state.village.trust + 4, 0, 100)
      this.state.village.food = clamp(this.state.village.food + 8, 0, 140)
    } else if (kind === 'build_trust') {
      this.state.village.trust = clamp(this.state.village.trust + 9, 0, 100)
      this.state.village.happiness = clamp(this.state.village.happiness + 6, 0, 100)
    } else if (kind === 'negotiate_grant') {
      if (this.state.grantCooldown <= 0 && this.state.village.trust >= 50 && this.state.biodiversity >= 55) {
        const grant = 70 + this.state.village.training * 8
        this.state.emu += grant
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
    const stats = { income: 0, upkeep: 0, timberHarvested: 0, lodgeIncome: 0, grant: 0 }
    if (this.state.grantCooldown > 0) this.state.grantCooldown -= 1
    if (this.state.crisisCooldown > 0) this.state.crisisCooldown -= 1

    this.flowResources()

    for (const agent of this.state.agents) {
      stats.upkeep += agent.upkeep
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
      const harvest = Math.min(3 + camp.level, remaining)
      this.harvest(groves, harvest)
      this.state.timber += harvest
      stats.timberHarvested += harvest
      this.degradeAround(camp.x, camp.y, 2, 3 + camp.level, 2, 4)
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
      this.restoreAround(ranger.x, ranger.y, 3, 4 + ranger.level, 3, 5)
      ranger.stalled = false
      ranger.stallReason = null
    }

    const hqUpkeep = UPKEEP.hq
    if (this.state.emu >= hqUpkeep) {
      this.state.emu -= hqUpkeep
      stats.upkeep += hqUpkeep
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
    this.state.lastCycle = stats
    this.state.emu = Math.max(0, Math.round(this.state.emu))
  }

  private flowResources(): void {
    const village = this.state.village
    const foodGain = 5 + village.training * 3 + this.villages().length * 2
    village.food = clamp(village.food + foodGain, 0, 140)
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
    v.labor = 6 + v.training * 3 + this.villages().length * 3
    v.happiness = clamp(Math.round((v.trust + v.prosperity + Math.min(100, v.food)) / 3), 0, 100)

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
        tile.forestHealth = clamp(tile.forestHealth + 0.25, 0, 100)
        if (tile.pollution < 10) tile.biodiversity = clamp(tile.biodiversity + 0.15, 0, 100)
      }
    }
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
    this.state.biodiversity = n ? Math.round(bio / n) : 0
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
    if (!actions.includes(req.kind)) return { ok: false, reason: 'err.ineligible' }
    if (req.kind === 'build') {
      if (!req.buildingKind || !BUILDABLE.includes(req.buildingKind)) {
        return { ok: false, reason: 'err.bad_build' }
      }
    }
    const path = findPath(this.state.tiles, this.state.buildings, agent.role, agent, tile)
    if (!path) return { ok: false, reason: 'err.unreachable' }
    return { ok: true }
  }

  private actionsFor(agent: Agent, tile: Tile): TaskKind[] {
    const building = this.state.buildings.find((b) => b.x === tile.x && b.y === tile.y && b.kind !== 'road')
    const road = this.state.buildings.find((b) => b.x === tile.x && b.y === tile.y && b.kind === 'road')
    const actions: TaskKind[] = []
    if (agent.role === 'scout') {
      if (tile.kind === 'jungle' || !tile.explored || (tile.hiddenSite && !tile.discovered)) {
        actions.push('explore')
      }
      if (tile.explored && (tile.kind === 'forest' || tile.kind === 'jungle' || tile.kind === 'grass')) {
        actions.push('survey')
      }
      if (tile.explored && (tile.kind === 'clearing' || tile.kind === 'grass' || tile.forestHealth < 50)) {
        actions.push('reforest')
      }
    }
    if (agent.role === 'builder') {
      const occupied = Boolean(building)
      const canPlace =
        this.canBuildOn(tile, 'logging_camp') ||
        this.canBuildOn(tile, 'eco_lodge') ||
        this.canBuildOn(tile, 'ranger_station') ||
        this.canBuildOn(tile, 'road')
      if (!occupied && canPlace) actions.push('build')
      if (building && building.kind !== 'village' && building.level < 3) actions.push('upgrade')
      void road
    }
    if (agent.role === 'envoy') {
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
    if (!tile.explored) return false
    if (tile.kind === 'ocean' || tile.kind === 'river' || tile.kind === 'rock' || tile.kind === 'jungle') return false
    if (kind === 'logging_camp') return tile.kind === 'forest' || tile.kind === 'clearing' || tile.kind === 'grass'
    if (kind === 'eco_lodge') return tile.kind === 'sand' || tile.kind === 'grass' || tile.kind === 'clearing' || tile.kind === 'forest'
    if (kind === 'ranger_station') return tile.kind === 'forest' || tile.kind === 'grass' || tile.kind === 'clearing'
    return false
  }

  eligibleBuildTiles(kind: BuildingKind): EligibleTile[] {
    const builder = this.state.agents.find((a) => a.role === 'builder')
    if (!builder) return []
    const reachable = reachableKeys(this.state.tiles, this.state.buildings, 'builder', builder)
    return this.state.tiles
      .filter((t) => this.canBuildOn(t, kind))
      .map((t) => ({
        x: t.x,
        y: t.y,
        actions: ['build'] as TaskKind[],
        reachable: isReachable(reachable, t.x, t.y),
      }))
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

  private pushAlert(kind: AlertKind, x?: number, y?: number, buildingId?: string): void {
    const recent = this.state.alerts[this.state.alerts.length - 1]
    if (recent && recent.kind === kind && this.state.tick - recent.tick < 8) return
    this.state.alerts.push({
      id: this.nextId('alert'),
      kind,
      tick: this.state.tick,
      x,
      y,
      buildingId,
    })
    if (this.state.alerts.length > 24) this.state.alerts.shift()
  }

  private nextId(prefix: string): string {
    this.state.nextId += 1
    return `${prefix}-${this.state.nextId}`
  }
}

function createInitialState(seed: number, size: number): SimState {
  const island = generateIsland(seed, size)
  const agents: Agent[] = [
    makeAgent('scout-1', 'scout', island.hq.x, island.hq.y, UPKEEP.scout),
    makeAgent('builder-1', 'builder', island.hq.x, island.hq.y, UPKEEP.builder),
    makeAgent('envoy-1', 'envoy', island.hq.x, island.hq.y, UPKEEP.envoy),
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
    village: {
      food: START.food,
      foodNeed: 5,
      labor: 8,
      laborUsed: 0,
      prosperity: 46,
      trust: START.trust,
      training: 0,
      happiness: 58,
    },
    alerts: [],
    crisis: null,
    crisisCooldown: 4,
    grantCooldown: 0,
    missionWon: false,
    freeForm: false,
    sanctuaryFound: false,
    discoveries: [],
    nextId: 10,
    cycleProgress: 0,
    lastCycle: { income: 0, upkeep: 0, timberHarvested: 0, lodgeIncome: 0, grant: 0 },
    accMs: 0,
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
  return state
}

function makeAgent(id: string, role: AgentRole, x: number, y: number, upkeep: number): Agent {
  return {
    id,
    role,
    x,
    y,
    path: [],
    tasks: [],
    progress: 0,
    progressMax: 0,
    moving: false,
    upkeep,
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
