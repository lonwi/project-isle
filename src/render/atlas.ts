import { Texture } from 'pixi.js'
import { TILE_H, TILE_W } from './iso.ts'

export interface Atlas {
  tiles: Record<string, Texture>
  trees: Texture[]
  palms: Texture[]
  buildings: Record<string, Texture>
  agents: Record<string, Texture>
  extras: Record<string, Texture>
}

const canvases: HTMLCanvasElement[] = []

export function bakeAtlas(): Atlas {
  const tiles: Record<string, Texture> = {
    ocean: bakeTile('ocean'),
    sand: bakeTile('sand'),
    grass: bakeTile('grass'),
    forest: bakeTile('forest'),
    jungle: bakeTile('jungle'),
    river: bakeTile('river'),
    rock: bakeTile('rock'),
    clearing: bakeTile('clearing'),
    fog: bakeTile('fog'),
  }
  return {
    tiles,
    trees: [bakeTree(0), bakeTree(1), bakeTree(2), bakeTree(3)],
    palms: [bakePalm(0), bakePalm(1)],
    buildings: {
      hq: bakeBuilding('hq'),
      village: bakeBuilding('village'),
      logging_camp: bakeBuilding('logging_camp'),
      eco_lodge: bakeBuilding('eco_lodge'),
      ranger_station: bakeBuilding('ranger_station'),
      road: bakeRoad(),
    },
    agents: {
      scout: bakeAgent('scout'),
      builder: bakeAgent('builder'),
      envoy: bakeAgent('envoy'),
    },
    extras: {
      logs: bakeLogs(),
      rock: bakeRock(),
      highlight: bakeHighlight(),
    },
  }
}

function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  canvases.push(canvas)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2d context unavailable')
  return { canvas, ctx }
}

function toTexture(canvas: HTMLCanvasElement): Texture {
  return Texture.from(canvas)
}

function diamond(ctx: CanvasRenderingContext2D, w: number, h: number, top = 0): void {
  ctx.beginPath()
  ctx.moveTo(w / 2, top)
  ctx.lineTo(w, top + h / 2)
  ctx.lineTo(w / 2, top + h)
  ctx.lineTo(0, top + h / 2)
  ctx.closePath()
}

