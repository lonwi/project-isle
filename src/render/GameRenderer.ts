import { Application, Container, Graphics, Sprite, Texture } from 'pixi.js'
import { GAME_CONFIG } from '../config.ts'
import { type Agent, type EligibleTile, type OverlayMode, type SimState, type Tile } from '../sim-core/index.ts'
import { hash2 } from '../sim-core/rng.ts'
import { agentMood } from './agentArt.ts'
import {
  AGENT_WORLD_HEIGHT,
  PIN_SIZE,
  bakeRolePin,
  loadAgentPack,
  miniAnchor,
  miniTexture,
  pinTexture,
  type AgentPack,
} from './agentAssets.ts'
import { loadAssetPack, spriteAnchor, spritePixelWidth, spriteTexture, type AssetPack } from './assets.ts'
import { bakeAtlas, type Atlas } from './atlas.ts'
import { isoToScreen, screenToIso, TILE_W } from './iso.ts'
import {
  buildingSpriteId,
  buildingWorldWidth,
  depositSpriteId,
  floraForTile,
  hiddenSiteSpriteId,
  type SpriteId,
} from './spriteMap.ts'
import { bakeTerrainChunks, kindSignature } from './terrain.ts'

export interface RenderUi {
  selectedAgentId: string | null
  overlay: OverlayMode
  eligible: EligibleTile[]
  hover: { x: number; y: number } | null
  guideTiles?: { x: number; y: number }[]
}

export interface CameraView {
  x: number
  y: number
  zoom: number
  screenW: number
  screenH: number
  width: number
  height: number
}

interface AgentVisual {
  body: Sprite
  shadow: Sprite
  ring: Graphics
  halo: Graphics
  pin: Sprite
  rim: Graphics
  facing: number
  isoX: number
  isoY: number
  painted: boolean
}

