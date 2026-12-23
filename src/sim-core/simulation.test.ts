import { describe, expect, it } from 'vitest'
import { CYCLE_TICKS } from './constants.ts'
import { deserializeState, serializeState } from './save.ts'
import { Simulation } from './simulation.ts'
import type { BuildingKind, Tile } from './types.ts'

function runTicks(sim: Simulation, n: number): void {
  sim.setSpeed(1)
  for (let i = 0; i < n; i++) sim.tick()
}

function runCycles(sim: Simulation, n: number): void {
  runTicks(sim, n * CYCLE_TICKS)
}

function findBuildTile(sim: Simulation, kind: BuildingKind): Tile {
  const tiles = sim.eligibleBuildTiles(kind).filter((t) => t.reachable)
  const state = sim.getState()
  const tile = state.tiles.find((t) => t.x === tiles[0]?.x && t.y === tiles[0]?.y)
  if (!tile) throw new Error(`no build tile for ${kind}`)
  return tile
}

function finishAgent(sim: Simulation, agentId: string, limit = 1600): void {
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
    expect(a.getState().width).toBe(48)
    expect(a.getState().tiles).toHaveLength(48 * 48)
  })

  it('generates a connected organic island with villages and a distant sanctuary', () => {
    const started = performance.now()
    const sim = new Simulation(1995, 48)
    const elapsed = performance.now() - started
    const state = sim.getState()
    const land = state.tiles.filter((t) => t.kind !== 'ocean')
    const ocean = state.tiles.filter((t) => t.kind === 'ocean')
    expect(land.length).toBeGreaterThan(400)
    expect(ocean.length).toBeGreaterThan(200)
    expect(state.tiles.some((t) => t.kind === 'river')).toBe(true)
    expect(state.tiles.some((t) => t.kind === 'sand')).toBe(true)
    expect(state.tiles.some((t) => t.kind === 'jungle')).toBe(true)
    expect(state.buildings.filter((b) => b.kind === 'village').length).toBeGreaterThanOrEqual(2)
    expect(landConnected(sim)).toBe(true)
    const hq = state.buildings.find((b) => b.kind === 'hq')!
    const sanctuary = state.tiles.find((t) => t.hiddenSite === 'sanctuary')!
    expect(Math.hypot(sanctuary.x - hq.x, sanctuary.y - hq.y)).toBeGreaterThan(10)
    expect(elapsed).toBeLessThan(250)
  })

  it('supports small and large island sizes', () => {
    expect(new Simulation(7, 32).getState().tiles).toHaveLength(32 * 32)
    const large = new Simulation(7, 64)
    expect(large.getState().width).toBe(64)
    const t0 = performance.now()
    for (let i = 0; i < 40; i++) large.tick()
    expect(performance.now() - t0).toBeLessThan(400)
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

  it('completes queued scout tasks in order and reveals jungle', () => {
    const sim = new Simulation(1995)
    sim.setSpeed(1)
    const scout = sim.getState().agents.find((a) => a.role === 'scout')!
    const jungle = sim.getState().tiles.filter((t) => t.kind === 'jungle' && !t.explored).slice(0, 2)
    expect(sim.dispatch({ agentId: scout.id, kind: 'explore', x: jungle[0].x, y: jungle[0].y }).ok).toBe(true)
    expect(sim.dispatch({ agentId: scout.id, kind: 'explore', x: jungle[1].x, y: jungle[1].y }).ok).toBe(true)
    finishAgent(sim, scout.id)
    const after = sim.getState()
    expect(after.agents.find((a) => a.id === scout.id)?.tasks).toHaveLength(0)
    expect(after.tiles.find((t) => t.x === jungle[0].x && t.y === jungle[0].y)?.explored).toBe(true)
    expect(after.tiles.find((t) => t.x === jungle[1].x && t.y === jungle[1].y)?.explored).toBe(true)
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

  it('lets an eco-lodge earn EMU from nearby forest health and biodiversity', () => {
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

  it('roundtrips a save snapshot', () => {
    const sim = new Simulation(1995)
    runTicks(sim, 12)
    const raw = serializeState(sim.snapshot())
    const loaded = Simulation.fromState(deserializeState(raw))
    expect(loaded.getState().tick).toBe(sim.getState().tick)
    expect(loaded.getState().emu).toBe(sim.getState().emu)
    expect(loaded.getState().tiles).toHaveLength(sim.getState().tiles.length)
    expect(loaded.getState().width).toBe(48)
  })

  it('loads a legacy 28x28 save and rejects a broken map cleanly', () => {
    const legacy = new Simulation(1995, 28).snapshot()
    const raw = JSON.parse(serializeState(legacy)) as { version: number; width?: number; height?: number }
    raw.version = 1
    delete raw.width
    delete raw.height
    const migrated = deserializeState(JSON.stringify(raw))
    expect(migrated.width).toBe(28)
    expect(migrated.tiles).toHaveLength(28 * 28)
    expect(() => deserializeState(JSON.stringify({ version: 1, tiles: [{ x: 0 }], agents: [], buildings: [] }))).toThrow()
  })
})

function averageHealth(sim: Simulation, x: number, y: number): number {
  const tiles = sim.getState().tiles.filter((t) => Math.max(Math.abs(t.x - x), Math.abs(t.y - y)) <= 2)
  return tiles.reduce((s, t) => s + t.forestHealth, 0) / tiles.length
}