function bakeTile(kind: string): Texture {
  const w = TILE_W
  const h = TILE_H + 10
  const { canvas, ctx } = makeCanvas(w, h)
  const palette = tilePalette(kind)
  ctx.save()
  diamond(ctx, w, TILE_H)
  ctx.clip()
  const grd = ctx.createLinearGradient(0, 0, w, TILE_H)
  grd.addColorStop(0, palette.light)
  grd.addColorStop(0.55, palette.mid)
  grd.addColorStop(1, palette.dark)
  ctx.fillStyle = grd
  ctx.fillRect(0, 0, w, TILE_H)
  for (let i = 0; i < 18; i++) {
    ctx.fillStyle = i % 2 === 0 ? palette.speck : palette.dark
    ctx.globalAlpha = 0.18
    ctx.beginPath()
    ctx.ellipse(8 + ((i * 17) % (w - 10)), 6 + ((i * 11) % (TILE_H - 8)), 5 + (i % 3), 2.4, 0.4, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1
  if (kind === 'ocean' || kind === 'river') {
    ctx.strokeStyle = 'rgba(220,255,250,0.28)'
    ctx.lineWidth = 1.2
    for (let i = 0; i < 4; i++) {
      ctx.beginPath()
      ctx.moveTo(10, 10 + i * 7)
      ctx.quadraticCurveTo(w / 2, 6 + i * 7, w - 10, 12 + i * 7)
      ctx.stroke()
    }
  }
  if (kind === 'sand') {
    ctx.fillStyle = 'rgba(255,244,214,0.35)'
    ctx.fillRect(0, TILE_H * 0.45, w, 4)
  }
  ctx.restore()

  ctx.save()
  diamond(ctx, w, TILE_H)
  ctx.strokeStyle = palette.edge
  ctx.globalAlpha = kind === 'ocean' ? 0.18 : 0.55
  ctx.lineWidth = 1
  ctx.stroke()
  ctx.globalAlpha = 1
  ctx.restore()

  ctx.fillStyle = palette.side
  ctx.beginPath()
  ctx.moveTo(0, TILE_H / 2)
  ctx.lineTo(w / 2, TILE_H)
  ctx.lineTo(w / 2, TILE_H + 8)
  ctx.lineTo(0, TILE_H / 2 + 8)
  ctx.closePath()
  ctx.fill()
  ctx.beginPath()
  ctx.moveTo(w, TILE_H / 2)
  ctx.lineTo(w / 2, TILE_H)
  ctx.lineTo(w / 2, TILE_H + 8)
  ctx.lineTo(w, TILE_H / 2 + 8)
  ctx.closePath()
  ctx.fillStyle = palette.sideDark
  ctx.fill()
  return toTexture(canvas)
}

function tilePalette(kind: string): {
  light: string
  mid: string
  dark: string
  speck: string
  edge: string
  side: string
  sideDark: string
} {
  switch (kind) {
    case 'ocean':
      return { light: '#3ec6c0', mid: '#1f9aa8', dark: '#147888', speck: '#9af0e4', edge: '#1b7f86', side: '#126872', sideDark: '#0d4f58' }
    case 'sand':
      return { light: '#f0ddb0', mid: '#e0c48a', dark: '#c9a56a', speck: '#fff3d2', edge: '#c4a36a', side: '#b89058', sideDark: '#9a7544' }
    case 'grass':
      return { light: '#8fbf62', mid: '#6ea34a', dark: '#4f8338', speck: '#c5e08a', edge: '#4d7a34', side: '#3f6c2c', sideDark: '#2f5222' }
    case 'forest':
      return { light: '#4f8f45', mid: '#2f6d38', dark: '#1f522c', speck: '#7fb86a', edge: '#1d4a28', side: '#1a4024', sideDark: '#12301a' }
    case 'jungle':
      return { light: '#2f6a38', mid: '#1d4c2a', dark: '#12361e', speck: '#4f8a52', edge: '#0f2c18', side: '#0e2816', sideDark: '#0a1c10' }
    case 'river':
      return { light: '#4fd0c8', mid: '#2aa8b4', dark: '#1b7f90', speck: '#c8fff6', edge: '#1a7380', side: '#166470', sideDark: '#104850' }
    case 'rock':
      return { light: '#b7b1a4', mid: '#8d877c', dark: '#6b665e', speck: '#d8d2c6', edge: '#5c5850', side: '#5a564e', sideDark: '#403c36' }
    case 'fog':
      return { light: '#1a3328', mid: '#12261d', dark: '#0c1a14', speck: '#2a4a38', edge: '#0a1611', side: '#0a1410', sideDark: '#07100c' }
    default:
      return { light: '#c4a46a', mid: '#a7844e', dark: '#86683a', speck: '#e0c48a', edge: '#7a5c32', side: '#6e522c', sideDark: '#543e22' }
  }
}

function bakeTree(variant: number): Texture {
  const { canvas, ctx } = makeCanvas(64, 84)
  ctx.fillStyle = 'rgba(20,30,16,0.22)'
  ctx.beginPath()
  ctx.ellipse(32, 78, 18, 6, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#6a4528'
  ctx.fillRect(29, 46, 7, 28)
  const greens = ['#2f7a3a', '#3f9448', '#246433', '#4eaa55']
  const blobs = [
    [32, 32, 22],
    [20, 40, 14],
    [44, 39, 15],
    [32, 20, 16],
  ]
  blobs.forEach((b, i) => {
    ctx.fillStyle = greens[(variant + i) % greens.length]
    ctx.beginPath()
    ctx.ellipse(b[0], b[1], b[2], b[2] * 0.78, 0, 0, Math.PI * 2)
    ctx.fill()
  })
  ctx.fillStyle = 'rgba(210,240,160,0.28)'
  ctx.beginPath()
  ctx.ellipse(24, 22, 7, 5, -0.4, 0, Math.PI * 2)
  ctx.fill()
  return toTexture(canvas)
}

function bakePalm(variant: number): Texture {
  const { canvas, ctx } = makeCanvas(52, 70)
  ctx.fillStyle = 'rgba(20,30,16,0.2)'
  ctx.beginPath()
  ctx.ellipse(26, 64, 12, 4, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = '#8a5a32'
  ctx.lineWidth = 4
  ctx.beginPath()
  ctx.moveTo(26, 62)
  ctx.quadraticCurveTo(24 + variant * 3, 40, 28, 24)
  ctx.stroke()
  ctx.strokeStyle = '#3f9a4a'
  ctx.lineWidth = 3
  for (let i = 0; i < 6; i++) {
    const a = -Math.PI / 2 + (i - 2.5) * 0.45
    ctx.beginPath()
    ctx.moveTo(28, 24)
    ctx.quadraticCurveTo(28 + Math.cos(a) * 16, 24 + Math.sin(a) * 10, 28 + Math.cos(a) * 22, 28 + Math.sin(a) * 16)
    ctx.stroke()
  }
  return toTexture(canvas)
}

function bakeBuilding(kind: string): Texture {
  const { canvas, ctx } = makeCanvas(118, 108)
  ctx.fillStyle = 'rgba(16,24,14,0.25)'
  ctx.beginPath()
  ctx.ellipse(59, 98, 36, 8, 0, 0, Math.PI * 2)
  ctx.fill()

  if (kind === 'eco_lodge') {
    drawIsoBox(ctx, 59, 74, 42, 22, '#8a5a34', '#6d4528')
    drawThatch(ctx, 59, 50, 50, '#c4a05a', '#8d6a32')
    ctx.fillStyle = '#d8c08a'
    ctx.fillRect(52, 64, 14, 14)
    ctx.fillStyle = '#3a6a78'
    ctx.fillRect(36, 64, 10, 10)
    ctx.fillRect(72, 64, 10, 10)
  } else if (kind === 'logging_camp') {
    drawIsoBox(ctx, 59, 76, 38, 18, '#7a5a38', '#5c4228')
    ctx.fillStyle = '#5a4030'
    ctx.fillRect(28, 60, 62, 8)
    ctx.fillStyle = '#c4a05a'
    for (let i = 0; i < 5; i++) ctx.fillRect(30 + i * 12, 52, 10, 10)
  } else if (kind === 'ranger_station') {
    drawIsoBox(ctx, 59, 74, 34, 20, '#6d7a48', '#536038')
    drawThatch(ctx, 59, 52, 38, '#7d9a52', '#4f6a34')
    ctx.fillStyle = '#dfe8c8'
    ctx.fillRect(54, 64, 10, 14)
  } else if (kind === 'hq') {
    drawIsoBox(ctx, 59, 74, 40, 20, '#6a5840', '#4e4030')
    drawThatch(ctx, 59, 50, 46, '#b8894a', '#7a5a2c')
    ctx.fillStyle = '#efe2b8'
    ctx.fillRect(53, 64, 12, 16)
  } else {
    drawIsoBox(ctx, 38, 76, 20, 16, '#8a6238', '#6a4a28')
    drawThatch(ctx, 38, 60, 24, '#c9a45c', '#8a6a34')
    drawIsoBox(ctx, 76, 78, 22, 16, '#7d5834', '#5e4024')
    drawThatch(ctx, 76, 60, 26, '#d0ae64', '#8f6c36')
    drawIsoBox(ctx, 58, 88, 18, 14, '#91643a', '#6c4a28')
    drawThatch(ctx, 58, 72, 20, '#c49a52', '#7e5c2e')
  }
  return toTexture(canvas)
}

function drawIsoBox(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  w: number,
  h: number,
  left: string,
  right: string,
): void {
  ctx.fillStyle = left
  ctx.beginPath()
  ctx.moveTo(cx - w, cy)
  ctx.lineTo(cx, cy + h * 0.45)
  ctx.lineTo(cx, cy + h * 0.45 + 14)
  ctx.lineTo(cx - w, cy + 14)
  ctx.closePath()
  ctx.fill()
  ctx.fillStyle = right
  ctx.beginPath()
  ctx.moveTo(cx + w, cy)
  ctx.lineTo(cx, cy + h * 0.45)
  ctx.lineTo(cx, cy + h * 0.45 + 14)
  ctx.lineTo(cx + w, cy + 14)
  ctx.closePath()
  ctx.fill()
}

function drawThatch(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  w: number,
  light: string,
  dark: string,
): void {
  ctx.fillStyle = dark
  ctx.beginPath()
  ctx.moveTo(cx, cy - 16)
  ctx.lineTo(cx + w, cy)
  ctx.lineTo(cx, cy + 10)
  ctx.lineTo(cx - w, cy)
  ctx.closePath()
  ctx.fill()
  ctx.fillStyle = light
  ctx.beginPath()
  ctx.moveTo(cx, cy - 16)
  ctx.lineTo(cx + w, cy)
  ctx.lineTo(cx, cy + 2)
  ctx.closePath()
  ctx.fill()
}

function bakeRoad(): Texture {
  const { canvas, ctx } = makeCanvas(TILE_W, TILE_H)
  diamond(ctx, TILE_W, TILE_H)
  ctx.fillStyle = 'rgba(168,132,78,0.85)'
  ctx.fill()
  ctx.strokeStyle = 'rgba(90,64,32,0.7)'
  ctx.stroke()
  return toTexture(canvas)
}

function bakeAgent(role: string): Texture {
  const { canvas, ctx } = makeCanvas(44, 58)
  const cloth = role === 'scout' ? '#3f7a48' : role === 'builder' ? '#c4783a' : '#3d6f8a'
  ctx.fillStyle = 'rgba(0,0,0,0.22)'
  ctx.beginPath()
  ctx.ellipse(22, 54, 11, 4, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = cloth
  ctx.fillRect(14, 26, 16, 20)
  ctx.fillStyle = '#e2b48a'
  ctx.beginPath()
  ctx.arc(22, 19, 8, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = role === 'envoy' ? '#d8c48a' : '#3a2a1c'
  ctx.beginPath()
  ctx.ellipse(22, 14, 10, 5, 0, Math.PI, Math.PI * 2)
  ctx.fill()
  if (role === 'envoy') {
    ctx.fillStyle = '#c4a05a'
    ctx.fillRect(12, 13, 20, 4)
  }
  ctx.fillStyle = '#2a2118'
  ctx.fillRect(16, 44, 5, 10)
  ctx.fillRect(24, 44, 5, 10)
  return toTexture(canvas)
}

function bakeLogs(): Texture {
  const { canvas, ctx } = makeCanvas(36, 20)
  ctx.fillStyle = '#8a5a32'
  ctx.fillRect(2, 6, 30, 5)
  ctx.fillRect(4, 11, 28, 5)
  ctx.fillStyle = '#c4a06a'
  ctx.beginPath()
  ctx.arc(6, 8.5, 2.4, 0, Math.PI * 2)
  ctx.arc(6, 13.5, 2.4, 0, Math.PI * 2)
  ctx.fill()
  return toTexture(canvas)
}

function bakeRock(): Texture {
  const { canvas, ctx } = makeCanvas(28, 22)
  ctx.fillStyle = '#8d877c'
  ctx.beginPath()
  ctx.moveTo(4, 16)
  ctx.lineTo(10, 6)
  ctx.lineTo(22, 8)
  ctx.lineTo(24, 16)
  ctx.closePath()
  ctx.fill()
  return toTexture(canvas)
}

function bakeHighlight(): Texture {
  const { canvas, ctx } = makeCanvas(TILE_W, TILE_H)
  diamond(ctx, TILE_W, TILE_H)
  ctx.fillStyle = 'rgba(186, 230, 120, 0.16)'
  ctx.fill()
  ctx.strokeStyle = 'rgba(230, 255, 180, 0.55)'
  ctx.lineWidth = 1.5
  ctx.stroke()
  return toTexture(canvas)
}
