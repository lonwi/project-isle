import { Texture } from 'pixi.js'
import { TILE_H, TILE_W } from './iso.ts'

export interface Atlas {
  trees: Texture[]
  palms: Texture[]
  ferns: Texture[]
  buildings: Record<string, Texture>
  agents: Record<string, Texture>
  extras: Record<string, Texture>
}

const canvases: HTMLCanvasElement[] = []

export function bakeAtlas(): Atlas {
  return {
    trees: [bakeCanopy(0), bakeCanopy(1), bakeCanopy(2), bakeCanopy(3), bakeCanopy(4), bakeCanopy(5)],
    palms: [bakePalm(0), bakePalm(1), bakePalm(2)],
    ferns: [bakeFern(0), bakeFern(1)],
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
      shadow: bakeShadow(),
      flower: bakeFlower(),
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

function bakeCanopy(variant: number): Texture {
  const { canvas, ctx } = makeCanvas(92, 78)
  const palettes = [
    ['#1f5a32', '#2f7a3c', '#4f9a48', '#8fbf62'],
    ['#245832', '#3a8640', '#67a84e', '#c6d878'],
    ['#1c4e30', '#2c6e38', '#458c42', '#6eaa58'],
    ['#2a6230', '#3f8a3a', '#78b050', '#e7d27a'],
    ['#184828', '#2a6840', '#3f8f55', '#9fd07a'],
    ['#214f2c', '#34743a', '#5c9a46', '#8fbf62'],
  ]
  const colors = palettes[variant % palettes.length]
  ctx.fillStyle = 'rgba(18, 28, 14, 0.28)'
  ctx.beginPath()
  ctx.ellipse(50, 68, 28, 8, 0.15, 0, Math.PI * 2)
  ctx.fill()

  for (let i = 0; i < 16; i++) {
    const px = 18 + ((i * 17 + variant * 9) % 58)
    const py = 16 + ((i * 13 + variant * 5) % 36)
    const rx = 8 + ((i + variant) % 5) * 2.2
    const ry = 5 + ((i * 3 + variant) % 4) * 1.6
    ctx.fillStyle = colors[i % colors.length]
    ctx.beginPath()
    ctx.ellipse(px, py, rx, ry, ((i % 5) - 2) * 0.25, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.fillStyle = 'rgba(232, 244, 176, 0.28)'
  ctx.beginPath()
  ctx.ellipse(36, 26, 10, 6, -0.5, 0, Math.PI * 2)
  ctx.fill()
  if (variant === 2 || variant === 5) {
    ctx.fillStyle = variant === 2 ? '#e7a0b8' : '#f0d27a'
    for (let i = 0; i < 5; i++) {
      ctx.beginPath()
      ctx.arc(30 + i * 8, 34 + (i % 2) * 6, 2.1, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  return toTexture(canvas)
}

function bakePalm(variant: number): Texture {
  const { canvas, ctx } = makeCanvas(64, 86)
  ctx.fillStyle = 'rgba(18, 28, 14, 0.24)'
  ctx.beginPath()
  ctx.ellipse(34, 78, 16, 5, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = '#8a5a32'
  ctx.lineWidth = 4.5
  ctx.beginPath()
  ctx.moveTo(30, 76)
  ctx.quadraticCurveTo(26 + variant * 4, 48, 34, 28)
  ctx.stroke()
  const fronds = ['#2f8a42', '#3f9a4c', '#67b45a', '#1f6a34']
  for (let i = 0; i < 7; i++) {
    const a = -Math.PI * 0.95 + i * 0.38
    ctx.strokeStyle = fronds[i % fronds.length]
    ctx.lineWidth = 3.2
    ctx.beginPath()
    ctx.moveTo(34, 28)
    ctx.quadraticCurveTo(34 + Math.cos(a) * 18, 26 + Math.sin(a) * 8, 34 + Math.cos(a) * 26, 34 + Math.sin(a) * 16)
    ctx.stroke()
  }
  return toTexture(canvas)
}

function bakeFern(variant: number): Texture {
  const { canvas, ctx } = makeCanvas(36, 28)
  ctx.strokeStyle = variant === 0 ? '#3f8a46' : '#2f6e3c'
  ctx.lineWidth = 1.6
  for (let i = 0; i < 5; i++) {
    ctx.beginPath()
    ctx.moveTo(18, 24)
    ctx.quadraticCurveTo(18 + (i - 2) * 6, 12, 18 + (i - 2) * 10, 8 + (i % 2) * 3)
    ctx.stroke()
  }
  return toTexture(canvas)
}

function bakeBuilding(kind: string): Texture {
  const { canvas, ctx } = makeCanvas(150, 128)
  ctx.fillStyle = 'rgba(16, 24, 14, 0.28)'
  ctx.beginPath()
  ctx.ellipse(78, 116, 48, 10, 0.1, 0, Math.PI * 2)
  ctx.fill()

  if (kind === 'village') {
    drawHut(ctx, 42, 78, 0.86)
    drawHut(ctx, 78, 70, 1)
    drawHut(ctx, 112, 82, 0.9)
    drawHut(ctx, 64, 96, 0.78)
    drawHut(ctx, 98, 100, 0.72)
    ctx.fillStyle = '#c4b08a'
    for (let i = 0; i < 6; i++) {
      ctx.beginPath()
      ctx.ellipse(58 + i * 8, 108, 3.2, 1.6, 0, 0, Math.PI * 2)
      ctx.fill()
    }
  } else if (kind === 'logging_camp') {
    ctx.fillStyle = 'rgba(122, 86, 48, 0.55)'
    ctx.beginPath()
    ctx.ellipse(76, 100, 52, 16, 0, 0, Math.PI * 2)
    ctx.fill()
    drawShed(ctx, 70, 78)
    drawLogStack(ctx, 108, 92)
    drawLogStack(ctx, 40, 96)
    ctx.strokeStyle = 'rgba(90, 64, 36, 0.7)'
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.moveTo(28, 108)
    ctx.quadraticCurveTo(70, 100, 124, 110)
    ctx.stroke()
  } else if (kind === 'eco_lodge') {
    drawStilts(ctx, 74, 92)
    drawIsoBox(ctx, 74, 78, 36, 18, '#8a5a34', '#6d4528')
    drawThatch(ctx, 74, 54, 46, '#d2b06a', '#8d6a32')
    ctx.fillStyle = '#efe0b0'
    ctx.fillRect(68, 70, 12, 14)
    ctx.fillStyle = '#3a6a78'
    ctx.fillRect(50, 70, 10, 10)
    ctx.fillRect(90, 70, 10, 10)
    drawPalmMini(ctx, 28, 96)
    drawPalmMini(ctx, 118, 100)
  } else if (kind === 'ranger_station') {
    drawIsoBox(ctx, 74, 80, 30, 18, '#6d7a48', '#536038')
    drawThatch(ctx, 74, 56, 36, '#8aaa58', '#4f6a34')
    ctx.fillStyle = '#e7efd0'
    ctx.fillRect(69, 70, 10, 14)
  } else {
    drawIsoBox(ctx, 74, 80, 38, 18, '#6a5840', '#4e4030')
    drawThatch(ctx, 74, 54, 44, '#c49652', '#7a5a2c')
    ctx.fillStyle = '#efe2b8'
    ctx.fillRect(68, 70, 12, 16)
    ctx.fillStyle = '#3d6f8a'
    ctx.fillRect(52, 72, 9, 9)
  }
  return toTexture(canvas)
}

function drawHut(ctx: CanvasRenderingContext2D, cx: number, cy: number, scale: number): void {
  ctx.save()
  ctx.translate(cx, cy)
  ctx.scale(scale, scale)
  ctx.fillStyle = '#6a4528'
  ctx.fillRect(-10, 2, 3, 12)
  ctx.fillRect(7, 2, 3, 12)
  drawIsoBox(ctx, 0, 0, 16, 12, '#8a5e38', '#6a4528')
  drawThatch(ctx, 0, -14, 20, '#d2b06a', '#8a6834')
  ctx.restore()
}

function drawShed(ctx: CanvasRenderingContext2D, cx: number, cy: number): void {
  drawIsoBox(ctx, cx, cy, 28, 16, '#7a5a38', '#5c4228')
  ctx.fillStyle = '#5a4030'
  ctx.beginPath()
  ctx.moveTo(cx - 32, cy - 8)
  ctx.lineTo(cx, cy - 24)
  ctx.lineTo(cx + 32, cy - 8)
  ctx.lineTo(cx, cy + 2)
  ctx.closePath()
  ctx.fill()
  ctx.fillStyle = '#c4a06a'
  ctx.fillRect(cx - 6, cy - 2, 12, 14)
}

function drawLogStack(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  for (let row = 0; row < 3; row++) {
    for (let i = 0; i < 3 - row; i++) {
      ctx.fillStyle = row % 2 === 0 ? '#8a5a32' : '#a06a3c'
      ctx.fillRect(x + i * 12, y - row * 6, 22, 5)
      ctx.fillStyle = '#d2b07a'
      ctx.beginPath()
      ctx.arc(x + i * 12 + 2, y - row * 6 + 2.5, 2.2, 0, Math.PI * 2)
      ctx.fill()
    }
  }
}

function drawStilts(ctx: CanvasRenderingContext2D, cx: number, cy: number): void {
  ctx.fillStyle = '#6a4528'
  ctx.fillRect(cx - 22, cy - 8, 4, 18)
  ctx.fillRect(cx + 16, cy - 8, 4, 18)
  ctx.fillRect(cx - 4, cy - 4, 4, 16)
}

function drawPalmMini(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  ctx.strokeStyle = '#8a5a32'
  ctx.lineWidth = 3
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.quadraticCurveTo(x - 2, y - 16, x + 2, y - 28)
  ctx.stroke()
  ctx.strokeStyle = '#3f9a4a'
  ctx.lineWidth = 2
  for (let i = 0; i < 5; i++) {
    const a = -2.4 + i * 0.45
    ctx.beginPath()
    ctx.moveTo(x + 2, y - 28)
    ctx.lineTo(x + 2 + Math.cos(a) * 14, y - 24 + Math.sin(a) * 8)
    ctx.stroke()
  }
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
  const grd = ctx.createRadialGradient(TILE_W / 2, TILE_H / 2, 2, TILE_W / 2, TILE_H / 2, 28)
  grd.addColorStop(0, 'rgba(168, 132, 78, 0.8)')
  grd.addColorStop(1, 'rgba(168, 132, 78, 0)')
  ctx.fillStyle = grd
  ctx.beginPath()
  ctx.ellipse(TILE_W / 2, TILE_H / 2, 30, 12, 0, 0, Math.PI * 2)
  ctx.fill()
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
  if (role === 'scout') {
    ctx.fillStyle = '#2f5a34'
    ctx.beginPath()
    ctx.ellipse(22, 13, 11, 4, 0, Math.PI, Math.PI * 2)
    ctx.fill()
  } else if (role === 'builder') {
    ctx.fillStyle = '#e0b15a'
    ctx.fillRect(12, 12, 20, 5)
    ctx.fillStyle = '#c4783a'
    ctx.fillRect(16, 8, 12, 5)
  } else {
    ctx.fillStyle = '#d8c48a'
    ctx.beginPath()
    ctx.ellipse(22, 14, 12, 4, 0, 0, Math.PI * 2)
    ctx.fill()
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
  const { canvas, ctx } = makeCanvas(34, 26)
  ctx.fillStyle = 'rgba(20, 24, 16, 0.22)'
  ctx.beginPath()
  ctx.ellipse(18, 22, 12, 3.5, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#8d877c'
  ctx.beginPath()
  ctx.moveTo(4, 18)
  ctx.lineTo(12, 6)
  ctx.lineTo(26, 8)
  ctx.lineTo(30, 18)
  ctx.closePath()
  ctx.fill()
  ctx.fillStyle = 'rgba(230, 226, 214, 0.35)'
  ctx.beginPath()
  ctx.moveTo(12, 6)
  ctx.lineTo(18, 12)
  ctx.lineTo(10, 14)
  ctx.closePath()
  ctx.fill()
  return toTexture(canvas)
}

function bakeHighlight(): Texture {
  const { canvas, ctx } = makeCanvas(TILE_W, TILE_H)
  const grd = ctx.createRadialGradient(TILE_W / 2, TILE_H / 2, 2, TILE_W / 2, TILE_H / 2, 28)
  grd.addColorStop(0, 'rgba(214, 240, 150, 0.34)')
  grd.addColorStop(1, 'rgba(214, 240, 150, 0)')
  ctx.fillStyle = grd
  ctx.beginPath()
  ctx.ellipse(TILE_W / 2, TILE_H / 2, 28, 13, 0, 0, Math.PI * 2)
  ctx.fill()
  return toTexture(canvas)
}

function bakeShadow(): Texture {
  const { canvas, ctx } = makeCanvas(48, 20)
  const grd = ctx.createRadialGradient(24, 10, 2, 24, 10, 22)
  grd.addColorStop(0, 'rgba(16, 24, 12, 0.32)')
  grd.addColorStop(1, 'rgba(16, 24, 12, 0)')
  ctx.fillStyle = grd
  ctx.fillRect(0, 0, 48, 20)
  return toTexture(canvas)
}

function bakeFlower(): Texture {
  const { canvas, ctx } = makeCanvas(16, 16)
  ctx.fillStyle = '#e7a0b8'
  ctx.beginPath()
  ctx.arc(8, 8, 3, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#f0d27a'
  ctx.beginPath()
  ctx.arc(8, 8, 1.3, 0, Math.PI * 2)
  ctx.fill()
  return toTexture(canvas)
}