export class GameRenderer {
  readonly app: Application
  private atlas: Atlas | null = null
  private pack: AssetPack | null = null
  private agentPack: AgentPack | null = null
  private world = new Container()
  private ground = new Container()
  private waterFx = new Container()
  private objects = new Container()
  private fx = new Container()
  private highlights = new Container()
  private overlayLayer = new Container()
  private agentFx = new Container()
  private pathGfx = new Graphics()
  private chunkSprites = new Map<string, Sprite>()
  private chunkTextures = new Map<string, Texture>()
  private terrainScale = 0.5
  private pointers = new Map<number, { x: number; y: number }>()
  private pinchDist = 0
  private decorSprites: { sprite: Sprite | Graphics; x: number; y: number; small?: boolean }[] = []
  private agentVisuals = new Map<string, AgentVisual>()
  private fallbackPins = new Map<string, Texture>()
  private foamSprites: Sprite[] = []
  private rippleSprites: Sprite[] = []
  private clouds: Graphics[] = []
  private lastGroundKey = ''
  private lastHighlightKey = ''
  private lastOverlayKey = ''
  private camera = { x: 0, y: 0, zoom: 1.05, tx: 0, ty: 0, tz: 1.05 }
  private dragging = false
  private dragMoved = false
  private lastPointer = { x: 0, y: 0 }
  private onTile: ((x: number, y: number) => void) | null = null
  private onHover: ((x: number, y: number) => void) | null = null
  private time = 0
  private lastBuildingKey = ''
  private lastSortKey = ''
  private canvas: HTMLCanvasElement
  private ready = false
  private destroyed = false
  private mapW: number = GAME_CONFIG.mapWidth
  private mapH: number = GAME_CONFIG.mapHeight
  private focusedKey = ''

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.app = new Application()
  }

  async init(): Promise<void> {
    const dpr = Math.min(window.devicePixelRatio || 1, GAME_CONFIG.maxDpr)
    await this.app.init({
      canvas: this.canvas,
      resizeTo: this.canvas.parentElement ?? window,
      background: '#0a3340',
      antialias: true,
      resolution: dpr,
      autoDensity: true,
      preference: 'webgl',
    })
    if (this.destroyed) {
      this.safeDestroyApp()
      return
    }
    this.atlas = bakeAtlas()
    this.pack = await loadAssetPack()
    this.agentPack = await loadAgentPack()
    if (this.destroyed) {
      this.safeDestroyApp()
      return
    }
    this.agentFx.addChild(this.pathGfx)
    this.world.addChild(this.ground, this.waterFx, this.objects, this.highlights, this.agentFx, this.overlayLayer, this.fx)
    this.app.stage.addChild(this.world)
    this.bindInput()
    this.ready = true
  }

  destroy(): void {
    this.destroyed = true
    if (!this.ready) return
    this.ready = false
    this.safeDestroyApp()
  }

  private safeDestroyApp(): void {
    try {
      this.app.destroy({ removeView: false }, { children: true, texture: true })
    } catch {
      /* Pixi can throw if destroy races an unfinished init. */
    }
  }

  setHandlers(onTile: (x: number, y: number) => void, onHover: (x: number, y: number) => void): void {
    this.onTile = onTile
    this.onHover = onHover
  }

  resize(): void {
    if (!this.ready) return
    this.app.resize()
    this.clampCamera()
  }

  frame(state: SimState, ui: RenderUi, dt: number): void {
    this.time += dt
    this.mapW = state.width
    this.mapH = state.height
    const focusKey = `${state.seed}:${state.width}:${state.buildings.find((b) => b.kind === 'hq')?.x}`
    if (focusKey !== this.focusedKey) {
      this.focusStart(state)
      this.focusedKey = focusKey
    }
    this.camera.x += (this.camera.tx - this.camera.x) * 0.18
    this.camera.y += (this.camera.ty - this.camera.y) * 0.18
    this.camera.zoom += (this.camera.tz - this.camera.zoom) * 0.18
    this.world.scale.set(this.camera.zoom)
    this.world.position.set(this.camera.x, this.camera.y)
    this.syncGround(state)
    this.syncObjects(state, ui.overlay)
    this.syncAgents(state, ui, dt)
    this.syncHighlights(ui)
    this.syncOverlay(state, ui.overlay)
    this.cull()
    this.animateAtmosphere()
  }

  zoomBy(factor: number, cx?: number, cy?: number): void {
    const minZoom = this.minZoom()
    const next = Math.max(minZoom, Math.min(2.2, this.camera.tz * factor))
    if (cx !== undefined && cy !== undefined) {
      const wx = (cx - this.camera.tx) / this.camera.tz
      const wy = (cy - this.camera.ty) / this.camera.tz
      this.camera.tz = next
      this.camera.tx = cx - wx * next
      this.camera.ty = cy - wy * next
    } else {
      this.camera.tz = next
    }
    this.clampCamera()
  }

  panBy(dx: number, dy: number): void {
    this.camera.tx += dx
    this.camera.ty += dy
    this.clampCamera()
  }

  jumpToTile(x: number, y: number): void {
    const pos = isoToScreen(x, y, 0)
    const viewW = this.app.screen.width
    const viewH = this.app.screen.height
    this.camera.tx = viewW / 2 - pos.sx * this.camera.tz
    this.camera.ty = viewH / 2 - pos.sy * this.camera.tz
    this.clampCamera()
    this.snapCamera()
  }

  focusTile(x: number, y: number): void {
    if (this.camera.tz < 1.05) this.camera.tz = 1.05
    const pos = isoToScreen(x, y, 0)
    const viewW = this.app.screen.width
    const viewH = this.app.screen.height
    this.camera.tx = viewW / 2 - pos.sx * this.camera.tz
    this.camera.ty = viewH / 2 - pos.sy * this.camera.tz
    this.clampCamera()
  }

  zoomToOverview(): void {
    this.camera.tz = this.minZoom() * 1.15
    const center = isoToScreen((this.mapW - 1) / 2, (this.mapH - 1) / 2, 0)
    this.camera.tx = this.app.screen.width / 2 - center.sx * this.camera.tz
    this.camera.ty = this.app.screen.height / 2 - center.sy * this.camera.tz
    this.clampCamera()
  }

  getCameraView(): CameraView {
    return {
      x: this.camera.x,
      y: this.camera.y,
      zoom: this.camera.zoom,
      screenW: this.app.screen?.width ?? 1,
      screenH: this.app.screen?.height ?? 1,
      width: this.mapW,
      height: this.mapH,
    }
  }

  private minZoom(): number {
    const span = Math.max(this.mapW, this.mapH) * TILE_W
    const view = Math.max(this.app.screen?.width ?? 1200, 640)
    return Math.max(0.16, Math.min(0.42, (view * 0.92) / span))
  }

  private focusStart(state: SimState): void {
    const hq = state.buildings.find((b) => b.kind === 'hq') ?? state.buildings[0]
    this.camera.tz = 1.05
    this.camera.zoom = 1.05
    if (hq) this.jumpToTile(hq.x, hq.y)
    this.camera.x = this.camera.tx
    this.camera.y = this.camera.ty
  }

  snapCamera(): void {
    this.camera.x = this.camera.tx
    this.camera.y = this.camera.ty
    this.camera.zoom = this.camera.tz
  }

  private clampCamera(): void {
    const viewW = this.app.screen?.width ?? 1200
    const viewH = this.app.screen?.height ?? 800
    const corners = [
      isoToScreen(0, 0, 0),
      isoToScreen(this.mapW - 1, 0, 0),
      isoToScreen(0, this.mapH - 1, 0),
      isoToScreen(this.mapW - 1, this.mapH - 1, 0),
    ]
    const minX = Math.min(...corners.map((c) => c.sx)) - 6
    const maxX = Math.max(...corners.map((c) => c.sx)) + 6
    const minY = Math.min(...corners.map((c) => c.sy)) - 6
    const maxY = Math.max(...corners.map((c) => c.sy)) + 6
    const zoom = this.camera.tz
    const margin = 80
    const left = viewW - margin - maxX * zoom
    const right = margin - minX * zoom
    const top = viewH - margin - maxY * zoom
    const bottom = margin - minY * zoom
    this.camera.tx = Math.min(right, Math.max(left, this.camera.tx))
    this.camera.ty = Math.min(bottom, Math.max(top, this.camera.ty))
  }

  private bindInput(): void {
    const canvas = this.canvas
    canvas.style.touchAction = 'none'
    canvas.addEventListener('pointerdown', (e) => {
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      this.dragging = true
      this.dragMoved = false
      this.lastPointer = { x: e.clientX, y: e.clientY }
      if (this.pointers.size === 2) this.pinchDist = this.pointerDistance()
      try {
        canvas.setPointerCapture(e.pointerId)
      } catch {
        /* Ignore capture failures from cancelled or synthetic pointers. */
      }
    })
    canvas.addEventListener('pointermove', (e) => {
      const rect = canvas.getBoundingClientRect()
      const px = e.clientX - rect.left
      const py = e.clientY - rect.top
      const tile = this.pickTile(px, py)
      if (tile) this.onHover?.(tile.x, tile.y)
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (this.pointers.size >= 2) {
        const dist = this.pointerDistance()
        if (this.pinchDist > 0) {
          const mid = this.pointerMid(rect)
          this.zoomBy(dist / this.pinchDist, mid.x, mid.y)
        }
        this.pinchDist = dist
        this.dragMoved = true
        return
      }
      if (!this.dragging) return
      const dx = e.clientX - this.lastPointer.x
      const dy = e.clientY - this.lastPointer.y
      if (Math.hypot(dx, dy) > 3) this.dragMoved = true
      this.camera.tx += dx
      this.camera.ty += dy
      this.clampCamera()
      this.camera.x = this.camera.tx
      this.camera.y = this.camera.ty
      this.lastPointer = { x: e.clientX, y: e.clientY }
    })
    const endPointer = (e: PointerEvent) => {
      this.pointers.delete(e.pointerId)
      if (this.pointers.size < 2) this.pinchDist = 0
      if (this.pointers.size === 0) this.dragging = false
      if (this.dragMoved || this.pointers.size > 0) return
      const rect = canvas.getBoundingClientRect()
      const tile = this.pickTile(e.clientX - rect.left, e.clientY - rect.top)
      if (tile) this.onTile?.(tile.x, tile.y)
    }
    canvas.addEventListener('pointerup', endPointer)
    canvas.addEventListener('pointercancel', endPointer)
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault()
        const rect = canvas.getBoundingClientRect()
        this.zoomBy(e.deltaY > 0 ? 0.92 : 1.08, e.clientX - rect.left, e.clientY - rect.top)
      },
      { passive: false },
    )
  }

  private pickTile(px: number, py: number): { x: number; y: number } | null {
    const wx = (px - this.camera.x) / this.camera.zoom
    const wy = (py - this.camera.y) / this.camera.zoom
    const iso = screenToIso(wx, wy)
    const x = Math.round(iso.x)
    const y = Math.round(iso.y)
    if (x < 0 || y < 0 || x >= this.mapW || y >= this.mapH) return null
    return { x, y }
  }

  private syncGround(state: SimState): void {
    if (!this.atlas) return
    const groundKey = kindSignature(state)
    if (groundKey === this.lastGroundKey && this.chunkSprites.size > 0) return
    this.lastGroundKey = groundKey
    const baked = bakeTerrainChunks(state, this.pack?.ground ?? null)
    this.terrainScale = baked.scale
    const live = new Set<string>()
    for (const chunk of baked.chunks) {
      const id = `${chunk.cx},${chunk.cy}`
      live.add(id)
      const prev = this.chunkSprites.get(id)
      if (prev && prev.label === chunk.key) continue
      const texture = Texture.from(chunk.canvas)
      this.chunkTextures.get(id)?.destroy(true)
      this.chunkTextures.set(id, texture)
      if (!prev) {
        const sprite = new Sprite(texture)
        sprite.label = chunk.key
        this.ground.addChild(sprite)
        this.chunkSprites.set(id, sprite)
        sprite.position.set(chunk.originX, chunk.originY)
        sprite.scale.set(1 / this.terrainScale)
      } else {
        prev.texture = texture
        prev.label = chunk.key
        prev.position.set(chunk.originX, chunk.originY)
        prev.scale.set(1 / this.terrainScale)
      }
    }
    for (const [id, sprite] of this.chunkSprites) {
      if (live.has(id)) continue
      sprite.destroy()
      this.chunkTextures.get(id)?.destroy(true)
      this.chunkSprites.delete(id)
      this.chunkTextures.delete(id)
    }
    this.rebuildFoam(baked.coast)
  }

  private pointerDistance(): number {
    const pts = [...this.pointers.values()]
    if (pts.length < 2) return 0
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)
  }

  private pointerMid(rect: DOMRect): { x: number; y: number } {
    const pts = [...this.pointers.values()]
    if (pts.length < 2) return { x: 0, y: 0 }
    return { x: (pts[0].x + pts[1].x) / 2 - rect.left, y: (pts[0].y + pts[1].y) / 2 - rect.top }
  }

  private rebuildFoam(coast: { x: number; y: number }[]): void {
    if (!this.atlas) return
    for (const sprite of this.foamSprites) sprite.destroy()
    this.foamSprites = []
    for (const sprite of this.rippleSprites) sprite.destroy()
    this.rippleSprites = []
    for (const tile of coast.slice(0, 96)) {
      const sprite = new Sprite(this.atlas.extras.highlight)
      sprite.anchor.set(0.5)
      sprite.tint = 0xf7fffb
      sprite.alpha = 0.34
      const pos = isoToScreen(tile.x, tile.y, 0)
      sprite.position.set(pos.sx, pos.sy + 8)
      sprite.scale.set(0.78, 0.32)
      this.waterFx.addChild(sprite)
      this.foamSprites.push(sprite)
    }
    for (const tile of coast.filter((_, i) => i % 3 === 0).slice(0, 36)) {
      const sprite = new Sprite(this.atlas.extras.highlight)
      sprite.anchor.set(0.5)
      sprite.tint = 0xd8fff6
      sprite.alpha = 0.18
      const pos = isoToScreen(tile.x, tile.y, 0)
      sprite.position.set(pos.sx + 10, pos.sy + 14)
      sprite.scale.set(0.42, 0.18)
      this.waterFx.addChild(sprite)
      this.rippleSprites.push(sprite)
    }
  }

  private syncObjects(state: SimState, overlay: OverlayMode): void {
    if (!this.atlas) return
    const key = `${state.seed}:${kindSignature(state)}:${state.discoveries.join(',')}:${state.buildings.map((b) => `${b.id}${b.mode}`).join(',')}:${overlay}:${state.tiles.filter((tile) => tile.surveyed).length}:${state.agents.map((agent) => `${agent.id}:${agent.catalogId}`).join(',')}`
    if (key !== this.lastBuildingKey) {
      this.clearLayer(this.objects)
      this.agentVisuals.clear()
      this.decorSprites = []
      this.placeDecor(state, overlay)
      for (const building of state.buildings) {
        const tile = state.tiles[building.y * state.width + building.x]
        const pos = isoToScreen(building.x, building.y, tile?.elevation ?? 0)
        const spriteId = buildingSpriteId(building.kind)
        const packed = spriteId ? spriteTexture(this.pack, spriteId) : null
        if (packed && spriteId) {
          this.placeShadow(pos.sx, pos.sy, buildingWorldWidth(spriteId) * 0.42, 0.28, building.x, building.y)
          const sprite = new Sprite(packed)
          const [ax, ay] = spriteAnchor(this.pack, spriteId)
          sprite.anchor.set(ax, ay)
          const width = spritePixelWidth(this.pack, spriteId, packed.width)
          sprite.scale.set(buildingWorldWidth(spriteId) / width)
          sprite.position.set(pos.sx, pos.sy)
          sprite.zIndex = pos.sy
          this.objects.addChild(sprite)
          this.decorSprites.push({ sprite, x: building.x, y: building.y })
          if (building.kind === 'village') this.placeJetty(state, building.x, building.y)
          continue
        }
        const villageKey =
          building.kind === 'village' && building.villageStyle ? `village_${building.villageStyle}` : building.kind
        const tex = this.atlas.buildings[villageKey] ?? this.atlas.buildings[building.kind]
        if (!tex) continue
        const sprite = new Sprite(tex)
        sprite.anchor.set(0.5, 0.86)
        sprite.position.set(pos.sx, pos.sy + 8)
        sprite.zIndex = pos.sy
        if (building.kind === 'road') sprite.alpha = 0.9
        this.objects.addChild(sprite)
        this.decorSprites.push({ sprite, x: building.x, y: building.y })
      }
      for (const agent of state.agents) this.placeAgentVisual(agent)
      this.objects.sortableChildren = true
      this.lastBuildingKey = key
      this.lastSortKey = ''
      this.ensureClouds()
    }
  }

  private placeAgentVisual(agent: Agent): void {
    if (!this.atlas) return
    const painted = miniTexture(this.agentPack, agent.catalogId)
    const body = new Sprite(painted ?? this.atlas.agents[agent.role])
    const [ax, ay] = painted ? miniAnchor(this.agentPack, agent.catalogId) : [0.5, 0.9]
    body.anchor.set(ax, ay)
    const shadow = new Sprite(this.atlas.extras.shadow)
    shadow.anchor.set(0.5)
    shadow.tint = 0x243018
    shadow.alpha = 0.32
    const ring = new Graphics()
    const halo = new Graphics()
    const pinTex = pinTexture(this.agentPack, agent.catalogId) ?? this.rolePin(agent.role)
    const pin = new Sprite(pinTex)
    pin.anchor.set(0.5)
    const rim = new Graphics()
    this.objects.addChild(shadow, halo, ring, body, pin, rim)
    this.agentVisuals.set(agent.id, {
      body,
      shadow,
      ring,
      halo,
      pin,
      rim,
      facing: 1,
      isoX: agent.x,
      isoY: agent.y,
      painted: Boolean(painted),
    })
  }

  private rolePin(role: string): Texture {
    const cached = this.fallbackPins.get(role)
    if (cached) return cached
    const texture = bakeRolePin(role)
    this.fallbackPins.set(role, texture)
    return texture
  }

  private syncAgents(state: SimState, ui: RenderUi, dt: number): void {
    this.pathGfx.clear()
    const pinMix = clamp01((0.64 - this.camera.zoom) / 0.16)
    const follow = Math.min(1, dt * 11)
    for (const agent of state.agents) {
      const visual = this.agentVisuals.get(agent.id)
      if (!visual) continue
      const screenDx = agent.x - visual.isoX - (agent.y - visual.isoY)
      if (Math.abs(screenDx) > 0.02) visual.facing = screenDx < 0 ? -1 : 1
      visual.isoX += (agent.x - visual.isoX) * follow
      visual.isoY += (agent.y - visual.isoY) * follow
      const elev = this.sampleAgentElevation(state, visual.isoX, visual.isoY)
      const stand = this.agentStandOffset(state, agent)
      const raw = isoToScreen(visual.isoX, visual.isoY, elev)
      const pos = { sx: raw.sx + stand.ox, sy: raw.sy + stand.oy }
      const moving = agent.moving || Math.hypot(agent.x - visual.isoX, agent.y - visual.isoY) > 0.04
      const hop = moving
        ? Math.abs(Math.sin(this.time * 9.5 + agent.x)) * 3.4
        : Math.sin(this.time * 2.15 + agent.x * 0.7) * 1.15
      const bodyScale = visual.painted ? AGENT_WORLD_HEIGHT / Math.max(1, visual.body.texture.height) : 1
      const showMini = pinMix < 0.92
      visual.body.scale.set(visual.facing * bodyScale, bodyScale * (moving ? 1 : 1 + Math.sin(this.time * 2.15 + agent.x) * 0.012))
      visual.body.position.set(pos.sx, pos.sy - hop)
      const selected = ui.selectedAgentId === agent.id
      visual.body.zIndex = selected ? 36000 + pos.sy : pos.sy + 0.72
      visual.body.alpha = showMini ? 1 - pinMix : 0
      visual.body.visible = showMini
      visual.shadow.position.set(pos.sx + 5, pos.sy + 4)
      visual.shadow.scale.set(visual.painted ? 0.92 : 0.7, visual.painted ? 0.42 : 0.34)
      visual.shadow.alpha = showMini ? 0.32 * (1 - pinMix) : 0
      visual.shadow.zIndex = selected ? 35998 + pos.sy : pos.sy - 0.2
      visual.shadow.visible = showMini

      visual.halo.clear()
      visual.ring.clear()
      visual.rim.clear()
      const working = !agent.moving && agent.progressMax > 0
      if (working) {
        const pulse = 0.28 + Math.sin(this.time * 4.2 + agent.x) * 0.12
        visual.halo.ellipse(pos.sx, pos.sy + 1, 18, 8)
        visual.halo.fill({ color: 0x7fd4c4, alpha: pulse * (1 - pinMix * 0.4) })
        visual.halo.ellipse(pos.sx, pos.sy + 1, 22, 10)
        visual.halo.stroke({ width: 1.6, color: 0xe8d48a, alpha: 0.55 + pulse })
      }
      visual.halo.zIndex = selected ? 35999 + pos.sy : pos.sy + 0.55
      visual.halo.alpha = 1 - pinMix * 0.35

      if (selected) {
        visual.ring.ellipse(pos.sx, pos.sy + 1, pinMix > 0.5 ? 16 : 20, pinMix > 0.5 ? 8 : 9)
        visual.ring.stroke({ width: 2.2, color: 0xf0d27a, alpha: 0.95 })
      }
      if (agent.progressMax > 0 && pinMix < 0.85) {
        const pct = agent.moving ? 0.35 : agent.progress / Math.max(1, agent.progressMax)
        visual.ring.arc(pos.sx, pos.sy - (visual.painted ? 46 : 28), 9, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pct)
        visual.ring.stroke({ width: 2.4, color: 0xe8d48a })
      }
      visual.ring.zIndex = selected ? 36001 + pos.sy : pos.sy + 0.86

      const pinWorld = 34 / Math.max(0.16, this.camera.zoom)
      const mates = state.agents.filter((item) => Math.round(item.x) === Math.round(agent.x) && Math.round(item.y) === Math.round(agent.y))
      const slot = Math.max(0, mates.findIndex((item) => item.id === agent.id))
      const pinSpread = pinMix * (mates.length > 1 ? (slot - (mates.length - 1) / 2) * pinWorld * 0.78 : 0)
      const pinX = pos.sx + pinSpread
      const pinY = pos.sy - 12
      visual.pin.scale.set(pinWorld / PIN_SIZE)
      visual.pin.position.set(pinX, pinY)
      visual.pin.alpha = pinMix
      visual.pin.zIndex = pinMix > 0.04 ? 40000 + pos.sy : pos.sy + 1.1
      visual.pin.visible = pinMix > 0.04
      if (pinMix > 0.04) {
        const mood = agentMood(agent)
        const rim = mood === 'moving' ? 0x3ec6c0 : mood === 'working' ? 0xe0b15a : 0x8fbf62
        visual.rim.circle(pinX, pinY, pinWorld * 0.54)
        visual.rim.fill({ color: 0x102018, alpha: 0.42 * pinMix })
        visual.rim.circle(pinX, pinY, pinWorld * 0.52)
        visual.rim.stroke({ width: Math.max(2.2, 3.1 / this.camera.zoom), color: rim, alpha: pinMix })
        if (ui.selectedAgentId === agent.id) {
          visual.rim.circle(pinX, pinY, pinWorld * 0.64)
          visual.rim.stroke({ width: Math.max(2.2, 3.2 / this.camera.zoom), color: 0xf0d27a, alpha: pinMix })
        }
      }
      visual.rim.zIndex = pinMix > 0.04 ? 40001 + pos.sy : pos.sy + 1.2
      visual.rim.alpha = pinMix
      visual.rim.visible = pinMix > 0.04

      if (agent.moving || (ui.selectedAgentId === agent.id && agent.tasks.length > 0 && agent.path.length > 0)) {
        this.drawTravelPath(state, agent, pos.sx, pos.sy, ui.selectedAgentId === agent.id)
      }
    }
    const sortKey = `${state.agents.map((agent) => `${agent.id}:${agent.x},${agent.y}`).join('|')}:${this.camera.zoom.toFixed(2)}:${Math.floor(this.time * 8)}`
    if (sortKey !== this.lastSortKey) {
      this.objects.sortChildren()
      this.lastSortKey = sortKey
    }
  }

  private drawTravelPath(state: SimState, agent: Agent, sx: number, sy: number, selected: boolean): void {
    const points = [{ x: sx, y: sy }]
    for (const step of agent.path) {
      const tile = state.tiles[step.y * state.width + step.x]
      const pos = isoToScreen(step.x, step.y, tile?.elevation ?? 0)
      points.push({ x: pos.sx, y: pos.sy })
    }
    const dest = agent.tasks[0]
    if (dest && (agent.path.length === 0 || agent.path[agent.path.length - 1]?.x !== dest.x || agent.path[agent.path.length - 1]?.y !== dest.y)) {
      const tile = state.tiles[dest.y * state.width + dest.x]
      const pos = isoToScreen(dest.x, dest.y, tile?.elevation ?? 0)
      points.push({ x: pos.sx, y: pos.sy })
    }
    const alpha = selected ? 0.96 : 0.7
    const zoom = Math.max(0.16, this.camera.zoom)
    const mark = 1 / zoom
    const radius = (selected ? 3.3 : 2.5) * mark
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i]
      const b = points[i + 1]
      const dist = Math.hypot(b.x - a.x, b.y - a.y)
      const steps = Math.max(1, Math.round(dist / (11 * mark)))
      for (let s = 0; s <= steps; s++) {
        if (s % 2 === 1) continue
        const t = s / steps
        const x = a.x + (b.x - a.x) * t
        const y = a.y + (b.y - a.y) * t
        this.pathGfx.circle(x, y, radius + 1.3 * mark)
        this.pathGfx.fill({ color: 0x102018, alpha: alpha * 0.55 })
        this.pathGfx.circle(x, y, radius)
        this.pathGfx.fill({ color: s % 4 === 0 ? 0xf0d27a : 0x7fe0d2, alpha })
      }
    }
    const end = points[points.length - 1]
    if (!end) return
    const pulse = (11 + Math.sin(this.time * 5.2) * 3.2) * mark
    this.pathGfx.ellipse(end.x, end.y, pulse + 7 * mark, (pulse + 7 * mark) * 0.48)
    this.pathGfx.stroke({ width: 3.2 * mark, color: 0x102018, alpha: 0.45 })
    this.pathGfx.ellipse(end.x, end.y, pulse + 5 * mark, (pulse + 5 * mark) * 0.48)
    this.pathGfx.stroke({ width: 2.6 * mark, color: 0xf0d27a, alpha: 0.95 })
    this.pathGfx.ellipse(end.x, end.y, pulse, pulse * 0.48)
    this.pathGfx.stroke({ width: 2.1 * mark, color: 0x7fe0d2, alpha: 0.92 })
  }

  private agentStandOffset(state: SimState, agent: Agent): { ox: number; oy: number } {
    const mates = state.agents.filter((item) => item.x === agent.x && item.y === agent.y)
    const slot = Math.max(0, mates.findIndex((item) => item.id === agent.id))
    const spread = mates.length > 1 ? (slot - (mates.length - 1) / 2) * 20 : 0
    const building = state.buildings.find((item) => item.x === agent.x && item.y === agent.y && item.kind !== 'road')
    const front = building?.kind === 'hq' || building?.kind === 'village' ? 12 : building ? 10 : 2
    return { ox: spread, oy: front }
  }

  private sampleAgentElevation(state: SimState, x: number, y: number): number {
    const x0 = Math.floor(x)
    const y0 = Math.floor(y)
    const tx = x - x0
    const ty = y - y0
    const e = (ix: number, iy: number) => {
      if (ix < 0 || iy < 0 || ix >= state.width || iy >= state.height) return 0
      return state.tiles[iy * state.width + ix]?.elevation ?? 0
    }
    return (
      e(x0, y0) * (1 - tx) * (1 - ty) +
      e(x0 + 1, y0) * tx * (1 - ty) +
      e(x0, y0 + 1) * (1 - tx) * ty +
      e(x0 + 1, y0 + 1) * tx * ty
    )
  }

  private placeDecor(state: SimState, overlay: OverlayMode): void {
    if (!this.atlas) return
    const occupied = new Set<string>()
    for (const building of state.buildings) {
      if (building.kind === 'road') continue
      const radius = building.kind === 'village' || building.kind === 'hq' ? 2 : 1
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) occupied.add(`${building.x + dx},${building.y + dy}`)
      }
    }
    const dense = state.width >= 96
    for (const tile of state.tiles) {
      if (occupied.has(`${tile.x},${tile.y}`)) continue
      const pos = isoToScreen(tile.x, tile.y, tile.elevation)
      if (this.pack) {
        for (const flora of floraForTile(tile, state.seed, dense)) {
          this.placePackedSprite(flora.id, pos.sx + flora.ox, pos.sy + flora.oy, flora.scale, flora.flip, flora.tint, flora.shadow, tile.x, tile.y, flora.id === 'undergrowth_fern')
        }
        if (tile.kind === 'river' && hash2(tile.x, tile.y, state.seed + 55) > 0.9) {
          this.placePackedSprite('rock_limestone', pos.sx + 8, pos.sy + 4, 0.18, false, 0xf2eee4, 0.22, tile.x, tile.y, true)
        }
        const depositId = depositSpriteId(tile.deposit)
        if (depositId && tile.depositAmount > 0 && (tile.surveyed || overlay === 'deposits')) {
          this.placePackedSprite(depositId, pos.sx, pos.sy + 2, overlay === 'deposits' ? 0.24 : 0.18, false, 0xffffff, 0.2, tile.x, tile.y, true)
        }
        if (tile.discovered && tile.hiddenSite) {
          const siteId = hiddenSiteSpriteId(tile.hiddenSite)
          if (siteId) this.placePackedSprite(siteId, pos.sx, pos.sy, siteId === 'ruin_sanctuary' ? 0.38 : 0.28, false, 0xffffff, 0.26, tile.x, tile.y, false)
        }
        continue
      }
      const forested = tile.kind === 'forest' || tile.kind === 'jungle'
      if (forested) {
        const tall = hash2(tile.x, tile.y, state.seed + 3) > (state.width >= 96 ? 0.74 : 0.66)
        if (tall) {
          const ox = (hash2(tile.x, tile.y, state.seed + 9) - 0.5) * 18
          const oy = (hash2(tile.x, tile.y, state.seed + 20) - 0.5) * 10
          const canopy = new Sprite(this.atlas.trees[tile.variant % this.atlas.trees.length])
          canopy.anchor.set(0.5, 0.9)
          const scale = 1.15 + hash2(tile.y, tile.x, state.seed) * 0.45
          const flip = hash2(tile.x, tile.y, state.seed + 12) > 0.5 ? -1 : 1
          canopy.scale.set(scale * flip, scale)
          canopy.tint = tile.biome === 'montane' ? 0xd5e0c4 : tile.biome === 'mangrove' ? 0xc8e0c0 : 0xffffff
          canopy.position.set(pos.sx + ox, pos.sy + oy - 4)
          canopy.zIndex = pos.sy
          this.objects.addChild(canopy)
          this.decorSprites.push({ sprite: canopy, x: tile.x, y: tile.y })
        }
      } else if (tile.kind === 'rock') {
        const rock = new Sprite(this.atlas.extras.rock)
        rock.anchor.set(0.5, 0.8)
        rock.position.set(pos.sx, pos.sy)
        rock.zIndex = pos.sy
        this.objects.addChild(rock)
        this.decorSprites.push({ sprite: rock, x: tile.x, y: tile.y })
      }
      if (tile.discovered && tile.hiddenSite) {
        const mark = new Graphics()
        mark.circle(pos.sx, pos.sy - 18, 5)
        mark.fill({ color: tile.hiddenSite === 'sanctuary' ? 0xf0d27a : 0xd48ad8 })
        mark.zIndex = pos.sy + 0.5
        this.objects.addChild(mark)
        this.decorSprites.push({ sprite: mark, x: tile.x, y: tile.y })
      }
    }
  }

  private placePackedSprite(
    id: SpriteId,
    sx: number,
    sy: number,
    scale: number,
    flip: boolean,
    tint: number,
    shadow: number,
    x: number,
    y: number,
    small: boolean,
  ): void {
    const texture = spriteTexture(this.pack, id)
    if (!texture) return
    this.placeShadow(sx, sy, Math.max(16, texture.width * scale * 0.28), shadow, x, y)
    const sprite = new Sprite(texture)
    const [ax, ay] = spriteAnchor(this.pack, id)
    sprite.anchor.set(ax, ay)
    sprite.scale.set(flip ? -scale : scale, scale)
    sprite.tint = tint
    sprite.position.set(sx, sy)
    sprite.zIndex = sy
    this.objects.addChild(sprite)
    this.decorSprites.push({ sprite, x, y, small })
  }

  private placeShadow(sx: number, sy: number, radius: number, alpha: number, x: number, y: number): void {
    if (!this.atlas) return
    const shadow = new Sprite(this.atlas.extras.shadow)
    shadow.anchor.set(0.5)
    shadow.position.set(sx + 5, sy + 4)
    shadow.scale.set(radius / 18, Math.max(0.45, radius / 42))
    shadow.alpha = alpha
    shadow.tint = 0x243018
    shadow.zIndex = sy - 1
    this.objects.addChild(shadow)
    this.decorSprites.push({ sprite: shadow, x, y, small: true })
  }

  private placeJetty(state: SimState, x: number, y: number): void {
    const water = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [1, 1],
      [-1, 1],
    ]
      .map(([dx, dy]) => state.tiles[(y + dy) * state.width + (x + dx)])
      .find((tile) => tile && (tile.kind === 'ocean' || tile.kind === 'river'))
    if (!water) return
    const pos = isoToScreen(water.x, water.y, 0)
    this.placePackedSprite('jetty_canoe', pos.sx, pos.sy + 4, 86 / 240, water.x < x, 0xffffff, 0.22, water.x, water.y, false)
  }

  private ensureClouds(): void {
    if (this.clouds.length > 0) return
    for (let i = 0; i < 3; i++) {
      const cloud = new Graphics()
      cloud.ellipse(0, 0, 90 + i * 24, 28 + i * 6)
      cloud.fill({ color: 0x102018, alpha: 0.1 })
      this.fx.addChild(cloud)
      this.clouds.push(cloud)
    }
  }

  private syncHighlights(ui: RenderUi): void {
    if (!this.atlas) return
    const guide = ui.guideTiles ?? []
    const highlightKey = `${ui.hover?.x ?? ''},${ui.hover?.y ?? ''}:${ui.eligible.filter((t) => t.reachable).map((t) => `${t.x},${t.y}`).join(';')}:${guide.map((t) => `${t.x},${t.y}`).join(';')}`
    if (highlightKey === this.lastHighlightKey) return
    this.lastHighlightKey = highlightKey
    this.clearLayer(this.highlights)
    const marked = new Set<string>()
    for (const tile of [...ui.eligible.filter((t) => t.reachable), ...guide]) {
      const key = `${tile.x},${tile.y}`
      if (marked.has(key)) continue
      marked.add(key)
      const sprite = new Sprite(this.atlas.extras.highlight)
      sprite.anchor.set(0.5, 0.5)
      const pos = isoToScreen(tile.x, tile.y, 0)
      sprite.position.set(pos.sx, pos.sy)
      sprite.alpha = 0.95
      this.highlights.addChild(sprite)
    }
    if (ui.hover) {
      const g = new Graphics()
      const pos = isoToScreen(ui.hover.x, ui.hover.y, 0)
      g.ellipse(pos.sx, pos.sy, 28, 13)
      g.stroke({ width: 2, color: 0xfff4c8, alpha: 0.85 })
      this.highlights.addChild(g)
    }
  }

  private syncOverlay(state: SimState, overlay: OverlayMode): void {
    const overlayKey = `${overlay}:${Math.round(this.camera.x)}:${Math.round(this.camera.y)}:${this.camera.zoom.toFixed(2)}:${Math.floor(state.tick / 8)}:${state.buildings.map((b) => `${b.id}${b.priority}${b.stalled}`).join(',')}`
    if (overlayKey === this.lastOverlayKey) return
    this.lastOverlayKey = overlayKey
    this.clearLayer(this.overlayLayer)
    if (overlay === 'default') return
    for (const tile of state.tiles) {
      if (tile.kind === 'ocean' || !this.tileOnScreen(tile.x, tile.y, tile.elevation)) continue
      if (overlay === 'deposits' && (!tile.deposit || tile.depositAmount <= 0)) continue
      const pos = isoToScreen(tile.x, tile.y, tile.elevation)
      const g = new Graphics()
      const color =
        overlay === 'ecology'
          ? ecologyColor(tile)
          : overlay === 'deposits'
            ? depositColor(tile)
            : overlay === 'height'
              ? heightColor(tile)
              : resourceColor(tile)
      const depositScale = overlay === 'deposits' ? Math.max(1, 0.55 / Math.max(0.18, this.camera.zoom)) : 1
      g.ellipse(pos.sx, pos.sy, (overlay === 'deposits' ? 16 : 26) * depositScale, (overlay === 'deposits' ? 8 : 12) * depositScale)
      g.fill({ color, alpha: overlay === 'deposits' ? 0.86 : 0.32 })
      if (overlay === 'deposits') g.stroke({ width: 1.4, color: 0xf4efe0, alpha: 0.7 })
      this.overlayLayer.addChild(g)
    }
    if (overlay === 'resources') {
      const hq = state.buildings.find((b) => b.kind === 'hq')
      if (!hq) return
      for (const building of state.buildings) {
        if (building.kind === 'hq' || building.kind === 'road') continue
        const a = isoToScreen(building.x, building.y, 0)
        const b = isoToScreen(hq.x, hq.y, 0)
        const line = new Graphics()
        line.moveTo(a.sx, a.sy)
        line.lineTo(b.sx, b.sy)
        const color = building.stalled ? 0xe07050 : building.priority === 'high' ? 0xf0d27a : 0x8fd0c8
        line.stroke({ width: building.priority === 'high' ? 3 : 1.6, color, alpha: 0.7 })
        this.overlayLayer.addChild(line)
      }
    }
  }

  private cull(): void {
    const hideSmall = this.camera.zoom < 0.55
    const occupied = new Set<string>()
    for (const visual of this.agentVisuals.values()) {
      occupied.add(`${Math.round(visual.isoX)},${Math.round(visual.isoY)}`)
    }
    for (const item of this.decorSprites) {
      const onScreen = this.tileOnScreen(item.x, item.y, 0)
      const small = item.small || (item.sprite instanceof Sprite && item.sprite.texture.width <= 36)
      const covered = occupied.has(`${item.x},${item.y}`) && !small
      item.sprite.visible = onScreen && !covered && !(hideSmall && small)
    }
    for (const child of this.highlights.children) {
      child.visible = this.worldOnScreen(child.x, child.y)
    }
  }

  private tileOnScreen(x: number, y: number, elevation: number): boolean {
    const pos = isoToScreen(x, y, elevation)
    return this.worldOnScreen(pos.sx, pos.sy)
  }

  private worldOnScreen(sx: number, sy: number): boolean {
    const x = sx * this.camera.zoom + this.camera.x
    const y = sy * this.camera.zoom + this.camera.y
    const pad = 160
    return x > -pad && y > -pad && x < this.app.screen.width + pad && y < this.app.screen.height + pad
  }

  private clearLayer(layer: Container): void {
    const children = layer.removeChildren()
    for (const child of children) child.destroy()
  }

  private animateAtmosphere(): void {
    const pulse = 0.22 + Math.sin(this.time * 1.5) * 0.08
    for (const sprite of this.foamSprites) {
      sprite.alpha = pulse
      sprite.y += Math.sin(this.time * 1.2 + sprite.x * 0.02) * 0.02
    }
    this.rippleSprites.forEach((sprite, i) => {
      sprite.alpha = 0.1 + Math.sin(this.time * 1.8 + i) * 0.08
      sprite.x += Math.sin(this.time * 0.7 + i) * 0.04
    })
    this.clouds.forEach((cloud, i) => {
      const span = Math.max(this.mapW, this.mapH) * TILE_W
      cloud.x = ((this.time * (12 + i * 5) + i * 180) % (span + 200)) - span / 2
      cloud.y = 40 + i * 70 + Math.sin(this.time * 0.3 + i) * 10
    })
  }
}

function ecologyColor(tile: Tile): number {
  const v = tile.biodiversity / 100
  const r = Math.round(180 - v * 120)
  const g = Math.round(70 + v * 140)
  const b = Math.round(50 + (1 - tile.pollution / 100) * 40)
  return (r << 16) + (g << 8) + b
}

function resourceColor(tile: Tile): number {
  if (tile.timber > 0) return 0xc4923a
  if (tile.kind === 'river') return 0x3ec6c0
  return 0x3a5a48
}

function depositColor(tile: Tile): number {
  if (!tile.deposit) return 0x2a4038
  if (tile.deposit === 'timber') return 0xc4923a
  if (tile.deposit === 'coal') return 0x4a4a48
  if (tile.deposit === 'iron') return 0xb07050
  if (tile.deposit === 'gold') return 0xe0c050
  return 0x3a3a28
}

function heightColor(tile: Tile): number {
  const v = Math.max(0, Math.min(1, tile.elevation / 3))
  const r = Math.round(40 + v * 160)
  const g = Math.round(90 + v * 80)
  const b = Math.round(70 + (1 - v) * 40)
  return (r << 16) + (g << 8) + b
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value))
}
