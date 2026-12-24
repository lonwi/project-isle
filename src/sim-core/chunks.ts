import { TERRAIN_CHUNK } from './constants.ts'

export interface ChunkGrid {
  chunk: number
  cols: number
  rows: number
  width: number
  height: number
}

export function terrainChunkGrid(width: number, height: number, chunk = TERRAIN_CHUNK): ChunkGrid {
  return {
    chunk,
    cols: Math.ceil(width / chunk),
    rows: Math.ceil(height / chunk),
    width,
    height,
  }
}

export function chunkIndex(x: number, y: number, chunk = TERRAIN_CHUNK): { cx: number; cy: number } {
  return { cx: Math.floor(x / chunk), cy: Math.floor(y / chunk) }
}
