export const TILE_W = 84
export const TILE_H = 42
export const ELEV_STEP = 9

export function isoToScreen(x: number, y: number, elevation = 0): { sx: number; sy: number } {
  return {
    sx: (x - y) * (TILE_W / 2),
    sy: (x + y) * (TILE_H / 2) - elevation * ELEV_STEP,
  }
}

export function screenToIso(sx: number, sy: number): { x: number; y: number } {
  const a = sx / (TILE_W / 2)
  const b = sy / (TILE_H / 2)
  return {
    x: (a + b) / 2,
    y: (b - a) / 2,
  }
}
