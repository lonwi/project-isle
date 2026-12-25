# Selva Accord

Working-title vertical slice of a modern spiritual successor to *SimIsle: Missions in the Rainforest* (1995).

The island is a real-time, active-pause management game with three pillars: EMU economy, rainforest ecology, and village trust. Three specialists work from Agent HQ: Scout, Builder, and Envoy.

## Run

```bash
npm install
npm run dev
```

```bash
npm test
npm run build
```

## GitHub Pages

The same build can be served from a subpath. GitHub Pages deploys `main` to [https://lonwi.github.io/project-isle/](https://lonwi.github.io/project-isle/).

## Controls

- Drag to pan, wheel to zoom, WASD / arrows to pan
- Space or `0` pauses; `1` / `2` / `3` set speed
- Click an agent portrait, then a highlighted tile; queue up to 3 tasks
- Left rail toggles overlays and tools
- PL / EN switches language instantly (Polish is the default)
- Settings: save, load, JSON export/import, new island, reset

## Architecture

- `src/sim-core` is a headless, deterministic TypeScript simulation with no DOM dependency
- PixiJS renders a procedural isometric atlas baked at startup
- React HUD snapshots are throttled so simulation ticks do not re-render the tree every frame
- Title and locale live in `src/config.ts` and `src/i18n`
