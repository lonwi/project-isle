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

export type PoiSpritePack = Partial<Record<PoiKind, Texture>>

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
  await Promise.all(
    POI_SPRITE_KINDS.map(async (kind) => {
      const texture = await loadOne(kind)
      if (texture) pack[kind] = texture
    }),
  )
  return pack
}
