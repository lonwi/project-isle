import { Application, Container, Graphics, Sprite, Text, Texture } from 'pixi.js'
import { GAME_CONFIG } from '../config.ts'
import { BUILD_COST, type Agent, type BuildingKind, type EligibleTile, type OverlayMode, type SimState, type Tile } from '../sim-core/index.ts'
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
import { ELEV_STEP, isoToScreen, screenToIso, TILE_H, TILE_W } from './iso.ts'
import {
  buildingSpriteId,
  buildingWorldWidth,
  depositSpriteId,
  floraForTile,
  hiddenSiteSpriteId,
  type SpriteId,
} from './spriteMap.ts'
import { bakeTerrainChunks, kindSignature } from './terrain.ts'
import { loadPoiSprites, type PoiSpritePack } from './poiAssets.ts'

export interface BuildPreview {
  kind: BuildingKind
  valid: boolean
  reason: string | null
  costLabel?: string | null
}

export interface RenderUi {
  selectedAgentId: string | null
  overlay: OverlayMode
  eligible: EligibleTile[]
  hover: { x: number; y: number } | null
  guideTiles?: { x: number; y: number }[]
  reforestMarks?: { x: number; y: number; elevation?: number }[]
  buildPreview?: BuildPreview | null
  reasonLabel?: string | null
  tool?: 'inspect' | 'build' | 'forest' | 'explore'
  selectedTile?: { x: number; y: number } | null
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
  progress: Graphics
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
  private poiSprites: PoiSpritePack = {}
  private rainGfx = new Graphics()
  private season: SimState['season'] = 'dry'
  private world = new Container()
  private ground = new Container()
  private waterFx = new Container()
  private objects = new Container()
  private fx = new Container()
  private highlights = new Container()
  private overlayLayer = new Container()
  private fogLayer = new Container()
  private fogSprite = new Sprite()
  private fogTexture: Texture | null = null
  private lastFogKey = ''
  private sites = new Container()
  private agentFx = new Container()
  private pathGfx = new Graphics()
  private ghost = new Sprite()
  private ghostFoot = new Graphics()
  private ghostStroke = new Graphics()
  private ghostLabel = new Text({
    text: '',
    style: { fontFamily: 'Trebuchet MS, Segoe UI, sans-serif', fontSize: 13, fill: 0xf3efe2, fontWeight: '700', stroke: { color: 0x102018, width: 3 } },
  })
  private siteGfx = new Graphics()
  private siteLabels: Text[] = []
  private chunkSprites = new Map<string, Sprite>()
  private chunkTextures = new Map<string, Texture>()
  private terrainScale = 0.5
  private pointers = new Map<number, { x: number; y: number }>()
  private pinchDist = 0
  private decorSprites: { sprite: Sprite | Graphics; x: number; y: number; small?: boolean; pin?: boolean; building?: boolean }[] = []
  private agentVisuals = new Map<string, AgentVisual>()
  private fallbackPins = new Map<string, Texture>()
  private foamSprites: Sprite[] = []
  private rippleSprites: Sprite[] = []
  private clouds: Graphics[] = []
  private cloudShadows: Graphics[] = []
  private waterAnim = new Graphics()
  private landmarkAnims: { gfx: Graphics | Sprite; x: number; y: number; kind: string }[] = []
  private marineLife: Graphics[] = []
  private atmosphereTime = 0
  private coastTiles: { x: number; y: number }[] = []
  private riverTiles: { x: number; y: number }[] = []
  private lastGroundKey = ''
  private lastHighlightKey = ''
  private lastOverlayKey = ''
  private camera = { x: 0, y: 0, zoom: 1.05, tx: 0, ty: 0, tz: 1.05 }
  private dragging = false
  private dragMoved = false
  private lastPointer = { x: 0, y: 0 }
  private onTile: ((x: number, y: number) => void) | null = null
  private onHover: ((x: number, y: number) => void) | null = null
  private onCancel: (() => void) | null = null
  private hoveredAgentId: string | null = null
  private time = 0
  private lastBuildingKey = ''
  private lastSortKey = ''
  private canvas: HTMLCanvasElement
  private ready = false
  private destroyed = false
  private mapW: number = GAME_CONFIG.mapWidth
  private mapH: number = GAME_CONFIG.mapHeight
  private elevations: number[] = []
  private focusedKey = ''
  private inputHandlers: [string, EventListenerOrEventListenerObject, AddEventListenerOptions | boolean | undefined][] = []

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
    this.poiSprites = await loadPoiSprites()
    if (this.destroyed) {
      this.safeDestroyApp()
      return
    }
    this.agentFx.addChild(this.pathGfx)
    this.ghost.anchor.set(0.5, 0.86)
    this.ghost.alpha = 0.78
    this.ghost.visible = false
    this.ghostLabel.anchor.set(0, 0.5)
    this.ghostLabel.visible = false
    this.sites.addChild(this.ghostFoot, this.ghost, this.ghostStroke, this.ghostLabel, this.siteGfx)
    this.waterFx.addChild(this.waterAnim)
    this.fogSprite.anchor.set(0)
    this.fogLayer.addChild(this.fogSprite)
    this.fx.addChild(this.rainGfx)
    this.world.addChild(this.ground, this.waterFx, this.objects, this.fogLayer, this.highlights, this.sites, this.agentFx, this.overlayLayer, this.fx)
    this.app.stage.addChild(this.world)
    this.bindInput()
    this.ready = true
  }

  destroy(): void {
    this.destroyed = true
    this.unbindInput()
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

  setHandlers(onTile: (x: number, y: number) => void, onHover: (x: number, y: number) => void, onCancel?: () => void): void {
    this.onTile = onTile
    this.onHover = onHover
    this.onCancel = onCancel ?? null
  }

  resize(): void {
    if (!this.ready) return
    this.app.resize()
    this.clampCamera()
  }

  frame(state: SimState, ui: RenderUi, dt: number): void {
    this.time += dt
    if (state.speed > 0) this.atmosphereTime += dt
    this.mapW = state.width
    this.mapH = state.height
    this.season = state.season
    this.elevations = state.tiles.map((tile) => tile.elevation)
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
    this.syncFog(state)
    this.syncAgents(state, ui, dt)
    this.syncHighlights(ui)
    this.syncSites(state, ui)
    this.syncOverlay(state, ui.overlay)
    this.cull()
    this.animateAtmosphere()
  }

  zoomBy(factor: number, cx?: number, cy?: number): void {
    if (!this.ready || this.destroyed) return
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
    const pos = isoToScreen(x, y, this.tileElevation(x, y))
    const viewW = this.app.screen.width
    const viewH = this.app.screen.height
    this.camera.tx = viewW / 2 - pos.sx * this.camera.tz
    this.camera.ty = viewH / 2 - pos.sy * this.camera.tz
    this.clampCamera()
    this.snapCamera()
  }

  focusTile(x: number, y: number): void {
    if (this.camera.tz < 1.05) this.camera.tz = 1.05
    const pos = isoToScreen(x, y, this.tileElevation(x, y))
    const viewW = this.app.screen.width
    const viewH = this.app.screen.height
    this.camera.tx = viewW / 2 - pos.sx * this.camera.tz
    this.camera.ty = viewH / 2 - pos.sy * this.camera.tz
    this.clampCamera()
    this.snapCamera()
  }

  zoomToOverview(): void {
    this.camera.tz = this.minZoom() * 1.15
    const center = isoToScreen((this.mapW - 1) / 2, (this.mapH - 1) / 2, 0)
    this.camera.tx = this.app.screen.width / 2 - center.sx * this.camera.tz
    this.camera.ty = this.app.screen.height / 2 - center.sy * this.camera.tz
    this.clampCamera()
    this.snapCamera()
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

  private unbindInput(): void {
    const canvas = this.canvas
    for (const [type, handler, options] of this.inputHandlers) {
      canvas.removeEventListener(type, handler, options)
    }
    this.inputHandlers = []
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
    const minY = Math.min(...corners.map((c) => c.sy)) - 6 - 3 * ELEV_STEP
    const maxY = Math.max(...corners.map((c) => c.sy)) + 6
    const zoom = this.camera.tz
    const padX = viewW / 2
    const padY = viewH / 2
    const left = padX - maxX * zoom
    const right = padX - minX * zoom
    const top = padY - maxY * zoom
    const bottom = padY - minY * zoom
    this.camera.tx = Math.min(right, Math.max(left, this.camera.tx))
    this.camera.ty = Math.min(bottom, Math.max(top, this.camera.ty))
  }

  private bindInput(): void {
    const canvas = this.canvas
    canvas.style.touchAction = 'none'
    const listen = (type: string, handler: EventListenerOrEventListenerObject, options?: AddEventListenerOptions | boolean) => {
      canvas.addEventListener(type, handler, options)
      this.inputHandlers.push([type, handler, options])
    }
    listen('contextmenu', (e) => {
      e.preventDefault()
      if (!this.ready || this.destroyed) return
      this.onCancel?.()
    })
    listen('pointerdown', ((e: PointerEvent) => {
      if (!this.ready || this.destroyed) return
      if (e.button === 2) {
        e.preventDefault()
        this.onCancel?.()
        return
      }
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
    }) as EventListener)
    listen('pointermove', ((e: PointerEvent) => {
      if (!this.ready || this.destroyed) return
      const rect = canvas.getBoundingClientRect()
      const px = e.clientX - rect.left
      const py = e.clientY - rect.top
      const tile = this.pickTile(px, py)
      if (tile) this.onHover?.(tile.x, tile.y)
      this.hoveredAgentId = this.pickAgent(px, py)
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
    }) as EventListener)
    const endPointer = ((e: PointerEvent) => {
      if (!this.ready || this.destroyed) return
      this.pointers.delete(e.pointerId)
      if (this.pointers.size < 2) this.pinchDist = 0
      if (this.pointers.size === 0) this.dragging = false
      if (this.dragMoved || this.pointers.size > 0) return
      const rect = canvas.getBoundingClientRect()
      const tile = this.pickTile(e.clientX - rect.left, e.clientY - rect.top)
      if (tile) this.onTile?.(tile.x, tile.y)
    }) as EventListener
    listen('pointerup', endPointer)
    listen('pointercancel', endPointer)
    listen('pointerleave', () => {
      this.hoveredAgentId = null
    })
    listen(
      'wheel',
      ((e: WheelEvent) => {
        e.preventDefault()
        if (!this.ready || this.destroyed) return
        const rect = canvas.getBoundingClientRect()
        this.zoomBy(e.deltaY > 0 ? 0.92 : 1.08, e.clientX - rect.left, e.clientY - rect.top)
      }) as EventListener,
      { passive: false },
    )
  }

  private pickTile(px: number, py: number): { x: number; y: number } | null {
    const wx = (px - this.camera.x) / this.camera.zoom
    const wy = (py - this.camera.y) / this.camera.zoom
    const iso = screenToIso(wx, wy)
    const guessX = Math.round(iso.x)
    const guessY = Math.round(iso.y)
    let best: { x: number; y: number; depth: number; dist: number } | null = null
    for (let y = guessY - 3; y <= guessY + 3; y++) {
      for (let x = guessX - 3; x <= guessX + 3; x++) {
        if (x < 0 || y < 0 || x >= this.mapW || y >= this.mapH) continue
        const elevation = this.elevations[y * this.mapW + x] ?? 0
        const pos = isoToScreen(x, y, elevation)
        const dx = Math.abs(wx - pos.sx) / (TILE_W / 2)
        const dy = Math.abs(wy - pos.sy) / (TILE_H / 2)
        if (dx + dy > 1) continue
        const depth = x + y
        const dist = dx + dy
        if (!best || depth > best.depth || (depth === best.depth && dist < best.dist)) {
          best = { x, y, depth, dist }
        }
      }
    }
    if (best) return { x: best.x, y: best.y }
    return null
  }

  private pickAgent(px: number, py: number): string | null {
    const wx = (px - this.camera.x) / this.camera.zoom
    const wy = (py - this.camera.y) / this.camera.zoom
    const pinMix = clamp01((0.64 - this.camera.zoom) / 0.16)
    const pinWorld = 34 / Math.max(0.16, this.camera.zoom)
    let best: { id: string; dist: number } | null = null
    for (const [id, visual] of this.agentVisuals) {
      const x = pinMix > 0.45 ? visual.pin.position.x : visual.body.position.x
      const y = pinMix > 0.45 ? visual.pin.position.y : visual.body.position.y - 12
      const radius = pinMix > 0.45 ? pinWorld * 0.72 : 24
      const dist = Math.hypot(wx - x, wy - y)
      if (dist <= radius && (!best || dist < best.dist)) best = { id, dist }
    }
    return best?.id ?? null
  }

  private strokeEllipse(
    gfx: Graphics,
    x: number,
    y: number,
    rx: number,
    ry: number,
    width: number,
    color: number,
    alpha: number,
  ): void {
    gfx.beginPath()
    gfx.ellipse(x, y, rx, ry)
    gfx.stroke({ width, color, alpha })
  }

  private fillEllipse(gfx: Graphics, x: number, y: number, rx: number, ry: number, color: number, alpha: number): void {
    gfx.beginPath()
    gfx.ellipse(x, y, rx, ry)
    gfx.fill({ color, alpha })
  }

  private drawReticleTicks(
    gfx: Graphics,
    x: number,
    y: number,
    rx: number,
    ry: number,
    color: number,
    alpha: number,
    width: number,
  ): void {
    const reach = 5.5
    gfx.beginPath()
    gfx.moveTo(x, y - ry - 1)
    gfx.lineTo(x, y - ry - 1 - reach)
    gfx.moveTo(x, y + ry + 1)
    gfx.lineTo(x, y + ry + 1 + reach)
    gfx.moveTo(x - rx - 1, y)
    gfx.lineTo(x - rx - 1 - reach, y)
    gfx.moveTo(x + rx + 1, y)
    gfx.lineTo(x + rx + 1 + reach, y)
    gfx.stroke({ width, color, alpha })
  }

  private drawSelectReticle(gfx: Graphics, x: number, y: number, rx: number, ry: number, pulse: number): void {
    this.fillEllipse(gfx, x, y, rx + 5, ry + 2.4, 0xe0b15a, 0.1 + pulse * 0.08)
    this.strokeEllipse(gfx, x, y, rx + 2.4, ry + 1.2, 3.4, 0x102018, 0.62)
    this.strokeEllipse(gfx, x, y, rx + 1.2, ry + 0.6, 4.2, 0xe8b45a, 0.2 + pulse * 0.16)
    this.strokeEllipse(gfx, x, y, rx, ry, 2.15, 0xf6de8a, 0.96)
    this.drawReticleTicks(gfx, x, y, rx, ry, 0x102018, 0.7, 2.6)
    this.drawReticleTicks(gfx, x, y, rx, ry, 0xf6de8a, 0.95, 1.5)
  }

  private drawHoverReticle(gfx: Graphics, x: number, y: number, rx: number, ry: number): void {
    this.strokeEllipse(gfx, x, y, rx + 1.6, ry + 0.8, 2.8, 0x102018, 0.4)
    this.strokeEllipse(gfx, x, y, rx, ry, 1.7, 0xd8efe8, 0.82)
    this.strokeEllipse(gfx, x, y, rx - 1.4, ry - 0.6, 1.2, 0x7fd4c4, 0.55)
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
    this.coastTiles = baked.coast
    this.riverTiles = state.tiles.filter((tile) => tile.kind === 'river').map((tile) => ({ x: tile.x, y: tile.y }))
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
      const sprite = new Sprite(this.atlas.extras.foam)
      sprite.anchor.set(0.5)
      sprite.tint = 0xf7fffb
      sprite.alpha = 0.42
      const pos = isoToScreen(tile.x, tile.y, this.tileElevation(tile.x, tile.y))
      sprite.position.set(pos.sx, pos.sy + 8)
      sprite.scale.set(0.92, 0.7)
      sprite.rotation = ((tile.x + tile.y) % 5) * 0.18 - 0.3
      this.waterFx.addChild(sprite)
      this.foamSprites.push(sprite)
    }
    for (const tile of coast.filter((_, i) => i % 3 === 0).slice(0, 36)) {
      const sprite = new Sprite(this.atlas.extras.foam)
      sprite.anchor.set(0.5)
      sprite.tint = 0xd8fff6
      sprite.alpha = 0.22
      const pos = isoToScreen(tile.x, tile.y, this.tileElevation(tile.x, tile.y))
      sprite.position.set(pos.sx + 10, pos.sy + 14)
      sprite.scale.set(0.55, 0.4)
      this.waterFx.addChild(sprite)
      this.rippleSprites.push(sprite)
    }
  }

  private syncObjects(state: SimState, overlay: OverlayMode): void {
    if (!this.atlas) return
    const key = `${state.seed}:${kindSignature(state)}:${state.discoveries.join(',')}:${state.buildings.map((b) => `${b.id}${b.mode}`).join(',')}:${overlay}:${state.tiles.filter((tile) => tile.surveyed).length}:${state.tiles.filter((tile) => tile.explored).length}:${state.tiles.filter((tile) => tile.feature).map((tile) => `${tile.feature}${tile.discovered ? 1 : 0}${Math.round(tile.featureHealth)}`).join(',')}:${state.agents.map((agent) => `${agent.id}:${agent.catalogId}`).join(',')}`
    if (key !== this.lastBuildingKey) {
      this.clearLayer(this.objects)
      this.agentVisuals.clear()
      this.decorSprites = []
      this.landmarkAnims = []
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
          this.decorSprites.push({ sprite, x: building.x, y: building.y, building: true })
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
        sprite.scale.set(building.kind === 'road' ? 1 : 0.78)
        sprite.zIndex = pos.sy
        if (building.kind === 'road') sprite.alpha = 0.9
        this.objects.addChild(sprite)
        this.decorSprites.push({ sprite, x: building.x, y: building.y, building: true })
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
    const progress = new Graphics()
    const pinTex = pinTexture(this.agentPack, agent.catalogId) ?? this.rolePin(agent.role)
    const pin = new Sprite(pinTex)
    pin.anchor.set(0.5)
    const rim = new Graphics()
    this.objects.addChild(shadow, halo, ring, body, progress, pin, rim)
    this.agentVisuals.set(agent.id, {
      body,
      shadow,
      ring,
      halo,
      progress,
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
    this.pathGfx.beginPath()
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
      visual.progress.clear()
      visual.rim.clear()
      visual.halo.beginPath()
      visual.ring.beginPath()
      visual.progress.beginPath()
      visual.rim.beginPath()
      const working = !agent.moving && agent.progressMax > 0
      const hovered = this.hoveredAgentId === agent.id
      if (working) {
        const pulse = 0.22 + Math.sin(this.time * 4.2 + agent.x) * 0.1
        this.fillEllipse(visual.halo, pos.sx, pos.sy + 2.4, 15, 6.4, 0x3ec6c0, pulse * (1 - pinMix * 0.4))
        this.strokeEllipse(visual.halo, pos.sx, pos.sy + 2.4, 17.5, 7.4, 1.35, 0x7fd4c4, 0.72)
      }
      visual.halo.zIndex = selected ? 35999 + pos.sy : pos.sy + 0.55
      visual.halo.alpha = 1 - pinMix * 0.35

      const groundRx = pinMix > 0.5 ? 16 : 21
      const groundRy = pinMix > 0.5 ? 7.6 : 9.2
      if (selected) {
        const pulse = 0.5 + Math.sin(this.time * 2.7 + agent.x) * 0.5
        this.drawSelectReticle(visual.ring, pos.sx, pos.sy + 1.2, groundRx, groundRy, pulse)
      } else if (hovered) {
        this.drawHoverReticle(visual.ring, pos.sx, pos.sy + 1.2, groundRx - 1.2, groundRy - 0.5)
      }
      visual.ring.zIndex = selected || hovered ? 36001 + pos.sy : pos.sy + 0.86
      if (agent.progressMax > 0 && pinMix < 0.85) {
        const pct = agent.moving ? 0.35 : agent.progress / Math.max(1, agent.progressMax)
        const py = pos.sy - (visual.painted ? 38 : 28)
        const start = -Math.PI / 2
        visual.progress.moveTo(pos.sx + Math.cos(start) * 9, py + Math.sin(start) * 9)
        visual.progress.arc(pos.sx, py, 9, start, start + Math.PI * 2 * Math.max(0.04, pct))
        visual.progress.stroke({ width: 2.4, color: 0xe8d48a })
      }
      visual.progress.zIndex = selected ? 36002 + pos.sy : pos.sy + 0.9
      visual.progress.visible = showMini
      visual.progress.alpha = showMini ? 1 - pinMix : 0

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
        visual.rim.beginPath()
        visual.rim.circle(pinX, pinY, pinWorld * 0.54)
        visual.rim.fill({ color: 0x102018, alpha: 0.42 * pinMix })
        visual.rim.beginPath()
        visual.rim.circle(pinX, pinY, pinWorld * 0.52)
        visual.rim.stroke({ width: Math.max(2.2, 3.1 / this.camera.zoom), color: rim, alpha: pinMix })
        if (selected) {
          const pulse = 0.5 + Math.sin(this.time * 2.7 + agent.x) * 0.5
          visual.rim.beginPath()
          visual.rim.circle(pinX, pinY, pinWorld * 0.7)
          visual.rim.stroke({ width: Math.max(2.4, 3.4 / this.camera.zoom), color: 0x102018, alpha: 0.7 * pinMix })
          visual.rim.beginPath()
          visual.rim.circle(pinX, pinY, pinWorld * 0.64)
          visual.rim.stroke({
            width: Math.max(2.2, 3.2 / this.camera.zoom),
            color: 0xf6de8a,
            alpha: (0.82 + pulse * 0.16) * pinMix,
          })
        } else if (hovered) {
          visual.rim.beginPath()
          visual.rim.circle(pinX, pinY, pinWorld * 0.62)
          visual.rim.stroke({ width: Math.max(1.8, 2.6 / this.camera.zoom), color: 0xd8efe8, alpha: 0.9 * pinMix })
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
      const blocked = occupied.has(`${tile.x},${tile.y}`)
      if (blocked && !tile.feature) continue
      const pos = isoToScreen(tile.x, tile.y, tile.elevation)
      if (blocked && tile.feature) {
        if (tile.explored && tile.discovered) this.placeLandmark(tile, pos.sx, pos.sy)
        continue
      }
      if (this.pack) {
        const openLandmark = Boolean(tile.feature && tile.explored && tile.discovered)
        for (const flora of floraForTile(tile, state.seed, dense)) {
          if (openLandmark && flora.id !== 'undergrowth_fern') continue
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
        if ((tile.surveyed && tile.deposit && tile.deposit !== 'timber' && tile.depositAmount > 0) || (tile.discovered && tile.hiddenSite)) {
          this.placeDiscoveryPin(tile, pos.sx, pos.sy)
        }
        if (tile.feature && tile.explored && tile.discovered) this.placeLandmark(tile, pos.sx, pos.sy)
        continue
      }
      const forested = tile.kind === 'forest' || tile.kind === 'jungle'
      if (forested && !(tile.feature && tile.discovered)) {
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
      if ((tile.surveyed && tile.deposit && tile.deposit !== 'timber' && tile.depositAmount > 0) || (tile.discovered && tile.hiddenSite)) {
        this.placeDiscoveryPin(tile, pos.sx, pos.sy)
      }
      if (tile.feature && tile.explored && tile.discovered) this.placeLandmark(tile, pos.sx, pos.sy)
    }
  }

  private placeDiscoveryPin(tile: Tile, sx: number, sy: number): void {
    const pin = new Graphics()
    const color = tile.hiddenSite === 'sanctuary' ? 0xf0d27a : tile.hiddenSite ? 0xd48ad8 : tile.deposit === 'gold' ? 0xe0c050 : 0x7fe0d2
    const top = sy - 62
    pin.moveTo(sx, top)
    pin.lineTo(sx + 11, top + 14)
    pin.lineTo(sx, top + 26)
    pin.lineTo(sx - 11, top + 14)
    pin.closePath()
    pin.fill({ color, alpha: 0.96 })
    pin.stroke({ width: 1.8, color: 0x102018, alpha: 0.82 })
    pin.zIndex = 42000 + sy
    this.objects.addChild(pin)
    this.decorSprites.push({ sprite: pin, x: tile.x, y: tile.y, small: false, pin: true })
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
    const pos = isoToScreen(water.x, water.y, water.elevation)
    this.placePackedSprite('jetty_canoe', pos.sx, pos.sy + 4, 67 / 240, water.x < x, 0xffffff, 0.22, water.x, water.y, false)
  }

  private ensureClouds(): void {
    if (this.clouds.length > 0) return
    for (let i = 0; i < 4; i++) {
      const shadow = new Graphics()
      shadow.ellipse(0, 0, 78 + i * 18, 22 + i * 4)
      shadow.fill({ color: 0x102018, alpha: 0.08 })
      this.fx.addChild(shadow)
      this.cloudShadows.push(shadow)
      const cloud = new Graphics()
      cloud.ellipse(-18, 2, 46 + i * 10, 16 + i * 3)
      cloud.ellipse(16, -2, 52 + i * 8, 18 + i * 3)
      cloud.ellipse(0, 4, 38 + i * 6, 14)
      cloud.fill({ color: 0xf4f7f2, alpha: 0.22 })
      this.fx.addChild(cloud)
      this.clouds.push(cloud)
    }
    if (this.marineLife.length === 0) {
      for (let i = 0; i < 5; i++) {
        const life = new Graphics()
        this.fx.addChild(life)
        this.marineLife.push(life)
      }
    }
  }

  private syncHighlights(ui: RenderUi): void {
    if (!this.atlas) return
    const guide = ui.guideTiles ?? []
    const reforest = ui.reforestMarks ?? []
    const tool = ui.tool ?? 'inspect'
    const highlightKey = `${tool}:${ui.hover?.x ?? ''},${ui.hover?.y ?? ''}:${ui.selectedTile?.x ?? ''},${ui.selectedTile?.y ?? ''}:${ui.eligible.filter((t) => t.reachable).map((t) => `${t.x},${t.y}`).join(';')}:${guide.map((t) => `${t.x},${t.y}`).join(';')}:${reforest.map((t) => `${t.x},${t.y}`).join(';')}:${ui.buildPreview?.kind ?? ''}`
    if (highlightKey === this.lastHighlightKey) return
    this.lastHighlightKey = highlightKey
    this.clearLayer(this.highlights)

    if (tool === 'forest') {
      const focus = this.forestFocus(ui, reforest)
      for (const tile of reforest) {
        if (focus && tile.x === focus.x && tile.y === focus.y) continue
        const pos = isoToScreen(tile.x, tile.y, tile.elevation ?? this.tileElevation(tile.x, tile.y))
        const g = new Graphics()
        this.fillDiamond(g, pos.sx, pos.sy, 0x3dcc8a, 0.18)
        this.highlights.addChild(g)
      }
      if (focus) this.drawForestFocus(focus.x, focus.y, focus.elevation)
      return
    }

    if (tool === 'build') {
      for (const tile of ui.eligible.filter((item) => item.reachable)) {
        if (ui.hover && tile.x === ui.hover.x && tile.y === ui.hover.y) continue
        const pos = isoToScreen(tile.x, tile.y, this.tileElevation(tile.x, tile.y))
        const g = new Graphics()
        this.fillDiamond(g, pos.sx, pos.sy, 0xd6f096, 0.12)
        this.highlights.addChild(g)
      }
      return
    }

    if (tool === 'explore') {
      if (ui.hover) {
        const neighbors = ui.eligible
          .filter((tile) => tile.reachable && Math.max(Math.abs(tile.x - ui.hover!.x), Math.abs(tile.y - ui.hover!.y)) === 1)
          .slice(0, 2)
        for (const tile of neighbors) {
          const pos = isoToScreen(tile.x, tile.y, this.tileElevation(tile.x, tile.y))
          const g = new Graphics()
          this.fillDiamond(g, pos.sx, pos.sy, 0xd6f096, 0.08)
          this.highlights.addChild(g)
        }
        const pos = isoToScreen(ui.hover.x, ui.hover.y, this.tileElevation(ui.hover.x, ui.hover.y))
        const g = new Graphics()
        this.drawDiamond(g, pos.sx, pos.sy, 0xfff4c8, 0.06, 0xfff4c8, 0.92, 1.6)
        this.highlights.addChild(g)
      }
      return
    }

    for (const tile of guide) {
      const pos = isoToScreen(tile.x, tile.y, this.tileElevation(tile.x, tile.y))
      const g = new Graphics()
      this.drawDiamond(g, pos.sx, pos.sy, 0xd6f096, 0.1, 0xe8f6b8, 0.55, 1.4)
      this.highlights.addChild(g)
    }
    if (ui.hover) {
      const pos = isoToScreen(ui.hover.x, ui.hover.y, this.tileElevation(ui.hover.x, ui.hover.y))
      const g = new Graphics()
      this.drawDiamond(g, pos.sx, pos.sy, 0xfff4c8, 0.06, 0xfff4c8, 0.9, 1.5)
      this.highlights.addChild(g)
    }
  }

  private forestFocus(
    ui: RenderUi,
    reforest: { x: number; y: number; elevation?: number }[],
  ): { x: number; y: number; elevation: number } | null {
    const hover = ui.hover
    if (hover) {
      const mark = reforest.find((tile) => tile.x === hover.x && tile.y === hover.y)
      if (mark) return { x: mark.x, y: mark.y, elevation: mark.elevation ?? this.tileElevation(mark.x, mark.y) }
    }
    const selected = ui.selectedTile
    if (selected) {
      const mark = reforest.find((tile) => tile.x === selected.x && tile.y === selected.y)
      if (mark) return { x: mark.x, y: mark.y, elevation: mark.elevation ?? this.tileElevation(mark.x, mark.y) }
    }
    return null
  }

  private drawForestFocus(x: number, y: number, elevation: number): void {
    const pos = isoToScreen(x, y, elevation)
    const g = new Graphics()
    this.drawDiamond(g, pos.sx, pos.sy, 0x3dcc8a, 0.16, 0x9dffd0, 0.95, 1.8)
    g.circle(pos.sx, pos.sy - 16, 3.2)
    g.fill({ color: 0x9dffd0, alpha: 0.95 })
    g.moveTo(pos.sx, pos.sy - 20)
    g.lineTo(pos.sx, pos.sy - 12)
    g.stroke({ width: 1.3, color: 0x1f7a4a, alpha: 0.9 })
    this.highlights.addChild(g)
  }

  private tileElevation(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.mapW || y >= this.mapH) return 0
    return this.elevations[y * this.mapW + x] ?? 0
  }

  private fillDiamond(g: Graphics, sx: number, sy: number, fill: number, fillAlpha: number): void {
    g.moveTo(sx, sy - TILE_H / 2)
    g.lineTo(sx + TILE_W / 2, sy)
    g.lineTo(sx, sy + TILE_H / 2)
    g.lineTo(sx - TILE_W / 2, sy)
    g.closePath()
    g.fill({ color: fill, alpha: fillAlpha })
  }

  private drawDiamond(g: Graphics, sx: number, sy: number, fill: number, fillAlpha: number, stroke: number, strokeAlpha: number, width = 1.8): void {
    g.moveTo(sx, sy - TILE_H / 2)
    g.lineTo(sx + TILE_W / 2, sy)
    g.lineTo(sx, sy + TILE_H / 2)
    g.lineTo(sx - TILE_W / 2, sy)
    g.closePath()
    g.fill({ color: fill, alpha: fillAlpha })
    g.stroke({ width, color: stroke, alpha: strokeAlpha })
  }

  private syncSites(state: SimState, ui: RenderUi): void {
    this.siteGfx.clear()
    this.siteGfx.beginPath()
    this.ghostFoot.clear()
    this.ghostFoot.beginPath()
    this.ghostStroke.clear()
    this.ghostStroke.beginPath()
    for (const label of this.siteLabels) label.visible = false
    const preview = ui.buildPreview
    if (preview && ui.hover) {
      const tile = state.tiles[ui.hover.y * state.width + ui.hover.x]
      const pos = isoToScreen(ui.hover.x, ui.hover.y, tile?.elevation ?? 0)
      const spriteId = buildingSpriteId(preview.kind)
      const packed = spriteId ? spriteTexture(this.pack, spriteId) : null
      this.drawDiamond(
        this.ghostFoot,
        pos.sx,
        pos.sy,
        preview.valid ? 0x6fce62 : 0xe06048,
        0.42,
        preview.valid ? 0xd8ffb0 : 0xffc2b4,
        0,
        1,
      )
      this.drawDiamond(
        this.ghostStroke,
        pos.sx,
        pos.sy,
        preview.valid ? 0x6fce62 : 0xe06048,
        0,
        preview.valid ? 0xeaffc4 : 0xffd0c6,
        1,
        3.8,
      )
      if (packed && spriteId) {
        this.ghost.texture = packed
        const [ax, ay] = spriteAnchor(this.pack, spriteId)
        this.ghost.anchor.set(ax, ay)
        const width = spritePixelWidth(this.pack, spriteId, packed.width)
        this.ghost.scale.set(buildingWorldWidth(spriteId) / width)
        this.ghost.position.set(pos.sx, pos.sy)
        this.ghost.tint = preview.valid ? 0xffffff : 0xffb0a0
        this.ghost.visible = true
      } else if (this.atlas) {
        const tex = this.atlas.buildings[preview.kind]
        if (tex) {
          this.ghost.texture = tex
          this.ghost.anchor.set(0.5, 0.86)
          this.ghost.scale.set(1)
          this.ghost.position.set(pos.sx, pos.sy + 8)
          this.ghost.visible = true
        }
      }
      const cost = BUILD_COST[preview.kind as keyof typeof BUILD_COST]
      const reason = preview.valid ? '' : ui.reasonLabel ? ` · ${ui.reasonLabel}` : ''
      const costText = preview.costLabel ?? (cost ? `-${cost.emu} $ · ${cost.timber}` : '')
      this.ghostLabel.text = costText ? `${costText}${reason}` : reason
      const badgeX = pos.sx + 26
      const badgeY = pos.sy - 42
      const badgeW = Math.max(78, this.ghostLabel.text.length * 7.4 + 16)
      this.ghostFoot.roundRect(badgeX - 6, badgeY - 12, badgeW, 24, 8)
      this.ghostFoot.fill({ color: 0x102018, alpha: 0.86 })
      this.ghostFoot.roundRect(badgeX - 6, badgeY - 12, badgeW, 24, 8)
      this.ghostFoot.stroke({ width: 1.4, color: preview.valid ? 0xe0b15a : 0xe07050, alpha: 0.9 })
      this.ghostLabel.position.set(badgeX, badgeY)
      this.ghostLabel.visible = true
    } else {
      this.ghost.visible = false
      this.ghostLabel.visible = false
      this.ghostFoot.clear()
      this.ghostStroke.clear()
    }

    let labelIndex = 0
    for (const agent of state.agents) {
      const task = agent.tasks[0]
      if (!task || task.kind !== 'build' || !task.buildingKind) continue
      const tile = state.tiles[task.y * state.width + task.x]
      const pos = isoToScreen(task.x, task.y, tile?.elevation ?? 0)
      const working = !agent.moving && agent.x === task.x && agent.y === task.y
      const pct = working ? agent.progress / Math.max(1, agent.progressMax) : 0.08
      this.siteGfx.ellipse(pos.sx, pos.sy + 2, 26, 12)
      this.siteGfx.fill({ color: 0x6a5430, alpha: 0.28 })
      const rise = 10 + pct * 28
      this.siteGfx.rect(pos.sx - 16, pos.sy - rise, 32, rise)
      this.siteGfx.fill({ color: 0xc4a06a, alpha: 0.28 + pct * 0.25 })
      this.siteGfx.moveTo(pos.sx - 18, pos.sy)
      this.siteGfx.lineTo(pos.sx - 18, pos.sy - rise - 6)
      this.siteGfx.lineTo(pos.sx + 18, pos.sy - rise - 6)
      this.siteGfx.lineTo(pos.sx + 18, pos.sy)
      this.siteGfx.stroke({ width: 1.6, color: 0xe8d48a, alpha: 0.7 })
      for (let i = 0; i < 5; i++) {
        const dx = Math.sin(this.time * 6 + i * 1.7 + task.x) * 14
        const dy = -((this.time * 18 + i * 9) % 22)
        this.siteGfx.circle(pos.sx + dx, pos.sy + dy, 1.6)
        this.siteGfx.fill({ color: i % 2 === 0 ? 0xf0d27a : 0xd8c48a, alpha: 0.7 })
      }
      const barW = 46
      const barY = pos.sy - rise - 18
      this.siteGfx.roundRect(pos.sx - barW / 2, barY, barW, 10, 5)
      this.siteGfx.fill({ color: 0x102018, alpha: 0.82 })
      this.siteGfx.roundRect(pos.sx - barW / 2 + 1, barY + 1, Math.max(2, (barW - 2) * pct), 8, 4)
      this.siteGfx.fill({ color: 0xe0b15a, alpha: 0.98 })
      const label = this.siteLabel(labelIndex++)
      label.text = `${Math.round(pct * 100)}%`
      label.position.set(pos.sx, barY - 12)
      label.visible = true
    }
  }

  private siteLabel(index: number): Text {
    let label = this.siteLabels[index]
    if (!label) {
      label = new Text({
        text: '',
        style: { fontFamily: 'Trebuchet MS, Segoe UI, sans-serif', fontSize: 13, fill: 0xf3efe2, fontWeight: '700', stroke: { color: 0x102018, width: 3 } },
      })
      label.anchor.set(0.5)
      this.sites.addChild(label)
      this.siteLabels.push(label)
    }
    return label
  }

  private syncFog(state: SimState): void {
    const explored = state.tiles.reduce((count, tile) => count + (tile.explored ? 1 : 0), 0)
    const key = `${state.seed}:${explored}`
    if (key === this.lastFogKey && this.fogTexture) {
      this.fogSprite.alpha = 0.94 + Math.sin(this.atmosphereTime * 0.55) * 0.04
      return
    }
    this.lastFogKey = key
    this.bakeFog(state)
  }

  private bakeFog(state: SimState): void {
    const pad = 78
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const tile of state.tiles) {
      const pos = isoToScreen(tile.x, tile.y, tile.elevation)
      minX = Math.min(minX, pos.sx - pad)
      minY = Math.min(minY, pos.sy - pad)
      maxX = Math.max(maxX, pos.sx + pad)
      maxY = Math.max(maxY, pos.sy + pad)
    }
    const worldW = Math.max(1, maxX - minX)
    const worldH = Math.max(1, maxY - minY)
    const scale = Math.min(0.42, 2048 / worldW, 2048 / worldH)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(2, Math.ceil(worldW * scale))
    canvas.height = Math.max(2, Math.ceil(worldH * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const exploredKeys = new Set(state.tiles.filter((tile) => tile.explored).map((tile) => `${tile.x},${tile.y}`))
    const nearExplored = (x: number, y: number) => {
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (exploredKeys.has(`${x + dx},${y + dy}`)) return true
        }
      }
      return false
    }

    for (const tile of state.tiles) {
      if (tile.explored) continue
      const pos = isoToScreen(tile.x, tile.y, tile.elevation)
      const n = hash2(tile.x, tile.y, state.seed + 77)
      const edge = nearExplored(tile.x, tile.y)
      const jitter = hash2(tile.y, tile.x, state.seed + 91)
      const cx = (pos.sx - minX + (n - 0.5) * 22) * scale
      const cy = (pos.sy - minY - 6 + (jitter - 0.5) * 14) * scale
      const radius = (edge ? 38 : 68) * scale * (0.96 + n * 0.16)
      const alpha = edge ? 0.28 + n * 0.08 : 0.46 + n * 0.08
      const rgb = tile.kind === 'ocean' || tile.kind === 'river' ? '206,224,232' : '222,234,220'
      const mist = ctx.createRadialGradient(cx, cy, radius * 0.08, cx, cy, radius)
      mist.addColorStop(0, `rgba(${rgb},${alpha})`)
      mist.addColorStop(0.62, `rgba(${rgb},${alpha * 0.62})`)
      mist.addColorStop(1, `rgba(${rgb},0)`)
      ctx.fillStyle = mist
      ctx.beginPath()
      ctx.ellipse(cx, cy, radius, radius * 0.78, (n - 0.5) * 0.4, 0, Math.PI * 2)
      ctx.fill()
      if (n > 0.4) {
        const puff = ctx.createRadialGradient(cx + 8 * scale, cy - 7 * scale, 2, cx + 8 * scale, cy - 7 * scale, radius * 0.62)
        puff.addColorStop(0, `rgba(247,250,246,${0.16 + n * 0.1})`)
        puff.addColorStop(1, 'rgba(247,250,246,0)')
        ctx.fillStyle = puff
        ctx.beginPath()
        ctx.ellipse(cx + 8 * scale, cy - 7 * scale, radius * 0.62, radius * 0.4, 0, 0, Math.PI * 2)
        ctx.fill()
      }
    }

    ctx.globalCompositeOperation = 'destination-out'
    for (const tile of state.tiles) {
      if (!tile.explored) continue
      const pos = isoToScreen(tile.x, tile.y, tile.elevation)
      const cx = (pos.sx - minX) * scale
      const cy = (pos.sy - minY) * scale
      const radius = 34 * scale
      const hole = ctx.createRadialGradient(cx, cy, radius * 0.42, cx, cy, radius)
      hole.addColorStop(0, 'rgba(0,0,0,0.96)')
      hole.addColorStop(0.72, 'rgba(0,0,0,0.62)')
      hole.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = hole
      ctx.beginPath()
      ctx.ellipse(cx, cy, radius * 1.2, radius * 0.78, 0, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalCompositeOperation = 'source-over'

    const soft = document.createElement('canvas')
    soft.width = canvas.width
    soft.height = canvas.height
    const softCtx = soft.getContext('2d')
    if (softCtx) {
      softCtx.filter = 'blur(11px)'
      softCtx.drawImage(canvas, 0, 0)
    }

    this.fogTexture?.destroy(true)
    this.fogTexture = Texture.from(softCtx ? soft : canvas)
    this.fogSprite.texture = this.fogTexture
    this.fogSprite.position.set(minX, minY)
    this.fogSprite.scale.set(1 / scale)
    this.fogSprite.alpha = 0.96
  }

  private syncOverlay(state: SimState, overlay: OverlayMode): void {
    const overlayKey = `${overlay}:${Math.round(this.camera.x)}:${Math.round(this.camera.y)}:${this.camera.zoom.toFixed(2)}:${Math.floor(state.tick / 8)}:${state.tiles.filter((tile) => tile.surveyed).length}:${state.discoveries.length}:${state.buildings.map((b) => `${b.id}${b.priority}${b.stalled}`).join(',')}`
    if (overlayKey === this.lastOverlayKey) return
    this.lastOverlayKey = overlayKey
    this.clearLayer(this.overlayLayer)
    if (overlay === 'default') return
    for (const tile of state.tiles) {
      if (!tile.explored || tile.kind === 'ocean' || !this.tileOnScreen(tile.x, tile.y, tile.elevation)) continue
      if (overlay === 'deposits' && (!tile.deposit || tile.depositAmount <= 0)) continue
      const pos = isoToScreen(tile.x, tile.y, tile.elevation)
      const g = new Graphics()
      if (overlay === 'survey') {
        if (tile.surveyed) this.fillDiamond(g, pos.sx, pos.sy, 0x3ec6c0, 0.12)
        else {
          g.destroy()
          continue
        }
        this.overlayLayer.addChild(g)
        continue
      }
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
        const buildingTile = state.tiles[building.y * state.width + building.x]
        const hqTile = state.tiles[hq.y * state.width + hq.x]
        const a = isoToScreen(building.x, building.y, buildingTile?.elevation ?? 0)
        const b = isoToScreen(hq.x, hq.y, hqTile?.elevation ?? 0)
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
      const onScreen = this.tileOnScreen(item.x, item.y, this.tileElevation(item.x, item.y))
      const small = item.small || (item.sprite instanceof Sprite && item.sprite.texture.width <= 36)
      const covered = occupied.has(`${item.x},${item.y}`) && !small && !item.pin && !item.building
      item.sprite.visible = onScreen && !covered && !(hideSmall && small && !item.pin)
    }
    for (const child of this.highlights.children) {
      child.visible = true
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
    const viewW = this.app.screen?.width ?? 0
    const viewH = this.app.screen?.height ?? 0
    return x > -pad && y > -pad && x < viewW + pad && y < viewH + pad
  }

  private clearLayer(layer: Container): void {
    const children = layer.removeChildren()
    for (const child of children) child.destroy()
  }

  private animateAtmosphere(): void {
    const t = this.atmosphereTime
    const pulse = 0.22 + Math.sin(t * 1.5) * 0.08
    for (const sprite of this.foamSprites) {
      sprite.alpha = pulse
      sprite.y += Math.sin(t * 1.2 + sprite.x * 0.02) * 0.02
    }
    this.rippleSprites.forEach((sprite, i) => {
      sprite.alpha = 0.1 + Math.sin(t * 1.8 + i) * 0.08
      sprite.x += Math.sin(t * 0.7 + i) * 0.04
    })
    this.drawWaterMotion(t)
    this.clouds.forEach((cloud, i) => {
      const span = Math.max(this.mapW, this.mapH) * TILE_W
      const x = ((t * (10 + i * 4) + i * 180) % (span + 240)) - span / 2
      const y = 36 + i * 64 + Math.sin(t * 0.3 + i) * 10
      cloud.x = x
      cloud.y = y
      const shadow = this.cloudShadows[i]
      if (shadow) {
        shadow.x = x + 18
        shadow.y = y + 46
      }
    })
    this.landmarkAnims.forEach((item, i) => {
      const sprite = item.gfx instanceof Sprite
      if (item.kind === 'waterfall') {
        item.gfx.alpha = 0.72 + Math.sin(t * 4 + i) * 0.18
        if (!sprite) item.gfx.y = Math.sin(t * 3 + i) * 0.6
      } else if (item.kind === 'bat_cave') {
        item.gfx.alpha = sprite ? 0.92 + Math.sin(t * 2.2 + i) * 0.06 : 0.35 + Math.max(0, Math.sin(t * 2.2 + i)) * 0.55
        if (!sprite) item.gfx.x = Math.sin(t * 3.4 + i) * 3
      } else if (item.kind === 'turtle_beach' || item.kind === 'fishing_bank' || item.kind === 'coral_reef' || item.kind === 'hot_springs') {
        item.gfx.alpha = 0.82 + Math.sin(t * 1.6 + i) * 0.12
      }
    })
    this.drawMarineLife(t)
    this.drawRain(t)
  }

  private drawRain(t: number): void {
    this.rainGfx.clear()
    if (this.season !== 'rainy') return
    const span = Math.max(this.mapW, this.mapH) * TILE_W
    for (let i = 0; i < 48; i++) {
      const x = ((i * 97 + t * 40) % (span + 80)) - span / 2
      const y = ((i * 53 + t * 90) % 420) - 40
      this.rainGfx.moveTo(x, y)
      this.rainGfx.lineTo(x - 4, y + 12)
      this.rainGfx.stroke({ width: 1.1, color: 0xc8e8f0, alpha: 0.28 })
    }
  }

  private drawWaterMotion(t: number): void {
    this.waterAnim.clear()
    const coast = this.coastTiles.slice(0, 48)
    for (let i = 0; i < coast.length; i++) {
      const tile = coast[i]
      const pos = isoToScreen(tile.x, tile.y, this.tileElevation(tile.x, tile.y))
      const lap = Math.sin(t * 1.7 + i * 0.6) * 3
      this.waterAnim.moveTo(pos.sx - 16, pos.sy + 8 + lap)
      this.waterAnim.quadraticCurveTo(pos.sx, pos.sy + 12 + lap, pos.sx + 16, pos.sy + 8 + lap)
      this.waterAnim.stroke({ width: 1.4, color: 0xf4fffb, alpha: 0.28 + Math.sin(t * 2 + i) * 0.1 })
    }
    const rivers = this.riverTiles.filter((_, i) => i % 2 === 0).slice(0, 40)
    for (let i = 0; i < rivers.length; i++) {
      const tile = rivers[i]
      const pos = isoToScreen(tile.x, tile.y, this.tileElevation(tile.x, tile.y))
      const flow = ((t * 18 + i * 7) % 16) - 8
      this.waterAnim.circle(pos.sx + flow * 0.4, pos.sy + flow * 0.2, 1.3)
      this.waterAnim.fill({ color: 0xd8fff8, alpha: 0.45 })
    }
    for (let i = 0; i < Math.min(12, coast.length); i++) {
      const tile = coast[i]
      const pos = isoToScreen(tile.x, tile.y, this.tileElevation(tile.x, tile.y))
      const drift = Math.sin(t * 1.1 + i) * 10
      this.waterAnim.moveTo(pos.sx - 14 + drift, pos.sy + 18)
      this.waterAnim.lineTo(pos.sx + 10 + drift, pos.sy + 21)
      this.waterAnim.stroke({ width: 1.1, color: 0xb8fff4, alpha: 0.18 })
    }
  }

  private drawMarineLife(t: number): void {
    if (this.marineLife.length === 0 || this.coastTiles.length === 0) return
    this.marineLife.forEach((life, i) => {
      life.clear()
      const tile = this.coastTiles[(i * 11) % this.coastTiles.length]
      const pos = isoToScreen(tile.x, tile.y, this.tileElevation(tile.x, tile.y))
      if (i % 3 === 0) {
        const swim = Math.sin(t * 0.7 + i) * 18
        life.ellipse(pos.sx + 22 + swim, pos.sy + 16, 7, 2.4)
        life.fill({ color: 0x2f6a58, alpha: 0.55 })
        life.moveTo(pos.sx + 28 + swim, pos.sy + 14)
        life.lineTo(pos.sx + 32 + swim, pos.sy + 10)
        life.stroke({ width: 1.2, color: 0x2f6a58, alpha: 0.55 })
      } else if (i % 3 === 1) {
        const fly = ((t * 16 + i * 40) % 80) - 40
        life.moveTo(pos.sx + fly, pos.sy - 28)
        life.lineTo(pos.sx + fly + 6, pos.sy - 32)
        life.lineTo(pos.sx + fly + 12, pos.sy - 28)
        life.stroke({ width: 1.3, color: 0xf4efe0, alpha: 0.7 })
      } else {
        life.ellipse(pos.sx - 10, pos.sy + 10, 8, 3.2)
        life.fill({ color: 0x3a8a62, alpha: 0.28 + Math.sin(t + i) * 0.08 })
      }
    })
  }

  private placeLandmark(tile: Tile, sx: number, sy: number): void {
    const texture = tile.feature ? this.poiSprites[tile.feature] : undefined
    if (texture && tile.feature) {
      this.placePoiSprite(tile, sx, sy, texture)
      return
    }
    const g = new Graphics()
    const health = tile.featureHealth / 100
    if (tile.feature === 'waterfall') {
      g.ellipse(sx - 18, sy - 18, 16, 28)
      g.fill({ color: 0x5d675c, alpha: 0.95 })
      g.ellipse(sx + 20, sy - 16, 15, 26)
      g.fill({ color: 0x6d7568, alpha: 0.95 })
      g.moveTo(sx - 28, sy + 2)
      g.quadraticCurveTo(sx - 22, sy - 46, sx - 8, sy - 62)
      g.lineTo(sx + 10, sy - 60)
      g.quadraticCurveTo(sx + 26, sy - 40, sx + 30, sy + 4)
      g.closePath()
      g.fill({ color: 0x4e5a50, alpha: 0.9 })
      g.moveTo(sx - 10, sy - 58)
      g.quadraticCurveTo(sx - 14, sy - 20, sx - 8, sy + 8)
      g.lineTo(sx + 12, sy + 8)
      g.quadraticCurveTo(sx + 16, sy - 22, sx + 12, sy - 56)
      g.closePath()
      g.fill({ color: 0xb9ecf7, alpha: 0.92 })
      g.moveTo(sx - 3, sy - 54)
      g.quadraticCurveTo(sx - 1, sy - 16, sx + 1, sy + 6)
      g.lineTo(sx + 6, sy + 6)
      g.quadraticCurveTo(sx + 5, sy - 18, sx + 4, sy - 54)
      g.closePath()
      g.fill({ color: 0xffffff, alpha: 0.86 })
      for (let i = 0; i < 7; i++) {
        g.ellipse(sx - 12 + i * 4.2, sy - 28 - (i % 3) * 9, 2.2, 7)
        g.fill({ color: 0xf7ffff, alpha: 0.55 })
      }
      g.ellipse(sx, sy + 12, 28, 11)
      g.fill({ color: 0xd7f6ff, alpha: 0.55 })
      g.ellipse(sx - 16, sy - 8, 10, 5)
      g.fill({ color: 0x3f6a3c, alpha: 0.7 })
      g.ellipse(sx + 18, sy - 4, 9, 4)
      g.fill({ color: 0x4d7a44, alpha: 0.65 })
      for (let i = 0; i < 6; i++) {
        g.circle(sx - 16 + i * 6, sy + 8 - (i % 2) * 4, 5 + (i % 3))
        g.fill({ color: 0xf4fdff, alpha: 0.28 })
      }
    } else if (tile.feature === 'bat_cave') {
      g.ellipse(sx, sy + 6, 36, 14)
      g.fill({ color: 0x2c3328, alpha: 0.5 })
      g.moveTo(sx - 32, sy + 4)
      g.quadraticCurveTo(sx - 28, sy - 28, sx - 8, sy - 36)
      g.quadraticCurveTo(sx + 18, sy - 40, sx + 32, sy - 8)
      g.quadraticCurveTo(sx + 20, sy + 10, sx - 32, sy + 4)
      g.fill({ color: 0x6a6254, alpha: 0.95 })
      g.moveTo(sx - 16, sy + 2)
      g.quadraticCurveTo(sx - 14, sy - 22, sx, sy - 26)
      g.quadraticCurveTo(sx + 16, sy - 22, sx + 18, sy + 2)
      g.closePath()
      g.fill({ color: 0x1a1612, alpha: 0.96 })
      g.ellipse(sx - 18, sy - 18, 12, 6)
      g.fill({ color: 0x3f6b38, alpha: 0.85 })
      g.ellipse(sx + 14, sy - 20, 13, 6)
      g.fill({ color: 0x4d7c42, alpha: 0.8 })
      g.ellipse(sx + 2, sy - 30, 16, 7)
      g.fill({ color: 0x355832, alpha: 0.78 })
      for (let i = 0; i < 5; i++) {
        const bx = sx - 10 + i * 7
        const by = sy - 34 - (i % 2) * 6
        g.moveTo(bx, by)
        g.quadraticCurveTo(bx + 4, by - 5, bx + 8, by)
        g.quadraticCurveTo(bx + 4, by + 2, bx, by)
        g.fill({ color: 0x241c16, alpha: 0.9 })
      }
    } else if (tile.feature === 'coral_reef') {
      g.ellipse(sx, sy + 6, 28, 12)
      g.fill({ color: 0x2aa8b0, alpha: 0.28 })
      const fans = [0xff7a6a, 0xf0c35a, 0x6ad0c4, 0xe08ad0, 0xff9a4a, 0x7ddea0]
      for (let i = 0; i < 6; i++) {
        const fx = sx - 18 + i * 7
        const fy = sy + (i % 2) * 4
        g.moveTo(fx, fy + 8)
        g.quadraticCurveTo(fx - 6, fy - 4, fx, fy - 12)
        g.quadraticCurveTo(fx + 6, fy - 4, fx, fy + 8)
        g.fill({ color: fans[i], alpha: 0.7 + health * 0.22 })
      }
      g.ellipse(sx + 4, sy + 8, 10, 4)
      g.fill({ color: 0xf4efe0, alpha: 0.35 })
    } else if (tile.feature === 'turtle_beach') {
      g.ellipse(sx, sy + 8, 30, 10)
      g.fill({ color: 0xe6d3a4, alpha: 0.45 })
      for (let i = 0; i < 5; i++) {
        g.ellipse(sx - 16 + i * 7, sy + 6 + (i % 2) * 3, 3.2, 1.6)
        g.fill({ color: 0xc8b48a, alpha: 0.8 })
      }
      g.ellipse(sx + 10, sy + 10, 11, 5)
      g.fill({ color: 0x3f7a52, alpha: 0.9 })
      g.circle(sx + 20, sy + 9, 2.6)
      g.fill({ color: 0x2f5a3c, alpha: 0.9 })
      g.ellipse(sx - 8, sy + 12, 6, 2.4)
      g.fill({ color: 0xd8c49a, alpha: 0.7 })
    } else if (tile.feature === 'fishing_bank') {
      g.ellipse(sx - 4, sy + 6, 22, 8)
      g.fill({ color: 0x3aa0b0, alpha: 0.28 })
      g.ellipse(sx + 8, sy + 4, 8, 3)
      g.fill({ color: 0xd8fff4, alpha: 0.35 })
      g.moveTo(sx - 16, sy + 10)
      g.quadraticCurveTo(sx - 2, sy + 16, sx + 14, sy + 9)
      g.lineTo(sx + 10, sy + 4)
      g.quadraticCurveTo(sx - 2, sy + 8, sx - 16, sy + 10)
      g.fill({ color: 0x8a5a32, alpha: 0.95 })
      g.moveTo(sx - 2, sy + 6)
      g.lineTo(sx - 2, sy - 12)
      g.stroke({ width: 1.4, color: 0x5a3a22, alpha: 0.9 })
      g.moveTo(sx - 2, sy - 12)
      g.lineTo(sx + 10, sy - 4)
      g.lineTo(sx - 2, sy - 2)
      g.fill({ color: 0xf4efe0, alpha: 0.85 })
    } else if (tile.feature === 'bauxite_pit') {
      g.ellipse(sx, sy + 4, 30, 13)
      g.fill({ color: 0x8a4030, alpha: 0.55 })
      g.ellipse(sx, sy + 2, 22, 9)
      g.fill({ color: 0xb55238, alpha: 0.9 })
      g.ellipse(sx - 2, sy + 3, 12, 5)
      g.fill({ color: 0x6e2e22, alpha: 0.85 })
      g.moveTo(sx + 14, sy - 2)
      g.lineTo(sx + 26, sy - 16)
      g.lineTo(sx + 30, sy - 12)
      g.lineTo(sx + 18, sy + 2)
      g.fill({ color: 0x6a5344, alpha: 0.9 })
      g.ellipse(sx - 16, sy - 6, 8, 4)
      g.fill({ color: 0xc46a48, alpha: 0.7 })
    } else if (tile.feature === 'botanical_outpost') {
      g.ellipse(sx, sy + 8, 26, 9)
      g.fill({ color: 0x3d5a34, alpha: 0.4 })
      g.rect(sx - 16, sy - 10, 32, 16)
      g.fill({ color: 0xc8d8c0, alpha: 0.55 })
      g.moveTo(sx - 18, sy - 10)
      g.lineTo(sx, sy - 26)
      g.lineTo(sx + 18, sy - 10)
      g.closePath()
      g.fill({ color: 0x8fb8a4, alpha: 0.7 })
      g.rect(sx - 4, sy - 4, 8, 10)
      g.fill({ color: 0x5a4634, alpha: 0.85 })
      g.ellipse(sx - 20, sy + 2, 7, 10)
      g.fill({ color: 0x2f6a38, alpha: 0.8 })
      g.ellipse(sx + 20, sy + 1, 6, 9)
      g.fill({ color: 0x3d7a42, alpha: 0.78 })
    } else if (tile.feature === 'terrace_shrine') {
      g.ellipse(sx, sy + 16, 40, 14)
      g.fill({ color: 0x243022, alpha: 0.42 })
      const terraces = [
        { w: 38, y: 12, top: 0xcbbfa4, side: 0x7a7262 },
        { w: 31, y: 3, top: 0x93a276, side: 0x5e6a50 },
        { w: 24, y: -6, top: 0xd2c6aa, side: 0x7c7464 },
        { w: 18, y: -15, top: 0x84946c, side: 0x566248 },
      ]
      for (const terrace of terraces) {
        g.moveTo(sx - terrace.w, sy + terrace.y)
        g.lineTo(sx + terrace.w, sy + terrace.y)
        g.lineTo(sx + terrace.w - 7, sy + terrace.y - 8)
        g.lineTo(sx - terrace.w + 7, sy + terrace.y - 8)
        g.closePath()
        g.fill({ color: terrace.top, alpha: 0.97 })
        g.moveTo(sx - terrace.w, sy + terrace.y)
        g.lineTo(sx + terrace.w, sy + terrace.y)
        g.lineTo(sx + terrace.w, sy + terrace.y + 6)
        g.lineTo(sx - terrace.w, sy + terrace.y + 6)
        g.closePath()
        g.fill({ color: terrace.side, alpha: 0.94 })
      }
      g.moveTo(sx - 5, sy + 14)
      g.lineTo(sx + 5, sy + 14)
      g.lineTo(sx + 3.5, sy - 18)
      g.lineTo(sx - 3.5, sy - 18)
      g.closePath()
      g.fill({ color: 0xefe6d2, alpha: 0.94 })
      g.rect(sx - 13, sy - 40, 26, 20)
      g.fill({ color: 0xe0d4ba, alpha: 0.97 })
      g.rect(sx - 10, sy - 36, 5, 14)
      g.fill({ color: 0x8d8372, alpha: 0.85 })
      g.rect(sx + 5, sy - 36, 5, 14)
      g.fill({ color: 0x8d8372, alpha: 0.85 })
      g.rect(sx - 3, sy - 32, 6, 12)
      g.fill({ color: 0x5a4634, alpha: 0.9 })
      g.moveTo(sx - 18, sy - 40)
      g.lineTo(sx, sy - 60)
      g.lineTo(sx + 18, sy - 40)
      g.closePath()
      g.fill({ color: 0x4f6a40, alpha: 0.96 })
      g.moveTo(sx - 13, sy - 40)
      g.lineTo(sx, sy - 54)
      g.lineTo(sx + 13, sy - 40)
      g.closePath()
      g.fill({ color: 0x7ea066, alpha: 0.78 })
      g.ellipse(sx - 24, sy - 4, 8, 13)
      g.fill({ color: 0x2f6a38, alpha: 0.86 })
      g.ellipse(sx + 25, sy, 7, 12)
      g.fill({ color: 0x3d7a42, alpha: 0.84 })
      g.ellipse(sx - 16, sy + 10, 9, 4)
      g.fill({ color: 0x4d7a3c, alpha: 0.74 })
      g.ellipse(sx + 14, sy + 8, 7, 3.2)
      g.fill({ color: 0x5b8a46, alpha: 0.7 })
    } else if (tile.feature === 'hot_springs') {
      g.ellipse(sx, sy + 6, 26, 11)
      g.fill({ color: 0x6d6758, alpha: 0.7 })
      g.ellipse(sx - 6, sy + 4, 14, 7)
      g.fill({ color: 0x3ec6c0, alpha: 0.85 })
      g.ellipse(sx + 10, sy + 6, 10, 5)
      g.fill({ color: 0xd6d06a, alpha: 0.8 })
      g.ellipse(sx - 4, sy + 3, 6, 3)
      g.fill({ color: 0xe8fff8, alpha: 0.45 })
      for (let i = 0; i < 4; i++) {
        g.ellipse(sx - 8 + i * 6, sy - 10 - (i % 2) * 6, 5, 8)
        g.fill({ color: 0xf4f7f2, alpha: 0.28 })
      }
    }
    const aboveCanopy = tile.feature === 'waterfall' || tile.feature === 'bat_cave' || tile.feature === 'terrace_shrine' || tile.feature === 'botanical_outpost' || tile.feature === 'hot_springs' || tile.feature === 'bauxite_pit'
    g.zIndex = aboveCanopy ? 41500 + sy : sy + 2
    this.objects.addChild(g)
    this.decorSprites.push({ sprite: g, x: tile.x, y: tile.y, pin: aboveCanopy })
    this.landmarkAnims.push({ gfx: g, x: tile.x, y: tile.y, kind: tile.feature ?? '' })
  }

  private placePoiSprite(tile: Tile, sx: number, sy: number, texture: Texture): void {
    const sprite = new Sprite(texture)
    sprite.anchor.set(0.5, 0.86)
    sprite.position.set(sx, sy + 6)
    const width = tile.feature === 'waterfall' || tile.feature === 'terrace_shrine' ? 92 : 78
    sprite.scale.set(width / Math.max(1, texture.width))
    const aboveCanopy = tile.feature === 'waterfall' || tile.feature === 'bat_cave' || tile.feature === 'terrace_shrine' || tile.feature === 'botanical_outpost' || tile.feature === 'hot_springs' || tile.feature === 'bauxite_pit'
    sprite.zIndex = aboveCanopy ? 41500 + sy : sy + 2
    this.objects.addChild(sprite)
    this.decorSprites.push({ sprite, x: tile.x, y: tile.y, pin: aboveCanopy })
    this.landmarkAnims.push({ gfx: sprite, x: tile.x, y: tile.y, kind: tile.feature ?? '' })
    if (tile.feature === 'waterfall' || tile.feature === 'hot_springs' || tile.feature === 'fishing_bank') {
      const fx = new Graphics()
      if (tile.feature === 'waterfall') {
        for (let i = 0; i < 5; i++) {
          fx.ellipse(sx - 10 + i * 5, sy - 8 - (i % 2) * 5, 4, 7)
          fx.fill({ color: 0xf4fdff, alpha: 0.28 })
        }
      } else if (tile.feature === 'hot_springs') {
        for (let i = 0; i < 4; i++) {
          fx.ellipse(sx - 8 + i * 6, sy - 12 - (i % 2) * 6, 5, 8)
          fx.fill({ color: 0xf4f7f2, alpha: 0.28 })
        }
      } else {
        fx.ellipse(sx + 16, sy + 8, 10, 3)
        fx.fill({ color: 0xc4a46a, alpha: 0.7 })
      }
      fx.zIndex = sprite.zIndex + 1
      this.objects.addChild(fx)
      this.decorSprites.push({ sprite: fx, x: tile.x, y: tile.y, pin: aboveCanopy })
      this.landmarkAnims.push({ gfx: fx, x: tile.x, y: tile.y, kind: tile.feature })
    }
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
