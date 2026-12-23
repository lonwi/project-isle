import { Application, Container, Graphics, Sprite } from 'pixi.js'
import { GAME_CONFIG } from '../config.ts'
import { MAP_H, MAP_W, type EligibleTile, type OverlayMode, type SimState, type Tile } from '../sim-core/index.ts'
import { bakeAtlas, type Atlas } from './atlas.ts'
import { isoToScreen, screenToIso, TILE_H, TILE_W } from './iso.ts'

export interface RenderUi {
  selectedAgentId: string | null
  overlay: OverlayMode
  eligible: EligibleTile[]
  hover: { x: number; y: number } | null
}

export class GameRenderer {
  readonly app: Application
  private atlas: Atlas | null = null
  private world = new Container()
  private ground = new Container()
  private objects = new Container()
  private fx = new Container()
  private highlights = new Container()
  private overlayLayer = new Container()
  private tileSprites: Sprite[] = []
  private waterSprites: Sprite[] = []
  private agentSprites = new Map<string, Sprite>()
  private agentRings = new Map<string, Graphics>()
  private lastGroundKey = ''
  private lastHighlightKey = ''
  private lastOverlayKey = ''
  private camera = { x: 0, y: 0, zoom: 1.08, tx: 0, ty: 0, tz: 1.08 }
  private dragging = false
  private dragMoved = false
  private lastPointer = { x: 0, y: 0 }
  private onTile: ((x: number, y: number) => void) | null = null
  private onHover: ((x: number, y: number) => void) | null = null
  private time = 0
  private lastBuildingKey = ''
  private canvas: HTMLCanvasElement
  private ready = false
  private destroyed = false

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.app = new Application()
  }

  async init(): Promise<void> {
    const dpr = Math.min(window.devicePixelRatio || 1, GAME_CONFIG.maxDpr)
    await this.app.init({
      canvas: this.canvas,
      resizeTo: this.canvas.parentElement ?? window,
      background: '#0b2a32',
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
    this.world.addChild(this.ground, this.overlayLayer, this.highlights, this.objects, this.fx)
    this.app.stage.addChild(this.world)
    this.bindInput()
    this.centerCamera()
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
    this.app.resize()
  }

  frame(state: SimState, ui: RenderUi, dt: number): void {
    this.time += dt
    this.camera.x += (this.camera.tx - this.camera.x) * 0.18
    this.camera.y += (this.camera.ty - this.camera.y) * 0.18
    this.camera.zoom += (this.camera.tz - this.camera.zoom) * 0.18
    this.world.scale.set(this.camera.zoom)
    this.world.position.set(this.camera.x, this.camera.y)
    this.syncGround(state)
    this.syncObjects(state)
    this.syncHighlights(ui)
    this.syncOverlay(state, ui.overlay)
    this.animateWater()
  }

  zoomBy(factor: number, cx?: number, cy?: number): void {
    const next = Math.max(0.45, Math.min(2.1, this.camera.tz * factor))
    if (cx !== undefined && cy !== undefined) {
      const wx = (cx - this.camera.tx) / this.camera.tz
      const wy = (cy - this.camera.ty) / this.camera.tz
      this.camera.tz = next
      this.camera.tx = cx - wx * next
      this.camera.ty = cy - wy * next
    } else {
      this.camera.tz = next
    }
  }

  panBy(dx: number, dy: number): void {
    this.camera.tx += dx
    this.camera.ty += dy
  }

  private centerCamera(): void {
    const mid = isoToScreen(MAP_W / 2, MAP_H / 2, 0)
    const viewW = this.app.screen.width
    const viewH = this.app.screen.height
    this.camera.tx = viewW / 2 - mid.sx * this.camera.tz
    this.camera.ty = viewH / 2 - mid.sy * this.camera.tz + 20
    this.camera.x = this.camera.tx
    this.camera.y = this.camera.ty
  }

  private bindInput(): void {
    const canvas = this.canvas
    canvas.addEventListener('pointerdown', (e) => {
      this.dragging = true
      this.dragMoved = false
      this.lastPointer = { x: e.clientX, y: e.clientY }
      canvas.setPointerCapture(e.pointerId)
    })
    canvas.addEventListener('pointermove', (e) => {
      const rect = canvas.getBoundingClientRect()
      const px = e.clientX - rect.left
      const py = e.clientY - rect.top
      const tile = this.pickTile(px, py)
      if (tile) this.onHover?.(tile.x, tile.y)
      if (!this.dragging) return
      const dx = e.clientX - this.lastPointer.x
      const dy = e.clientY - this.lastPointer.y
      if (Math.hypot(dx, dy) > 3) this.dragMoved = true
      this.camera.tx += dx
      this.camera.ty += dy
      this.camera.x = this.camera.tx
      this.camera.y = this.camera.ty
      this.lastPointer = { x: e.clientX, y: e.clientY }
    })
    canvas.addEventListener('pointerup', (e) => {
      this.dragging = false
      if (this.dragMoved) return
      const rect = canvas.getBoundingClientRect()
      const tile = this.pickTile(e.clientX - rect.left, e.clientY - rect.top)
      if (tile) this.onTile?.(tile.x, tile.y)
    })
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
    const iso = screenToIso(wx, wy + TILE_H / 2)
    const x = Math.round(iso.x)
    const y = Math.round(iso.y)
    if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H) return null
    return { x, y }
  }

  private syncGround(state: SimState): void {
    if (!this.atlas) return
    if (this.tileSprites.length === 0) {
      for (const tile of state.tiles) {
        const sprite = new Sprite(this.atlas.tiles[tile.kind] ?? this.atlas.tiles.grass)
        sprite.anchor.set(0.5, 0.35)
        this.ground.addChild(sprite)
        this.tileSprites.push(sprite)
        if (tile.kind === 'ocean' || tile.kind === 'river') this.waterSprites.push(sprite)
      }
      this.ground.sortableChildren = true
    }
    const groundKey = state.tiles.map((t) => `${t.kind}:${t.explored ? 1 : 0}`).join('')
    if (groundKey === this.lastGroundKey) return
    this.lastGroundKey = groundKey
    for (let i = 0; i < state.tiles.length; i++) {
      const tile = state.tiles[i]
      const sprite = this.tileSprites[i]
      const key = !tile.explored && tile.kind === 'jungle' ? 'fog' : tile.kind
      sprite.texture = this.atlas.tiles[key] ?? this.atlas.tiles.grass
      const pos = isoToScreen(tile.x, tile.y, tile.elevation)
      sprite.position.set(pos.sx, pos.sy)
      sprite.zIndex = tile.x + tile.y
    }
  }

  private syncObjects(state: SimState): void {
    if (!this.atlas) return
    const key = `${state.buildings.map((b) => b.id).join(',')}:${state.tiles.map((t) => `${t.kind}${t.explored ? 1 : 0}`).join('')}:${state.discoveries.join(',')}`
    if (key !== this.lastBuildingKey) {
      this.clearLayer(this.objects)
      this.agentSprites.clear()
      this.agentRings.clear()
      this.placeDecor(state)
      for (const building of state.buildings) {
        const tile = state.tiles[building.y * MAP_W + building.x]
        const tex = this.atlas.buildings[building.kind]
        if (!tex) continue
        const sprite = new Sprite(tex)
        sprite.anchor.set(0.5, 0.82)
        const pos = isoToScreen(building.x, building.y, tile?.elevation ?? 0)
        sprite.position.set(pos.sx, pos.sy + 6)
        sprite.zIndex = building.x + building.y + 0.4
        this.objects.addChild(sprite)
      }
      for (const agent of state.agents) {
        const sprite = new Sprite(this.atlas.agents[agent.role])
        sprite.anchor.set(0.5, 0.9)
        this.objects.addChild(sprite)
        this.agentSprites.set(agent.id, sprite)
        const ring = new Graphics()
        this.objects.addChild(ring)
        this.agentRings.set(agent.id, ring)
      }
      this.objects.sortableChildren = true
      this.lastBuildingKey = key
    }

    for (const agent of state.agents) {
      const tile = state.tiles[agent.y * MAP_W + agent.x]
      const sprite = this.agentSprites.get(agent.id)
      const ring = this.agentRings.get(agent.id)
      if (!sprite || !ring) continue
      const pos = isoToScreen(agent.x, agent.y, tile?.elevation ?? 0)
      const bob = agent.tasks.length > 0 ? Math.sin(this.time * 8 + agent.x) * 1.4 : 0
      sprite.position.set(pos.sx, pos.sy + bob)
      sprite.zIndex = agent.x + agent.y + 0.7
      ring.clear()
      if (agent.progressMax > 0) {
        const pct = agent.moving ? 0.35 : agent.progress / Math.max(1, agent.progressMax)
        ring.arc(pos.sx, pos.sy - 28, 9, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pct)
        ring.stroke({ width: 2.4, color: 0xe8d48a })
      }
      ring.zIndex = agent.x + agent.y + 0.8
    }
    this.objects.sortChildren()
  }

  private placeDecor(state: SimState): void {
    if (!this.atlas) return
    const occupied = new Set(state.buildings.filter((b) => b.kind !== 'road').map((b) => `${b.x},${b.y}`))
    for (const tile of state.tiles) {
      if (!tile.explored && tile.kind === 'jungle') continue
      if (occupied.has(`${tile.x},${tile.y}`)) continue
      const pos = isoToScreen(tile.x, tile.y, tile.elevation)
      if (tile.kind === 'forest' || tile.kind === 'jungle') {
        const tree = new Sprite(this.atlas.trees[tile.variant % this.atlas.trees.length])
        tree.anchor.set(0.5, 0.92)
        tree.position.set(pos.sx, pos.sy + 4)
        tree.zIndex = tile.x + tile.y + 0.2
        this.objects.addChild(tree)
      } else if (tile.kind === 'sand' && tile.variant === 0) {
        const palm = new Sprite(this.atlas.palms[tile.variant % this.atlas.palms.length])
        palm.anchor.set(0.5, 0.92)
        palm.position.set(pos.sx + 6, pos.sy + 2)
        palm.zIndex = tile.x + tile.y + 0.2
        this.objects.addChild(palm)
      } else if (tile.kind === 'rock') {
        const rock = new Sprite(this.atlas.extras.rock)
        rock.anchor.set(0.5, 0.8)
        rock.position.set(pos.sx, pos.sy)
        rock.zIndex = tile.x + tile.y + 0.15
        this.objects.addChild(rock)
      } else if (tile.kind === 'clearing' && tile.timberMax > 0) {
        const logs = new Sprite(this.atlas.extras.logs)
        logs.anchor.set(0.5, 0.7)
        logs.position.set(pos.sx, pos.sy + 4)
        logs.zIndex = tile.x + tile.y + 0.15
        this.objects.addChild(logs)
      }
      if (tile.discovered && tile.hiddenSite) {
        const mark = new Graphics()
        mark.circle(pos.sx, pos.sy - 18, 5)
        mark.fill({ color: tile.hiddenSite === 'sanctuary' ? 0xf0d27a : 0xd48ad8 })
        mark.zIndex = tile.x + tile.y + 0.5
        this.objects.addChild(mark)
      }
    }
  }

  private syncHighlights(ui: RenderUi): void {
    if (!this.atlas) return
    const highlightKey = `${ui.hover?.x ?? ''},${ui.hover?.y ?? ''}:${ui.eligible.filter((t) => t.reachable).map((t) => `${t.x},${t.y}`).join(';')}`
    if (highlightKey === this.lastHighlightKey) return
    this.lastHighlightKey = highlightKey
    this.clearLayer(this.highlights)
    for (const tile of ui.eligible) {
      if (!tile.reachable) continue
      const sprite = new Sprite(this.atlas.extras.highlight)
      sprite.anchor.set(0.5, 0.35)
      const pos = isoToScreen(tile.x, tile.y, 0)
      sprite.position.set(pos.sx, pos.sy)
      sprite.alpha = 0.9
      this.highlights.addChild(sprite)
    }
    if (ui.hover) {
      const g = new Graphics()
      const pos = isoToScreen(ui.hover.x, ui.hover.y, 0)
      g.moveTo(pos.sx, pos.sy - TILE_H / 2)
      g.lineTo(pos.sx + TILE_W / 2, pos.sy)
      g.lineTo(pos.sx, pos.sy + TILE_H / 2)
      g.lineTo(pos.sx - TILE_W / 2, pos.sy)
      g.closePath()
      g.stroke({ width: 2, color: 0xfff4c8, alpha: 0.9 })
      this.highlights.addChild(g)
    }
  }

  private syncOverlay(state: SimState, overlay: OverlayMode): void {
    const overlayKey = `${overlay}:${state.tick}:${state.buildings.map((b) => `${b.id}${b.priority}${b.stalled}`).join(',')}`
    if (overlayKey === this.lastOverlayKey) return
    this.lastOverlayKey = overlayKey
    this.clearLayer(this.overlayLayer)
    if (overlay === 'default') return
    for (const tile of state.tiles) {
      if (tile.kind === 'ocean') continue
      const pos = isoToScreen(tile.x, tile.y, tile.elevation)
      const g = new Graphics()
      const color = overlay === 'ecology' ? ecologyColor(tile) : resourceColor(tile)
      g.moveTo(pos.sx, pos.sy - TILE_H / 2)
      g.lineTo(pos.sx + TILE_W / 2, pos.sy)
      g.lineTo(pos.sx, pos.sy + TILE_H / 2)
      g.lineTo(pos.sx - TILE_W / 2, pos.sy)
      g.closePath()
      g.fill({ color, alpha: 0.38 })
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

  private clearLayer(layer: Container): void {
    const children = layer.removeChildren()
    for (const child of children) child.destroy()
  }

  private animateWater(): void {
    const pulse = 0.92 + Math.sin(this.time * 1.6) * 0.06
    for (const sprite of this.waterSprites) {
      sprite.alpha = pulse
      sprite.tint = Math.sin(this.time * 0.8 + sprite.x * 0.01) > 0 ? 0xf2ffff : 0xd8f4f0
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
