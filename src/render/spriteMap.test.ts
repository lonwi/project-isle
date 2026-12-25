import { describe, expect, it } from 'vitest'
import { buildingSpriteId, buildingWorldWidth, depositSpriteId, floraForTile, hiddenSiteSpriteId } from './spriteMap.ts'
import type { Tile } from '../sim-core/types.ts'

function tile(partial: Partial<Tile>): Tile {
  return {
    x: 4,
    y: 7,
    kind: 'jungle',
    biome: 'dipterocarp',
    elevation: 1,
    forestHealth: 80,
    biodiversity: 70,
    pollution: 0,
    timber: 12,
    timberMax: 16,
    explored: true,
    hiddenSite: null,
    discovered: false,
    deposit: null,
    depositAmount: 0,
    surveyed: false,
    variant: 1,
    feature: null,
    featureHealth: 0,
    ...partial,
  }
}

describe('v0.4 sprite mapping', () => {
  it('maps buildings, deposits, and hidden sites onto the painterly pack', () => {
    expect(buildingSpriteId('hq')).toBe('hq_compound')
    expect(buildingSpriteId('village')).toBe('village_huts')
    expect(buildingSpriteId('coal_mine')).toBe('mine_site')
    expect(buildingSpriteId('gold_mine')).toBe('mine_site')
    expect(buildingSpriteId('road')).toBeNull()
    expect(depositSpriteId('iron')).toBe('deposit_coal_iron')
    expect(depositSpriteId('gold')).toBe('deposit_gold')
    expect(depositSpriteId('oil')).toBe('deposit_oil')
    expect(hiddenSiteSpriteId('sanctuary')).toBe('ruin_sanctuary')
    expect(hiddenSiteSpriteId('ruins')).toBe('ruin_sanctuary')
    expect(buildingWorldWidth('hq_compound')).toBeLessThan(140)
    expect(buildingWorldWidth('village_huts')).toBeLessThan(130)
    expect(buildingWorldWidth('mine_site')).toBeLessThan(110)
  })

  it('places biome flora with scale jitter inside the requested range', () => {
    const jungle = floraForTile(tile({ kind: 'jungle' }), 1995, true)
    expect(jungle.length).toBeGreaterThan(0)
    for (const item of jungle) {
      expect(item.scale).toBeGreaterThan(0.1)
      expect(item.scale).toBeLessThan(0.7)
    }
    const palms = floraForTile(tile({ kind: 'sand', biome: 'beach' }), 1995, true)
    expect(palms.every((item) => item.id === 'tree_palms' || item.id === 'undergrowth_fern')).toBe(true)
    const mangrove = floraForTile(tile({ kind: 'grass', biome: 'mangrove' }), 1995, true)
    expect(mangrove.some((item) => item.id === 'tree_mangrove') || mangrove.length === 0).toBe(true)
  })
})
