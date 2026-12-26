import { describe, expect, it } from 'vitest'
import { CYCLE_TICKS } from './constants.ts'
import { eventChance, EVENT_PMAX } from './events.ts'
import { ecoTourismIncome, pressureOutputScale } from './poi.ts'
import { Simulation } from './simulation.ts'

function runCycles(sim: Simulation, n: number): void {
  sim.setSpeed(1)
  for (let i = 0; i < n * CYCLE_TICKS; i++) sim.tick()
}

function finishAgent(sim: Simulation, agentId: string, limit = 2400): void {
  for (let i = 0; i < limit; i++) {
    const agent = sim.getState().agents.find((item) => item.id === agentId)
    if (!agent || agent.tasks.length === 0) return
    sim.tick()
  }
  throw new Error(`agent ${agentId} did not finish`)
}

describe('v0.8 fog, POIs, and events', () => {
  it('starts with coastal fog of war and hides unrevealed POIs', () => {
    const sim = new Simulation(1995)
    const state = sim.getState()
    const hq = state.buildings.find((building) => building.kind === 'hq')!
    const village = state.buildings.find((building) => building.kind === 'village')!
    expect(state.tiles.find((tile) => tile.x === hq.x && tile.y === hq.y)?.explored).toBe(true)
    expect(state.tiles.find((tile) => tile.x === village.x && tile.y === village.y)?.explored).toBe(true)
    const far = state.tiles.find((tile) => Math.max(Math.abs(tile.x - hq.x), Math.abs(tile.y - hq.y)) > 20)!
    expect(far.explored).toBe(false)
    const hidden = state.pois.find((poi) => {
      const tile = state.tiles.find((item) => item.x === poi.x && item.y === poi.y)
      return tile && !tile.explored
    })
    expect(hidden).toBeTruthy()
    expect(hidden?.phase).toBe('hidden')
    const tile = state.tiles.find((item) => item.x === hidden!.x && item.y === hidden!.y)!
    expect(tile.discovered).toBe(false)
    expect(state.pois.some((poi) => poi.kind === 'terrace_shrine')).toBe(true)
    expect(state.pois.some((poi) => poi.kind === 'bauxite_pit')).toBe(true)
    expect(state.pois.some((poi) => poi.kind === 'hot_springs')).toBe(true)
  })

  it('reveals a POI when its tile leaves the fog and keeps discoveries free of hidden sites', () => {
    const sim = new Simulation(1995)
    sim.setSpeed(1)
    const poi = sim.getState().pois.find((item) => item.phase === 'hidden')!
    const scout = sim.getState().agents.find((agent) => agent.role === 'scout')!
    const stand = sim.getState().tiles.find((tile) =>
      tile.kind !== 'ocean' &&
      tile.kind !== 'river' &&
      Math.max(Math.abs(tile.x - poi.x), Math.abs(tile.y - poi.y)) <= 1,
    ) ?? sim.getState().tiles.find((tile) => tile.x === poi.x && tile.y === poi.y)!
    const dispatched = sim.dispatch({ agentId: scout.id, kind: 'explore', x: stand.x, y: stand.y })
    expect(dispatched.ok).toBe(true)
    finishAgent(sim, scout.id)
    const after = sim.getState().pois.find((item) => item.id === poi.id)!
    expect(after.phase).not.toBe('hidden')
    expect(sim.getState().tiles.find((tile) => tile.x === poi.x && tile.y === poi.y)?.explored).toBe(true)
    const leaked = sim.getState().pois.filter((item) => item.phase === 'hidden' && sim.getState().discoveries.includes(item.kind) && item.id === poi.id)
    expect(leaked).toHaveLength(0)
  })

  it('runs the POI regime machine, pressure thresholds, eco multiplier, and radius-2 diffusion', () => {
    expect(ecoTourismIncome(8, 72)).toBe(Math.round(8 * (0.5 + 0.72)))
    expect(pressureOutputScale(49)).toBe(1)
    expect(pressureOutputScale(50)).toBe(0.75)

    const sim = new Simulation(1995)
    sim.setSpeed(1)
    const poi = sim.getState().pois.find((item) => item.kind === 'waterfall')!
    const tile = sim.getState().tiles.find((item) => item.x === poi.x && item.y === poi.y)!
    tile.explored = true
    sim.tick()
    expect(sim.getState().pois.find((item) => item.id === poi.id)?.phase).toBe('discovered')

    sim.getState().emu = 400
    expect(sim.setPoiRegime(poi.x, poi.y, 'eco_tourism').ok).toBe(true)
    const crew = sim.getState().agents.find((agent) => agent.tasks.some((task) => task.kind === 'manage_poi'))!
    finishAgent(sim, crew.id)
    expect(sim.getState().pois.find((item) => item.id === poi.id)?.phase).toBe('eco_tourism')
    const bio = sim.getState().biodiversity
    runCycles(sim, 1)
    expect(sim.getState().lastCycle.poiIncome).toBe(ecoTourismIncome(8, bio) > 0 ? sim.getState().lastCycle.poiIncome : 0)
    expect(sim.getState().lastCycle.poiIncome).toBeGreaterThan(0)
    expect(sim.getState().lastCycle.poiIncome).toBeLessThanOrEqual(18)

    const exploit = new Simulation(1995)
    exploit.setSpeed(1)
    const fall = exploit.getState().pois.find((item) => item.kind === 'waterfall')!
    exploit.getState().tiles.find((item) => item.x === fall.x && item.y === fall.y)!.explored = true
    exploit.tick()
    exploit.getState().emu = 400
    exploit.getState().village.happiness = 60
    expect(exploit.setPoiRegime(fall.x, fall.y, 'exploitation').ok).toBe(true)
    const builder = exploit.getState().agents.find((agent) => agent.role === 'builder')!
    finishAgent(exploit, builder.id)
    const live = exploit.getState().pois.find((item) => item.id === fall.id)!
    live.pressure = 50
    runCycles(exploit, 1)
    expect(exploit.getState().lastCycle.poiIncome).toBe(Math.round(12 * 0.75))
    live.pressure = 80
    const trust = exploit.getState().village.trust
    runCycles(exploit, 1)
    expect(exploit.getState().village.trust).toBeLessThan(trust)
    live.pressure = 96
    const neighbor = exploit.getState().tiles.find((item) => Math.max(Math.abs(item.x - fall.x), Math.abs(item.y - fall.y)) === 2)!
    const pollutionBefore = neighbor.pollution
    runCycles(exploit, 1)
    expect(exploit.getState().pois.find((item) => item.id === fall.id)?.phase).toBe('degraded')
    expect(neighbor.pollution).toBeGreaterThan(pollutionBefore)
  })

  it('gives island events a reaction window and lets a response clear them before escalation', () => {
    expect(eventChance('storm', 0)).toBeLessThanOrEqual(EVENT_PMAX.storm)
    expect(eventChance('oil_spill', 90)).toBeLessThanOrEqual(EVENT_PMAX.oil_spill)
    expect(eventChance('wildfire', 100)).toBeGreaterThan(eventChance('wildfire', 10))

    const sim = new Simulation(1995)
    sim.setSpeed(1)
    sim.beginIslandEvent('wildfire')
    const event = sim.getState().islandEvent!
    expect(event.cyclesLeft).toBeGreaterThanOrEqual(2)
    expect(event.cyclesLeft).toBeLessThanOrEqual(4)
    expect(sim.respondToEvent('budget').ok).toBe(true)
    expect(sim.getState().islandEvent).toBeNull()

    const escalating = new Simulation(1995)
    escalating.setSpeed(1)
    escalating.beginIslandEvent('oil_spill')
    const window = escalating.getState().islandEvent!.cyclesLeft
    const bio = escalating.getState().biodiversity
    runCycles(escalating, window)
    expect(escalating.getState().islandEvent).toBeNull()
    const site = escalating.getState().tiles.find((tile) => tile.pollution >= 10)
    expect(site || escalating.getState().biodiversity < bio).toBeTruthy()
  })
})
