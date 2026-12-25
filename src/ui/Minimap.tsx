import { useEffect, useRef } from 'react'
import type { SimState } from '../sim-core/index.ts'
import type { CameraView } from '../render/GameRenderer.ts'
import { isoToScreen, TILE_H, TILE_W } from '../render/iso.ts'

interface MinimapProps {
  state: SimState
  view: CameraView | null
  label: string
  collapsed: boolean
  onToggle: () => void
  onJump: (x: number, y: number) => void
}

export function Minimap({ state, view, label, collapsed, onToggle, onJump }: MinimapProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const drag = useRef(false)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || collapsed) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const size = canvas.width
    ctx.clearRect(0, 0, size, size)
    ctx.fillStyle = 'rgba(8, 28, 32, 0.92)'
    ctx.fillRect(0, 0, size, size)

    const corners = [
      isoToScreen(0, 0),
      isoToScreen(state.width - 1, 0),
      isoToScreen(0, state.height - 1),
      isoToScreen(state.width - 1, state.height - 1),
    ]
    const minX = Math.min(...corners.map((c) => c.sx)) - TILE_W
    const maxX = Math.max(...corners.map((c) => c.sx)) + TILE_W
    const minY = Math.min(...corners.map((c) => c.sy)) - TILE_H
    const maxY = Math.max(...corners.map((c) => c.sy)) + TILE_H
    const scale = Math.min(size / (maxX - minX), size / (maxY - minY))
    const ox = (size - (maxX - minX) * scale) / 2
    const oy = (size - (maxY - minY) * scale) / 2

    const project = (x: number, y: number) => {
      const p = isoToScreen(x, y)
      return { x: ox + (p.sx - minX) * scale, y: oy + (p.sy - minY) * scale }
    }

    for (const tile of state.tiles) {
      const p = project(tile.x, tile.y)
      ctx.fillStyle = tile.explored ? minimapColor(tile.kind) : '#243832'
      ctx.fillRect(p.x - 1.6, p.y - 1.1, 3.4, 2.3)
    }
    for (const building of state.buildings) {
      if (building.kind === 'road') continue
      const p = project(building.x, building.y)
      ctx.fillStyle = building.kind === 'village' ? '#e0b15a' : building.kind === 'hq' ? '#f3efe2' : '#8fd0c8'
      ctx.fillRect(p.x - 2, p.y - 2, 4, 4)
    }

    if (view) {
      const left = (-view.x) / view.zoom
      const top = (-view.y) / view.zoom
      const right = (view.screenW - view.x) / view.zoom
      const bottom = (view.screenH - view.y) / view.zoom
      const a = { x: ox + (left - minX) * scale, y: oy + (top - minY) * scale }
      const b = { x: ox + (right - minX) * scale, y: oy + (bottom - minY) * scale }
      ctx.strokeStyle = 'rgba(243, 239, 226, 0.9)'
      ctx.lineWidth = 1.2
      ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y)
    }

    canvas.dataset.minX = String(minX)
    canvas.dataset.minY = String(minY)
    canvas.dataset.scale = String(scale)
    canvas.dataset.ox = String(ox)
    canvas.dataset.oy = String(oy)
  }, [state, view, collapsed])

  const jumpFromEvent = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const px = ((clientX - rect.left) / rect.width) * canvas.width
    const py = ((clientY - rect.top) / rect.height) * canvas.height
    const minX = Number(canvas.dataset.minX)
    const minY = Number(canvas.dataset.minY)
    const scale = Number(canvas.dataset.scale)
    const ox = Number(canvas.dataset.ox)
    const oy = Number(canvas.dataset.oy)
    const sx = (px - ox) / scale + minX
    const sy = (py - oy) / scale + minY
    const a = sx / (TILE_W / 2)
    const b = sy / (TILE_H / 2)
    const x = Math.round((a + b) / 2)
    const y = Math.round((b - a) / 2)
    if (x < 0 || y < 0 || x >= state.width || y >= state.height) return
    onJump(x, y)
  }

  return (
    <div className={`minimap glass ${collapsed ? 'collapsed' : ''}`}>
      <button className="minimap-toggle" onClick={onToggle} title={label}>
        {collapsed ? '▣' : label}
      </button>
      {!collapsed && (
        <canvas
          ref={canvasRef}
          width={148}
          height={148}
          onPointerDown={(e) => {
            drag.current = true
            jumpFromEvent(e.clientX, e.clientY)
            try {
              e.currentTarget.setPointerCapture(e.pointerId)
            } catch {
              /* Some touch browsers reject capture after the pointer has already ended. */
            }
          }}
          onPointerMove={(e) => {
            if (!drag.current) return
            jumpFromEvent(e.clientX, e.clientY)
          }}
          onPointerUp={() => {
            drag.current = false
          }}
        />
      )}
    </div>
  )
}

function minimapColor(kind: SimState['tiles'][number]['kind']): string {
  if (kind === 'ocean') return '#1f7f8c'
  if (kind === 'river') return '#3ec6c0'
  if (kind === 'sand') return '#e0c48a'
  if (kind === 'jungle') return '#1d4c2a'
  if (kind === 'forest') return '#2f6d38'
  if (kind === 'rock') return '#8d877c'
  if (kind === 'clearing') return '#a7844e'
  return '#6ea34a'
}
