import { describe, expect, it } from 'vitest'
import { CYCLE_TICKS } from './constants.ts'
import { seasonRiskMultiplier } from './seasons.ts'
import { Simulation } from './simulation.ts'

function runCycles(sim: Simulation, n: number): void {
  sim.setSpeed(1)
  for (let i = 0; i < n * CYCLE_TICKS; i++) sim.tick()
}

function finishCrew(sim: Simulation, kind: 'manage_poi' | 'restore_poi'): void {
  const crew = sim.getState().agents.find((agent) => agent.tasks.some((task) => task.kind === kind))
  if (!crew) throw new Error(`no ${kind} crew`)
  for (let i = 0; i < 2400; i++) {
    const agent = sim.getState().agents.find((item) => item.id === crew.id)
    if (!agent || agent.tasks.length === 0) return
    sim.tick()
  }
  throw new Error('crew did not finish')
}

function reveal(sim: Simulation, kind: string) {
  const poi = sim.getState().pois.find((item) => item.kind === kind)!
  const tile = sim.getState().tiles.find((item) => item.x === poi.x && item.y === poi.y)!
  tile.explored = true
  sim.setSpeed(1)
  sim.tick()
  return sim.getState().pois.find((item) => item.id === poi.id)!
}

describe('v0.9 quests, dispatch, seasons, and economy', () => {
  it('unlocks a site quest when a POI is discovered and pays the bat sanctuary reward', () => {
    const sim = new Simulation(1995)
    const cave = reveal(sim, 'bat_cave')
    expect(sim.getState().quests.some((quest) => quest.kind === 'bat_cave' && quest.poiId === cave.id)).toBe(true)
    sim.getState().emu = 400
    expect(sim.setPoiRegime(cave.x, cave.y, 'sanctuary').ok).toBe(true)
    expect(sim.poiCrew(cave.x, cave.y)?.kind).toBe('manage_poi')
    finishCrew(sim, 'manage_poi')
    const quest = sim.getState().quests.find((item) => item.kind === 'bat_cave')!
    expect(quest.done).toBe(true)
    expect(sim.getState().questsCompleted).toBeGreaterThan(0)
    expect(sim.getState().bonuses.batFood).toBe(2)
  })

  it('blocks exploitation while the village is unhappy until the diplomat mediates', () => {
    const sim = new Simulation(1995)
    const fall = reveal(sim, 'waterfall')
    sim.getState().emu = 400
    sim.getState().village.happiness = 28
    sim.getState().diplomatMediated = false
    const blocked = sim.setPoiRegime(fall.x, fall.y, 'exploitation')
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.reason).toBe('err.needs_mediation')
    sim.getState().diplomatMediated = true
    expect(sim.setPoiRegime(fall.x, fall.y, 'exploitation').ok).toBe(true)
    finishCrew(sim, 'manage_poi')
    expect(sim.getState().pois.find((item) => item.id === fall.id)?.phase).toBe('exploitation')
  })

  it('lets an engineer or scout restore a degraded site', () => {
    const sim = new Simulation(1995)
    const fall = reveal(sim, 'waterfall')
    const live = sim.getState().pois.find((item) => item.id === fall.id)!
    live.phase = 'degraded'
    sim.getState().emu = 400
    expect(sim.restorePoi(fall.x, fall.y).ok).toBe(true)
    expect(sim.poiCrew(fall.x, fall.y)?.kind).toBe('restore_poi')
    finishCrew(sim, 'restore_poi')
    expect(sim.getState().pois.find((item) => item.id === fall.id)?.phase).toBe('discovered')
  })

  it('advances the season every 24 cycles and scales event risk', () => {
    expect(seasonRiskMultiplier('dry', 'wildfire')).toBe(1.8)
    expect(seasonRiskMultiplier('rainy', 'wildfire')).toBe(0.45)
    expect(seasonRiskMultiplier('cyclone', 'storm')).toBe(2.2)
    const sim = new Simulation(1995)
    expect(sim.getState().season).toBe('dry')
    runCycles(sim, 24)
    expect(sim.getState().season).toBe('rainy')
    runCycles(sim, 24)
    expect(sim.getState().season).toBe('cyclone')
  })

  it('itemizes the budget so income and upkeep lines match the cycle totals', () => {
    const sim = new Simulation(1995)
    runCycles(sim, 2)
    const cycle = sim.getState().lastCycle
    const report = sim.resourceBreakdown('emu')
    const sources = report.sources.reduce((sum, line) => sum + line.amount, 0)
    const drains = report.drains.reduce((sum, line) => sum + line.amount, 0)
    expect(sources).toBe(cycle.stipend + cycle.lodgeIncome + cycle.sawmillIncome + cycle.mineIncome + Math.max(0, cycle.exportIncome - cycle.sawmillIncome - cycle.mineIncome) + cycle.poiEcoIncome + cycle.poiExploitIncome + cycle.grant + cycle.questGrant)
    expect(drains).toBe(cycle.wageScout + cycle.wageBuilder + cycle.wageEnvoy + cycle.hqUpkeep + cycle.buildingUpkeep + cycle.sanctuaryUpkeep + cycle.degradedPenalty + cycle.upkeepDiscount)
    expect(cycle.income).toBeGreaterThan(0)
    expect(cycle.bioMultiplier).toBeGreaterThan(0.5)
  })
})
