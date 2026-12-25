import { Assets, Texture } from 'pixi.js'
import { assetUrl } from '../assetUrl.ts'
import { AGENT_ART_IDS, normalizeAgentId } from './agentArt.ts'

export interface AgentImageMeta {
  file: string
  w: number
  h: number
  anchor?: [number, number]
}

export interface AgentManifest {
  portraits: Record<string, AgentImageMeta>
  minis: Record<string, AgentImageMeta>
}

export interface AgentPack {
  manifest: AgentManifest
  minis: Record<string, Texture>
  portraits: Record<string, Texture>
  pins: Record<string, Texture>
}

const ROOT = assetUrl('assets/v05')
const DEFAULT_ANCHOR: [number, number] = [0.5, 0.94]
export const AGENT_WORLD_HEIGHT = 59
export const PIN_SIZE = 64

export async function loadAgentPack(): Promise<AgentPack | null> {
  try {
    const response = await fetch(`${ROOT}/manifest.json`)
    if (!response.ok) return null
    const manifest = (await response.json()) as AgentManifest
    const minis: Record<string, Texture> = {}
    const portraits: Record<string, Texture> = {}
    const pins: Record<string, Texture> = {}
    await Promise.all(
      AGENT_ART_IDS.map(async (id) => {
        const mini = manifest.minis[id]
        const portrait = manifest.portraits[id]
        if (mini) minis[id] = await Assets.load(`${ROOT}/${mini.file}`)
        if (portrait) {
          portraits[id] = await Assets.load(`${ROOT}/${portrait.file}`)
          pins[id] = bakePortraitPin(portraits[id])
        }
      }),
    )
    return { manifest, minis, portraits, pins }
  } catch {
    return null
  }
}

export function miniTexture(pack: AgentPack | null, catalogId?: string | null): Texture | null {
  return pack?.minis[normalizeAgentId(catalogId)] ?? null
}

export function pinTexture(pack: AgentPack | null, catalogId?: string | null): Texture | null {
  return pack?.pins[normalizeAgentId(catalogId)] ?? null
}

export function miniAnchor(pack: AgentPack | null, catalogId?: string | null): [number, number] {
  const anchor = pack?.manifest.minis[normalizeAgentId(catalogId)]?.anchor
  return anchor ?? DEFAULT_ANCHOR
}

export function bakePortraitPin(texture: Texture): Texture {
  const canvas = document.createElement('canvas')
  canvas.width = PIN_SIZE
  canvas.height = PIN_SIZE
  const ctx = canvas.getContext('2d')
  if (!ctx) return texture
  const resource = texture.source.resource as CanvasImageSource
  ctx.save()
  ctx.beginPath()
  ctx.arc(PIN_SIZE / 2, PIN_SIZE / 2, PIN_SIZE / 2 - 1, 0, Math.PI * 2)
  ctx.closePath()
  ctx.clip()
  ctx.drawImage(resource, 0, 0, PIN_SIZE, PIN_SIZE)
  ctx.restore()
  return Texture.from(canvas)
}

export function bakeRolePin(role: string): Texture {
  const canvas = document.createElement('canvas')
  canvas.width = PIN_SIZE
  canvas.height = PIN_SIZE
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2d context unavailable')
  const fill = role === 'scout' ? '#3f7a48' : role === 'builder' ? '#c4783a' : '#3d6f8a'
  ctx.beginPath()
  ctx.arc(PIN_SIZE / 2, PIN_SIZE / 2, PIN_SIZE / 2 - 1, 0, Math.PI * 2)
  ctx.fillStyle = fill
  ctx.fill()
  ctx.fillStyle = '#e2b48a'
  ctx.beginPath()
  ctx.arc(PIN_SIZE / 2, PIN_SIZE / 2 - 4, 12, 0, Math.PI * 2)
  ctx.fill()
  return Texture.from(canvas)
}
