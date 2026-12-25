import { Assets, Texture } from 'pixi.js'
import { assetUrl } from '../assetUrl.ts'
import type { SpriteId } from './spriteMap.ts'

export interface SpriteMeta {
  file: string
  w: number
  h: number
  anchor: [number, number]
}

export interface AssetManifest {
  sprites: Record<string, SpriteMeta>
  textures: Record<string, { file: string; w: number; h: number }>
}

export interface GroundTextures {
  grass: ImageData
  sand: ImageData
  dirt: ImageData
  rock: ImageData
}

export interface AssetPack {
  manifest: AssetManifest
  sprites: Record<string, Texture>
  ground: GroundTextures
}

const ROOT = assetUrl('assets/v04')

export async function loadAssetPack(): Promise<AssetPack | null> {
  try {
    const response = await fetch(`${ROOT}/manifest.json`)
    if (!response.ok) return null
    const manifest = (await response.json()) as AssetManifest
    const sprites: Record<string, Texture> = {}
    await Promise.all(
      Object.entries(manifest.sprites).map(async ([id, meta]) => {
        sprites[id] = await Assets.load(`${ROOT}/${meta.file}`)
      }),
    )
    const [grass, sand, dirt, rock] = await Promise.all([
      loadImageData(`${ROOT}/${manifest.textures.tex_grass.file}`),
      loadImageData(`${ROOT}/${manifest.textures.tex_sand.file}`),
      loadImageData(`${ROOT}/${manifest.textures.tex_dirt.file}`),
      loadImageData(`${ROOT}/${manifest.textures.tex_rock.file}`),
    ])
    return { manifest, sprites, ground: { grass, sand, dirt, rock } }
  } catch {
    return null
  }
}

export function spriteTexture(pack: AssetPack | null, id: SpriteId): Texture | null {
  return pack?.sprites[id] ?? null
}

export function spriteAnchor(pack: AssetPack | null, id: SpriteId): [number, number] {
  const anchor = pack?.manifest.sprites[id]?.anchor
  return anchor ?? [0.5, 0.86]
}

export function spritePixelWidth(pack: AssetPack | null, id: SpriteId, fallback: number): number {
  return pack?.manifest.sprites[id]?.w ?? fallback
}

async function loadImageData(url: string): Promise<ImageData> {
  const texture = await Assets.load(url)
  const canvas = document.createElement('canvas')
  canvas.width = texture.width
  canvas.height = texture.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2d context unavailable')
  const resource = texture.source.resource as CanvasImageSource
  ctx.drawImage(resource, 0, 0)
  return ctx.getImageData(0, 0, canvas.width, canvas.height)
}
