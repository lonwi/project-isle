import { hash2 } from '../sim-core/rng.ts'
import type { BuildingKind, DepositKind, HiddenSiteId, Tile } from '../sim-core/types.ts'

export type SpriteId =
  | 'deposit_coal_iron'
  | 'deposit_gold'
  | 'deposit_oil'
  | 'eco_lodge'
  | 'hq_compound'
  | 'jetty_canoe'
  | 'logging_camp'
  | 'mine_site'
  | 'ranger_station'
  | 'rock_limestone'
  | 'ruin_sanctuary'
  | 'sawmill'
  | 'tree_dipterocarp'
  | 'tree_flowering'
  | 'tree_kapok'
  | 'tree_mangrove'
  | 'tree_palms'
  | 'undergrowth_fern'
  | 'village_huts'
  | 'warehouse'

export interface SpritePlacement {
  id: SpriteId
  scale: number
  flip: boolean
  ox: number
  oy: number
  tint: number
  shadow: number
}

const BUILDING_SPRITES: Partial<Record<BuildingKind, SpriteId>> = {
  hq: 'hq_compound',
  village: 'village_huts',
  logging_camp: 'logging_camp',
  eco_lodge: 'eco_lodge',
  ranger_station: 'ranger_station',
  sawmill: 'sawmill',
  warehouse: 'warehouse',
  coal_mine: 'mine_site',
  gold_mine: 'mine_site',
}

const BUILDING_WIDTH: Partial<Record<SpriteId, number>> = {
  hq_compound: 131,
  village_huts: 123,
  logging_camp: 114,
  eco_lodge: 109,
  ranger_station: 67,
  sawmill: 112,
  warehouse: 108,
  mine_site: 103,
  jetty_canoe: 72,
}

export function buildingSpriteId(kind: BuildingKind): SpriteId | null {
  return BUILDING_SPRITES[kind] ?? null
}

export function buildingWorldWidth(id: SpriteId): number {
  return BUILDING_WIDTH[id] ?? 120
}

export function depositSpriteId(deposit: DepositKind | null): SpriteId | null {
  if (deposit === 'coal' || deposit === 'iron') return 'deposit_coal_iron'
  if (deposit === 'gold') return 'deposit_gold'
  if (deposit === 'oil') return 'deposit_oil'
  return null
}

export function hiddenSiteSpriteId(site: HiddenSiteId | null): SpriteId | null {
  if (site === 'sanctuary' || site === 'ruins') return 'ruin_sanctuary'
  if (site === 'orchids') return 'tree_flowering'
  if (site === 'rich_deposit') return 'deposit_gold'
  return null
}

export function floraForTile(tile: Tile, seed: number, dense: boolean): SpritePlacement[] {
  const out: SpritePlacement[] = []
  const roll = hash2(tile.x, tile.y, seed + 3)
  const flip = hash2(tile.x, tile.y, seed + 12) > 0.5
  const jitter = 0.86 + hash2(tile.x, tile.y, seed + 17) * 0.32
  const ox = (hash2(tile.x, tile.y, seed + 9) - 0.5) * 28
  const oy = (hash2(tile.y, tile.x, seed + 20) - 0.5) * 14
  const warm = hash2(tile.x, tile.y, seed + 28) > 0.5
  const tint = warm ? 0xfff3dc : 0xe7f2dc

  if (tile.kind === 'forest' || tile.kind === 'jungle') {
    const density = tile.kind === 'jungle' ? (dense ? 0.18 : 0.28) : dense ? 0.28 : 0.4
    if (roll > density) {
      let id: SpriteId = 'tree_dipterocarp'
      if (tile.biome === 'mangrove' || tile.biome === 'swamp') id = 'tree_mangrove'
      else if (hash2(tile.x, tile.y, seed + 41) > 0.86) id = 'tree_kapok'
      else if (hash2(tile.x, tile.y, seed + 44) > 0.93) id = 'tree_flowering'
      const width = id === 'tree_kapok' ? 108 : id === 'tree_flowering' ? 92 : id === 'tree_mangrove' ? 96 : 98
      out.push({
        id,
        scale: (width / 220) * jitter,
        flip,
        ox,
        oy,
        tint: tile.biome === 'montane' ? 0xdce6cc : tint,
        shadow: id === 'tree_kapok' ? 0.3 : 0.24,
      })
      if (tile.kind === 'jungle' && hash2(tile.x, tile.y, seed + 61) > 0.46) {
        const mate: SpriteId = hash2(tile.y, tile.x, seed + 63) > 0.82 ? 'tree_flowering' : 'tree_dipterocarp'
        out.push({
          id: mate,
          scale: ((mate === 'tree_flowering' ? 78 : 84) / 220) * jitter,
          flip: !flip,
          ox: ox - 16 + hash2(tile.x, tile.y, seed + 67) * 10,
          oy: oy + 8,
          tint,
          shadow: 0.2,
        })
      }
    }
    if (hash2(tile.x, tile.y, seed + 40) > (dense ? 0.78 : 0.62)) {
      out.push({
        id: 'undergrowth_fern',
        scale: (30 / 220) * jitter,
        flip: !flip,
        ox: ox - 10,
        oy: oy + 8,
        tint,
        shadow: 0.18,
      })
    }
    return out
  }

  if ((tile.kind === 'sand' || tile.biome === 'beach') && tile.kind !== 'ocean' && tile.kind !== 'river') {
    if (roll > 0.72) {
      out.push({
        id: 'tree_palms',
        scale: (86 / 220) * jitter,
        flip,
        ox,
        oy,
        tint: 0xfff6e4,
        shadow: 0.22,
      })
    }
    return out
  }

  if (tile.biome === 'mangrove' || tile.biome === 'swamp') {
    if (roll > 0.58) {
      out.push({
        id: 'tree_mangrove',
        scale: (92 / 220) * jitter,
        flip,
        ox,
        oy,
        tint: 0xe4f0d8,
        shadow: 0.24,
      })
    }
    return out
  }

  if (tile.kind === 'clearing') {
    if (roll > 0.42) {
      out.push({
        id: 'undergrowth_fern',
        scale: (26 / 220) * jitter,
        flip,
        ox,
        oy: oy + 4,
        tint: 0xe8d2a4,
        shadow: 0.16,
      })
    }
    if (hash2(tile.x, tile.y, seed + 48) > 0.55) {
      out.push({
        id: 'tree_flowering',
        scale: (34 / 220) * jitter,
        flip: !flip,
        ox: ox + 10,
        oy: oy - 2,
        tint: 0xf4e6c0,
        shadow: 0.14,
      })
    }
    return out
  }

  if (tile.kind === 'grass') {
    if (roll > 0.58) {
      out.push({
        id: 'undergrowth_fern',
        scale: (34 / 220) * jitter,
        flip,
        ox,
        oy: oy + 3,
        tint: 0xd8f0b0,
        shadow: 0.16,
      })
    }
    return out
  }

  if (tile.kind === 'rock' || tile.elevation >= 3) {
    if (roll > 0.42) {
      out.push({
        id: 'rock_limestone',
        scale: (58 / 240) * jitter,
        flip,
        ox,
        oy,
        tint: 0xf2eee4,
        shadow: 0.28,
      })
    }
  }

  return out
}
