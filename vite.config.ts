import { spawnSync } from 'node:child_process'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const decoded = spawnSync(process.execPath, ['scripts/decode-poi-sprites.mjs'], { stdio: 'inherit' })
if (decoded.status !== 0) {
  throw new Error('Failed to decode v0.9 POI sprites')
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH ?? '/',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
})
