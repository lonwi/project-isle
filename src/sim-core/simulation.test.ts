import { describe, expect, it } from 'vitest'
import { CYCLE_TICKS, LABOR_POP, MAX_STAFF } from './constants.ts'
import { terrainChunkGrid } from './chunks.ts'
import { findPath } from './pathfinding.ts'
import { deserializeState, serializeState } from './save.ts'
import { isReforestEligible, Simulation } from './simulation.ts'
import type { BuildingKind, Tile } from './types.ts'

function runTicks(sim: Simulation, n: number): void {
  sim.setSpeed(1)
  for (let i = 0; i < n; i++) sim.tick()
}

function runCycles(sim: Simulation, n: number): void {
  runTicks(sim, n * CYCLE_TICKS)
}

function findBuildTile(sim: Simulation, kind: BuildingKind): Tile {
  const state = sim.getState()
  const tiles = sim.eligibleBuildTiles(kind).filter((t) => t.reachable)
  const ranked = [...tiles].sort((a, b) => nearbyTimber(state, b.x, b.y) - nearbyTimber(state, a.x, a.y))
  const pick = kind === 'logging_camp' ? ranked.find((t) => nearbyTimber(state, t.x, t.y) > 0) ?? ranked[0] : ranked[0]
  const tile = state.tiles.find((t) => t.x === pick?.x && t.y === pick?.y)
  if (!tile) throw new Error(`no build tile for ${kind}`)
  return tile
}

function nearbyTimber(state: ReturnType<Simulation['getState']>, x: number, y: number): number {
  return state.tiles
    .filter((tile) => Math.max(Math.abs(tile.x - x), Math.abs(tile.y - y)) <= 3)
    .reduce((sum, tile) => sum + tile.timber, 0)
}

function finishAgent(sim: Simulation, agentId: string, limit = 2400): void {
  for (let i = 0; i < limit; i++) {
    const agent = sim.getState().agents.find((a) => a.id === agentId)
    if (!agent || agent.tasks.length === 0) return
    sim.tick()
  }
  throw new Error(`agent ${agentId} did not finish`)
}

function landConnected(sim: Simulation): boolean {
  const state = sim.getState()
  const hq = state.buildings.find((b) => b.kind === 'hq')!
  const villages = state.buildings.filter((b) => b.kind === 'village')
  const seen = new Set<string>([`${hq.x},${hq.y}`])
  const queue = [{ x: hq.x, y: hq.y }]
  while (queue.length > 0) {
    const cur = queue.shift()!
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = cur.x + dx
      const y = cur.y + dy
      const tile = state.tiles[y * state.width + x]
      if (!tile || tile.kind === 'ocean' || tile.kind === 'river') continue
      const key = `${x},${y}`
      if (seen.has(key)) continue
      seen.add(key)
      queue.push({ x, y })
    }
  }
  return villages.every((v) => seen.has(`${v.x},${v.y}`))
}

