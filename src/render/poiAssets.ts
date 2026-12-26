import { Texture } from 'pixi.js'
import { assetUrl } from '../assetUrl.ts'
import type { PoiKind } from '../sim-core/index.ts'

export const POI_SPRITE_KINDS: PoiKind[] = [
  'waterfall',
  'bat_cave',
  'turtle_beach',
  'coral_reef',
  'bauxite_pit',
  'botanical_outpost',
  'terrace_shrine',
  'hot_springs',
  'fishing_bank',
]

/** Manifest anchors: y is the vertical centre of the ground/water base diamond. */
export const POI_SPRITE_ANCHOR: Record<PoiKind, readonly [number, number]> = {
  waterfall: [0.5, 0.82],
  bat_cave: [0.5, 0.82],
  turtle_beach: [0.5, 0.74],
  coral_reef: [0.5, 0.76],
  bauxite_pit: [0.5, 0.79],
  botanical_outpost: [0.5, 0.81],
  terrace_shrine: [0.5, 0.83],
  hot_springs: [0.5, 0.77],
  fishing_bank: [0.5, 0.75],
}

/** World width in pixels. Tile is 84; keep POIs near small v0.4 buildings. */
export const POI_WORLD_WIDTH: Record<PoiKind, number> = {
  waterfall: 96,
  bat_cave: 92,
  turtle_beach: 94,
  coral_reef: 96,
  bauxite_pit: 94,
  botanical_outpost: 92,
  terrace_shrine: 96,
  hot_springs: 94,
  fishing_bank: 98,
}

export interface PoiSprite {
  texture: Texture
  anchorX: number
  anchorY: number
  worldWidth: number
}

export type PoiSpritePack = Partial<Record<PoiKind, PoiSprite>>

interface ManifestSprite {
  anchor?: [number, number]
}

async function loadManifest(): Promise<Partial<Record<PoiKind, ManifestSprite>>> {
  try {
    const response = await fetch(assetUrl('assets/v09/manifest.json'))
    if (!response.ok) return {}
    const data = (await response.json()) as { sprites?: Partial<Record<PoiKind, ManifestSprite>> }
    return data.sprites ?? {}
  } catch {
    return {}
  }
}

async function loadOne(kind: PoiKind): Promise<Texture | null> {
  const url = assetUrl(`assets/v09/${kind}.webp`)
  try {
    const response = await fetch(url)
    if (!response.ok) return null
    const type = response.headers.get('content-type') ?? ''
    if (type && !type.startsWith('image/') && !type.includes('octet-stream')) return null
    const blob = await response.blob()
    if (blob.size < 32) return null
    const bitmap = await createImageBitmap(blob)
    return Texture.from(bitmap)
  } catch {
    return null
  }
}

export async function loadPoiSprites(): Promise<PoiSpritePack> {
  const pack: PoiSpritePack = {}
  const manifest = await loadManifest()
  await Promise.all(
    POI_SPRITE_KINDS.map(async (kind) => {
      const texture = await loadOne(kind)
      if (!texture) return
      const fallback = POI_SPRITE_ANCHOR[kind]
      const anchor = manifest[kind]?.anchor
      pack[kind] = {
        texture,
        anchorX: anchor?.[0] ?? fallback[0],
        anchorY: anchor?.[1] ?? fallback[1],
        worldWidth: POI_WORLD_WIDTH[kind],
      }
    }),
  )
  return pack
}