describe('sim-core', () => {
  it('starts a deterministic island with three agents and village pillars', () => {
    const a = new Simulation(1995)
    const b = new Simulation(1995)
    expect(a.getState().tiles.map((t) => t.kind).join(',')).toBe(b.getState().tiles.map((t) => t.kind).join(','))
    expect(a.getState().agents).toHaveLength(3)
    expect(a.getState().buildings.some((bldg) => bldg.kind === 'hq')).toBe(true)
    expect(a.getState().buildings.some((bldg) => bldg.kind === 'village')).toBe(true)
    expect(a.getState().emu).toBeGreaterThan(0)
    expect(a.getState().tiles.some((t) => t.timber > 0)).toBe(true)
    expect(a.getState().tiles.some((t) => t.hiddenSite === 'sanctuary')).toBe(true)
    expect(a.getState().width).toBe(96)
    expect(a.getState().tiles).toHaveLength(96 * 96)
    expect(a.getState().tiles.some((tile) => tile.explored)).toBe(true)
    expect(a.getState().tiles.some((tile) => !tile.explored)).toBe(true)
  })

  it('generates a 96×96 island and 16×16 chunk metadata', () => {
    const started = performance.now()
    const sim = new Simulation(1995, 96)
    const elapsed = performance.now() - started
    const state = sim.getState()
    const land = state.tiles.filter((t) => t.kind !== 'ocean')
    const ocean = state.tiles.filter((t) => t.kind === 'ocean')
    expect(land.length).toBeGreaterThan(1200)
    expect(ocean.length).toBeGreaterThan(400)
    expect(state.tiles.some((t) => t.kind === 'river')).toBe(true)
    expect(state.tiles.some((t) => t.kind === 'sand')).toBe(true)
    expect(state.tiles.some((t) => t.kind === 'jungle')).toBe(true)
    expect(state.tiles.some((t) => t.deposit === 'coal' || t.deposit === 'gold')).toBe(true)
    expect(state.buildings.filter((b) => b.kind === 'village').length).toBeGreaterThanOrEqual(2)
    expect(landConnected(sim)).toBe(true)
    const hq = state.buildings.find((b) => b.kind === 'hq')!
    const sanctuary = state.tiles.find((t) => t.hiddenSite === 'sanctuary')!
    expect(Math.hypot(sanctuary.x - hq.x, sanctuary.y - hq.y)).toBeGreaterThan(10)
    expect(sanctuary.discovered).toBe(false)
    const grid = terrainChunkGrid(state.width, state.height)
    expect(grid.chunk).toBe(16)
    expect(grid.cols).toBe(6)
    expect(grid.rows).toBe(6)
    expect(elapsed).toBeLessThan(800)
  })

  it('supports 48 and 128 island presets', () => {
    expect(new Simulation(7, 48).getState().tiles).toHaveLength(48 * 48)
    const large = new Simulation(7, 128)
    expect(large.getState().width).toBe(128)
    expect(terrainChunkGrid(128, 128).cols).toBe(8)
    const t0 = performance.now()
    for (let i = 0; i < 40; i++) large.tick()
    expect(performance.now() - t0).toBeLessThan(800)
  })

  it('does not advance ticks or agent work while paused', () => {
    const sim = new Simulation(1995)
    const scout = sim.getState().agents.find((a) => a.role === 'scout')!
    const jungle = sim.getState().tiles.find((t) => t.kind === 'jungle')!
    expect(sim.dispatch({ agentId: scout.id, kind: 'explore', x: jungle.x, y: jungle.y }).ok).toBe(true)
    sim.setSpeed(0)
    const tick = sim.getState().tick
    const progress = sim.getState().agents[0].progress
    sim.advance(2000)
    sim.tick()
    expect(sim.getState().tick).toBe(tick)
    expect(sim.getState().agents[0].progress).toBe(progress)
    expect(sim.getState().agents[0].tasks).toHaveLength(1)
  })

  it('queues up to three tasks and rejects a fourth', () => {
    const sim = new Simulation(1995)
    const scout = sim.getState().agents.find((a) => a.role === 'scout')!
    const jungle = sim.getState().tiles.filter((t) => t.kind === 'jungle').slice(0, 4)
    expect(jungle.length).toBe(4)
    for (let i = 0; i < 3; i++) {
      expect(sim.dispatch({ agentId: scout.id, kind: 'explore', x: jungle[i].x, y: jungle[i].y }).ok).toBe(true)
    }
    const fourth = sim.dispatch({ agentId: scout.id, kind: 'explore', x: jungle[3].x, y: jungle[3].y })
    expect(fourth.ok).toBe(false)
    if (!fourth.ok) expect(fourth.reason).toBe('err.queue_full')
    expect(sim.getState().agents.find((a) => a.id === scout.id)?.tasks).toHaveLength(3)
  })

  it('reveals hidden discoveries after the scout reaches them', () => {
    const sim = new Simulation(1995)
    sim.setSpeed(1)
    const scout = sim.getState().agents.find((a) => a.role === 'scout')!
    const site = sim.getState().tiles.find((t) => t.hiddenSite === 'orchids')!
    expect(site.explored).toBe(false)
    expect(site.discovered).toBe(false)
    expect(sim.dispatch({ agentId: scout.id, kind: 'explore', x: site.x, y: site.y }).ok).toBe(true)
    finishAgent(sim, scout.id)
    const after = sim.getState().tiles.find((t) => t.x === site.x && t.y === site.y)!
    expect(after.discovered).toBe(true)
    expect(sim.getState().discoveries).toContain('orchids')
  })

  it('lets agents enter a logging clearing and still reforest it', () => {
    const sim = new Simulation(1995)
    const builder = sim.getState().agents.find((a) => a.role === 'builder')!
    const scout = sim.getState().agents.find((a) => a.role === 'scout')!
    const clearing = sim.getState().tiles.find((t) => t.kind === 'clearing')!
    expect(findPath(sim.getState().tiles, sim.getState().buildings, builder.role, builder, clearing)).not.toBeNull()
    expect(sim.inspectMove(builder.id, clearing.x, clearing.y)).toBeNull()
    expect(sim.dispatch({ agentId: scout.id, kind: 'reforest', x: clearing.x, y: clearing.y }).ok).toBe(true)
    const envoy = sim.getState().agents.find((a) => a.role === 'envoy')!
    const deep = sim.getState().tiles.find((tile) => {
      if (tile.kind !== 'jungle') return false
      return sim.inspectMove(envoy.id, tile.x, tile.y) === 'err.jungle_needs_explore'
    })
    expect(deep).toBeTruthy()
  })

  it('unlocks unskilled labor only at village population 140', () => {
    const sim = new Simulation(1995)
    expect(sim.getState().village.population).toBeLessThan(LABOR_POP)
    expect(sim.getState().village.unskilledLabor).toBe(0)
    sim.getState().village.population = 120
    runCycles(sim, 1)
    expect(sim.getState().village.population).toBeLessThan(LABOR_POP)
    expect(sim.getState().village.unskilledLabor).toBe(0)
    sim.getState().village.population = 140
    sim.getState().village.food = 90
    runCycles(sim, 1)
    expect(sim.getState().village.population).toBeGreaterThanOrEqual(LABOR_POP)
    expect(sim.getState().village.unskilledLabor).toBeGreaterThan(0)
  })

  it('runs sawmill and warehouse internal versus export flows', () => {
    const sim = new Simulation(1995)
    sim.setSpeed(1)
    const builder = sim.getState().agents.find((a) => a.role === 'builder')!
    const millSite = findBuildTile(sim, 'sawmill')
    expect(
      sim.dispatch({
        agentId: builder.id,
        kind: 'build',
        x: millSite.x,
        y: millSite.y,
        buildingKind: 'sawmill',
      }).ok,
    ).toBe(true)
    finishAgent(sim, builder.id)
    sim.getState().timber = 40
    const mill = sim.getState().buildings.find((b) => b.kind === 'sawmill')!
    sim.setWarehouseMode(mill.id, 'internal')
    runCycles(sim, 1)
    expect(sim.getState().stock.planks).toBeGreaterThan(0)
    const planks = sim.getState().stock.planks
    sim.setWarehouseMode(mill.id, 'export')
    const emuBefore = sim.getState().emu
    runCycles(sim, 1)
    expect(sim.getState().stock.planks).toBe(planks)
    expect(sim.getState().lastCycle.exportIncome).toBeGreaterThan(0)
    expect(sim.getState().emu).toBeGreaterThan(emuBefore - 30)

    const warehouseSite = findBuildTile(sim, 'warehouse')
    sim.dispatch({
      agentId: builder.id,
      kind: 'build',
      x: warehouseSite.x,
      y: warehouseSite.y,
      buildingKind: 'warehouse',
    })
    finishAgent(sim, builder.id)
    const warehouse = sim.getState().buildings.find((b) => b.kind === 'warehouse')!
    sim.getState().timber = 30
    sim.setWarehouseMode(warehouse.id, 'internal')
    const timberInternal = sim.getState().timber
    runCycles(sim, 1)
    expect(sim.getState().timber).toBeGreaterThan(timberInternal - 12)
    sim.setWarehouseMode(warehouse.id, 'export')
    sim.getState().timber = 30
    runCycles(sim, 1)
    expect(sim.getState().lastCycle.exportIncome).toBeGreaterThan(0)
  }, 15000)

  it('enforces Agent HQ hire and training limits', () => {
    const sim = new Simulation(1995)
    expect(sim.getState().roster).toHaveLength(10)
    expect(sim.hireAgent('dee-jarvis').ok).toBe(true)
    expect(sim.getState().agents).toHaveLength(4)
    expect(sim.hireAgent('dee-jarvis').ok).toBe(false)
    const hq = sim.getState().buildings.find((b) => b.kind === 'hq')!
    const trainee = sim.getState().agents.find((a) => a.id === 'scout-1')!
    expect(trainee.x).toBe(hq.x)
    const before = trainee.skills.exploration ?? 0
    expect(sim.trainAgent('scout-1').ok).toBe(true)
    expect(sim.getState().agents.find((a) => a.id === 'scout-1')!.skills.exploration).toBeGreaterThan(before)
    const hired = ['karen-krelin', 'marty-henson', 'emma-herby', 'ian-banwell', 'doug-hammer', 'iain-mcneil']
    for (const id of hired) {
      sim.getState().emu = 400
      expect(sim.hireAgent(id).ok).toBe(true)
    }
    expect(sim.getState().agents).toHaveLength(MAX_STAFF)
    sim.getState().emu = 400
    expect(sim.hireAgent('karen-krelin').ok).toBe(false)
  })

  it('harvests finite timber, warns, then stops camp upkeep waste when depleted', () => {
    const sim = new Simulation(1995)
    sim.setSpeed(1)
    const builder = sim.getState().agents.find((a) => a.role === 'builder')!
    const site = findBuildTile(sim, 'logging_camp')
    const timberBefore = sim.getState().tiles.reduce((s, t) => s + t.timber, 0)
    expect(
      sim.dispatch({
        agentId: builder.id,
        kind: 'build',
        x: site.x,
        y: site.y,
        buildingKind: 'logging_camp',
      }).ok,
    ).toBe(true)
    finishAgent(sim, builder.id)
    expect(sim.getState().buildings.some((b) => b.kind === 'logging_camp')).toBe(true)

    runCycles(sim, 2)
    const harvested = sim.getState().tiles.reduce((s, t) => s + t.timber, 0)
    expect(harvested).toBeLessThan(timberBefore)
    expect(sim.getState().lastCycle.timberHarvested).toBeGreaterThan(0)

    for (const tile of sim.getState().tiles) {
      tile.timber = 0
    }
    const emuBefore = sim.getState().emu
    runCycles(sim, 1)
    const camp = sim.getState().buildings.find((b) => b.kind === 'logging_camp')!
    expect(camp.active).toBe(false)
    expect(camp.stallReason).toBe('timber_depleted')
    expect(sim.getState().alerts.some((a) => a.kind === 'timber_depleted')).toBe(true)
    expect(sim.getState().lastCycle.timberHarvested).toBe(0)
    expect(sim.getState().emu).toBeGreaterThanOrEqual(emuBefore - 20)
  })

  it('lets an eco-lodge earn budget from nearby forest health and biodiversity', () => {
    const sim = new Simulation(1995)
    sim.setSpeed(1)
    const builder = sim.getState().agents.find((a) => a.role === 'builder')!
    const site = findBuildTile(sim, 'eco_lodge')
    expect(
      sim.dispatch({
        agentId: builder.id,
        kind: 'build',
        x: site.x,
        y: site.y,
        buildingKind: 'eco_lodge',
      }).ok,
    ).toBe(true)
    finishAgent(sim, builder.id)
    runCycles(sim, 1)
    expect(sim.getState().lastCycle.lodgeIncome).toBeGreaterThan(0)
    expect(sim.getState().buildings.some((b) => b.kind === 'eco_lodge')).toBe(true)
  })

  it('degrades ecology around logging and restores it with a ranger station', () => {
    const sim = new Simulation(1995)
    sim.setSpeed(1)
    const builder = sim.getState().agents.find((a) => a.role === 'builder')!
    const campSite = findBuildTile(sim, 'logging_camp')
    sim.dispatch({
      agentId: builder.id,
      kind: 'build',
      x: campSite.x,
      y: campSite.y,
      buildingKind: 'logging_camp',
    })
    finishAgent(sim, builder.id)
    const healthBefore = averageHealth(sim, campSite.x, campSite.y)
    runCycles(sim, 3)
    const healthAfterLog = averageHealth(sim, campSite.x, campSite.y)
    expect(healthAfterLog).toBeLessThan(healthBefore)

    const rangerSite = findBuildTile(sim, 'ranger_station')
    sim.dispatch({
      agentId: builder.id,
      kind: 'build',
      x: rangerSite.x,
      y: rangerSite.y,
      buildingKind: 'ranger_station',
    })
    finishAgent(sim, builder.id)
    const rangerHealthBefore = averageHealth(sim, rangerSite.x, rangerSite.y)
    runCycles(sim, 2)
    expect(averageHealth(sim, rangerSite.x, rangerSite.y)).toBeGreaterThan(rangerHealthBefore)
  })

  it('drops village trust when pollution reaches the settlement', () => {
    const sim = new Simulation(1995)
    sim.setSpeed(1)
    const village = sim.getState().buildings.find((b) => b.kind === 'village')!
    const trustBefore = sim.getState().village.trust
    for (const tile of sim.getState().tiles) {
      if (Math.max(Math.abs(tile.x - village.x), Math.abs(tile.y - village.y)) <= 3) {
        tile.pollution = 40
      }
    }
    runCycles(sim, 1)
    expect(sim.getState().village.trust).toBeLessThan(trustBefore)
  })

  it('lets the builder and envoy reach a fresh island worksite and village', () => {
    const sim = new Simulation(1995, 48)
    const builder = sim.getState().agents.find((a) => a.role === 'builder')!
    const envoy = sim.getState().agents.find((a) => a.role === 'envoy')!
    const site = findBuildTile(sim, 'logging_camp')
    const village = sim.getState().buildings.find((b) => b.kind === 'village')!
    expect(
      sim.dispatch({
        agentId: builder.id,
        kind: 'build',
        x: site.x,
        y: site.y,
        buildingKind: 'logging_camp',
      }).ok,
    ).toBe(true)
    expect(sim.dispatch({ agentId: envoy.id, kind: 'train_village', x: village.x, y: village.y }).ok).toBe(true)
  })

  it('raises trust and training when the envoy works with the village', () => {
    const sim = new Simulation(1995)
    sim.setSpeed(1)
    const envoy = sim.getState().agents.find((a) => a.role === 'envoy')!
    const village = sim.getState().buildings.find((b) => b.kind === 'village')!
    const trustBefore = sim.getState().village.trust
    expect(sim.dispatch({ agentId: envoy.id, kind: 'train_village', x: village.x, y: village.y }).ok).toBe(true)
    finishAgent(sim, envoy.id)
    expect(sim.getState().village.training).toBe(1)
    expect(sim.getState().village.trust).toBeGreaterThan(trustBefore)
  })

  it('keeps a fresh idle island solvent and reports only recurring budget flow', () => {
    const sim = new Simulation(1995)
    const start = sim.getState().emu
    expect(start).toBeGreaterThanOrEqual(450)
    expect(sim.getState().agents.every((agent) => agent.upkeep >= 2 && agent.upkeep <= 3)).toBe(true)
    expect(sim.recurringBudgetDelta()).toBeGreaterThanOrEqual(0)
    expect(sim.recurringBudgetDelta()).toBeLessThanOrEqual(4)
    runCycles(sim, 10)
    const idle = sim.getState()
    expect(idle.emu).toBeGreaterThan(start - 20)
    expect(idle.lastCycle.stipend).toBeGreaterThanOrEqual(10)
    expect(sim.recurringBudgetDelta()).toBeGreaterThanOrEqual(-1)
    expect(sim.recurringBudgetDelta()).toBeLessThanOrEqual(4)

    const beforeHire = sim.getState().emu
    expect(sim.hireAgent('karen-krelin').ok).toBe(true)
    expect(sim.getState().emu).toBe(beforeHire - 40)
    expect(sim.getState().lastOneTimeSpend).toBe(40)
    runCycles(sim, 1)
    const recurring = sim.recurringBudgetDelta()
    expect(recurring).toBe(sim.getState().lastCycle.income + sim.getState().lastCycle.grant - sim.getState().lastCycle.upkeep)
    expect(Math.abs(recurring)).toBeLessThan(40)
    expect(sim.getState().lastCycle.upkeep).toBeLessThan(20)
  })

  it('reports build placement reasons and survey findings', () => {
    const sim = new Simulation(1995)
    const hq = sim.getState().buildings.find((building) => building.kind === 'hq')!
    expect(sim.buildPlacement('sawmill', hq.x, hq.y)).toEqual({ valid: false, reason: 'build.reason.occupied' })
    const ocean = sim.getState().tiles.find((tile) => tile.kind === 'ocean')!
    expect(sim.buildPlacement('logging_camp', ocean.x, ocean.y).reason).toBe('build.reason.terrain')
    const barrenGrass = sim.getState().tiles.find((tile) => tile.kind === 'grass' && nearbyTimber(sim.getState(), tile.x, tile.y) === 0 && !sim.getState().buildings.some((building) => building.x === tile.x && building.y === tile.y))
    if (barrenGrass) expect(sim.buildPlacement('logging_camp', barrenGrass.x, barrenGrass.y).reason).toBe('build.reason.forest')
    const site = findBuildTile(sim, 'sawmill')
    expect(sim.buildPlacement('sawmill', site.x, site.y).valid).toBe(true)
    const jungle = sim.getState().tiles.find((tile) => tile.kind === 'jungle' && !tile.surveyed)!
    expect(sim.surveyFindings(jungle.x, jungle.y)).toMatch(/empty:|:/)
  })

  it('roundtrips a save snapshot', () => {
    const sim = new Simulation(1995)
    runTicks(sim, 12)
    const raw = serializeState(sim.snapshot())
    const loaded = Simulation.fromState(deserializeState(raw))
    expect(loaded.getState().tick).toBe(sim.getState().tick)
    expect(loaded.getState().emu).toBe(sim.getState().emu)
    expect(loaded.getState().tiles).toHaveLength(sim.getState().tiles.length)
    expect(loaded.getState().width).toBe(96)
  })

  it('loads legacy v0.1 and v0.2 saves and rejects a broken map cleanly', () => {
    const legacy = new Simulation(1995, 28).snapshot()
    const raw = JSON.parse(serializeState(legacy)) as {
      version: number
      width?: number
      height?: number
      village: { population?: number }
      agents: { name?: string; skills?: unknown }[]
      tiles: { biome?: string; explored: boolean }[]
    }
    raw.version = 1
    delete raw.width
    delete raw.height
    delete raw.village.population
    for (const agent of raw.agents) {
      delete agent.name
      delete agent.skills
    }
    for (const tile of raw.tiles) {
      delete tile.biome
      tile.explored = false
    }
    const migrated = deserializeState(JSON.stringify(raw))
    expect(migrated.width).toBe(28)
    expect(migrated.tiles).toHaveLength(28 * 28)
    expect(migrated.version).toBe(6)
    expect(migrated.village.population).toBeGreaterThan(0)
    expect(migrated.agents[0].name).toBeTruthy()
    expect(migrated.tiles.every((tile) => tile.explored)).toBe(true)

    const v2 = new Simulation(1995, 48).snapshot()
    const raw2 = JSON.parse(serializeState(v2)) as { version: number }
    raw2.version = 2
    const migrated2 = deserializeState(JSON.stringify(raw2))
    expect(migrated2.version).toBe(6)
    expect(migrated2.width).toBe(48)

    expect(() => deserializeState(JSON.stringify({ version: 1, tiles: [{ x: 0 }], agents: [], buildings: [] }))).toThrow()
    expect(migrated.tiles.some((tile) => tile.feature === 'waterfall' || tile.feature === 'coral_reef')).toBe(true)
  })

  it('places waterfalls, bat caves, reefs, turtle sites, and fisheries', () => {
    const sim = new Simulation(1995)
    const tiles = sim.getState().tiles
    expect(tiles.some((tile) => tile.feature === 'waterfall')).toBe(true)
    expect(tiles.some((tile) => tile.feature === 'bat_cave')).toBe(true)
    expect(tiles.some((tile) => tile.feature === 'coral_reef' && tile.kind === 'ocean')).toBe(true)
    expect(tiles.some((tile) => tile.feature === 'turtle_beach' && tile.kind === 'sand')).toBe(true)
    expect(tiles.some((tile) => tile.feature === 'fishing_bank' && tile.kind === 'ocean')).toBe(true)
    expect(tiles.some((tile) => tile.feature === 'bauxite_pit')).toBe(true)
    expect(tiles.some((tile) => tile.feature === 'botanical_outpost')).toBe(true)
    expect(tiles.some((tile) => tile.feature === 'terrace_shrine')).toBe(true)
    expect(tiles.some((tile) => tile.feature === 'hot_springs')).toBe(true)
    const before = sim.getState().biodiversity
    const fall = tiles.find((tile) => tile.feature === 'waterfall')!
    const scout = sim.getState().agents.find((agent) => agent.role === 'scout')!
    const bank = sim.getState().tiles.find((tile) =>
      tile.kind !== 'ocean' &&
      tile.kind !== 'river' &&
      tile.kind !== 'sand' &&
      Math.max(Math.abs(tile.x - fall.x), Math.abs(tile.y - fall.y)) <= 1,
    )
    expect(bank).toBeTruthy()
    const survey = sim.dispatch({ agentId: scout.id, kind: 'survey', x: bank!.x, y: bank!.y })
    if (!survey.ok) expect(sim.dispatch({ agentId: scout.id, kind: 'explore', x: bank!.x, y: bank!.y }).ok).toBe(true)
    else expect(survey.ok).toBe(true)
    finishAgent(sim, scout.id)
    expect(sim.getState().tiles.find((tile) => tile.x === fall.x && tile.y === fall.y)?.discovered).toBe(true)
    expect(sim.getState().discoveries).toContain('waterfall')
    expect(sim.getState().biodiversity).toBeGreaterThanOrEqual(before)
  })

  it('threatens a bat colony when a mine sits nearby', () => {
    const sim = new Simulation(1995)
    const cave = sim.getState().tiles.find((tile) => tile.feature === 'bat_cave')!
    const health = cave.featureHealth
    sim.getState().buildings.push({
      id: 'coal-test',
      kind: 'coal_mine',
      x: cave.x,
      y: cave.y,
      level: 1,
      priority: 'normal',
      active: true,
      stalled: false,
      stallReason: null,
      mode: 'internal',
      villageStyle: null,
    })
    sim.setSpeed(1)
    for (let i = 0; i < 40; i++) sim.tick()
    const after = sim.getState().tiles.find((tile) => tile.x === cave.x && tile.y === cave.y)!
    expect(after.featureHealth).toBeLessThan(health)
  })

  it('marks clearings and grass as reforest-eligible and skips beaches', () => {
    const sim = new Simulation(1995)
    const clearing = sim.getState().tiles.find((tile) => tile.kind === 'clearing')!
    const grass = sim.getState().tiles.find((tile) => tile.kind === 'grass')!
    const sand = sim.getState().tiles.find((tile) => tile.kind === 'sand')!
    expect(isReforestEligible(clearing)).toBe(true)
    expect(isReforestEligible(grass)).toBe(true)
    expect(isReforestEligible(sand)).toBe(false)
    const scout = sim.getState().agents.find((agent) => agent.role === 'scout')!
    const actions = sim.getEligibleTiles(scout.id).find((tile) => tile.x === clearing.x && tile.y === clearing.y)
    expect(actions?.actions).toContain('reforest')
  })

  it('ignores a duplicate task for the same agent, kind, and tile', () => {
    const sim = new Simulation(1995)
    const scout = sim.getState().agents.find((agent) => agent.role === 'scout')!
    const jungle = sim.getState().tiles.find((tile) => tile.kind === 'jungle')!
    expect(sim.dispatch({ agentId: scout.id, kind: 'explore', x: jungle.x, y: jungle.y }).ok).toBe(true)
    expect(sim.dispatch({ agentId: scout.id, kind: 'explore', x: jungle.x, y: jungle.y }).ok).toBe(true)
    expect(sim.getState().agents.find((agent) => agent.id === scout.id)?.tasks).toHaveLength(1)
  })
})

function averageHealth(sim: Simulation, x: number, y: number): number {
  const tiles = sim.getState().tiles.filter((t) => Math.max(Math.abs(t.x - x), Math.abs(t.y - y)) <= 2)
  return tiles.reduce((s, t) => s + t.forestHealth, 0) / tiles.length
}
