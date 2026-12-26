import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { GAME_CONFIG, type Locale } from '../config.ts'
import { AudioEngine, type AudioSettings } from '../audio/AudioEngine.ts'
import { readStoredLocale, storeLocale, translate, type MessageKey } from '../i18n/index.ts'
import { clearLocal, exportSave, importSave, loadLocal, saveLocal } from '../persist/storage.ts'
import { GameRenderer, type CameraView } from '../render/GameRenderer.ts'
import { agentBioKey, agentMood } from '../render/agentArt.ts'
import { Minimap } from './Minimap.tsx'
import { AgentPortrait } from './AgentPortrait.tsx'
import {
  BUILD_COST,
  START,
  Simulation,
  UPKEEP,
  deserializeState,
  isReforestEligible,
  type BuildingKind,
  type CrisisChoice,
  type OverlayMode,
  type EventResponse,
  type PoiRegime,
  type Priority,
  type SimState,
  type Speed,
  type StatId,
  type TaskKind,
} from '../sim-core/index.ts'
import './game.css'

type ToolMode = 'inspect' | 'build' | 'forest' | 'explore'

interface HudState {
  sim: SimState
  selectedAgentId: string | null
  selectedTile: { x: number; y: number } | null
  overlay: OverlayMode
  tool: ToolMode
  buildKind: BuildingKind
  locale: Locale
  toast: string | null
  showHelp: boolean
  showSettings: boolean
  showAudio: boolean
  pendingAction: { x: number; y: number; actions: TaskKind[] } | null
}

function bootSimulation(): { sim: Simulation; restored: boolean } {
  try {
    const loaded = loadLocal()
    if (loaded) return { sim: Simulation.fromState(loaded), restored: true }
  } catch {
    try {
      clearLocal()
    } catch {
      /* ignore */
    }
  }
  return { sim: new Simulation(GAME_CONFIG.startingSeed, readIslandSize()), restored: false }
}

function formatDelta(value: number): string {
  if (value > 0) return `+${value}`
  if (value < 0) return `${value}`
  return '±0'
}

function recurringEmuDelta(state: SimState): number {
  return state.lastCycle.income + state.lastCycle.grant - state.lastCycle.upkeep
}

function nearestSurveyJungle(state: SimState): { x: number; y: number } | null {
  const hq = state.buildings.find((building) => building.kind === 'hq')
  if (!hq) return null
  let best: { x: number; y: number } | null = null
  let bestD = Infinity
  for (const tile of state.tiles) {
    if (tile.kind !== 'jungle' || tile.surveyed) continue
    const dist = Math.hypot(tile.x - hq.x, tile.y - hq.y)
    if (dist < bestD) {
      bestD = dist
      best = { x: tile.x, y: tile.y }
    }
  }
  return best
}

function surveyToastText(detail: string | undefined, t: (key: MessageKey, vars?: Record<string, string | number>) => string): string {
  if (!detail) return t('alert.survey')
  if (detail.startsWith('empty:')) {
    const [x, y] = detail.slice(6).split(',')
    return t('survey.empty', { x, y, bio: 6 })
  }
  const parts = detail.split('|').map((part) => {
    const [kind, coords] = part.split(':')
    const [x, y] = (coords ?? '').split(',')
    if (kind === 'gold' || kind === 'coal' || kind === 'iron' || kind === 'oil' || kind === 'timber') {
      return t('survey.deposit', { name: t(`deposit.${kind}` as MessageKey), x, y })
    }
    const featureKey = `feature.${kind}` as MessageKey
    const siteKey = `site.${kind}` as MessageKey
    const name = kind === 'sanctuary' || kind === 'orchids' || kind === 'ruins' || kind === 'rich_deposit' ? t(siteKey) : t(featureKey)
    return t('survey.site', { name, x, y })
  })
  return parts.join(' · ')
}

function discoveredSites(state: SimState): { x: number; y: number; labelKey: MessageKey }[] {
  const out: { x: number; y: number; labelKey: MessageKey }[] = []
  for (const tile of state.tiles) {
    if (!tile.explored) continue
    if (tile.discovered && tile.hiddenSite) out.push({ x: tile.x, y: tile.y, labelKey: `site.${tile.hiddenSite}` as MessageKey })
    else if (tile.discovered && tile.feature) out.push({ x: tile.x, y: tile.y, labelKey: `feature.${tile.feature}` as MessageKey })
    else if (tile.surveyed && tile.deposit && tile.deposit !== 'timber' && tile.depositAmount > 0) {
      out.push({ x: tile.x, y: tile.y, labelKey: `deposit.${tile.deposit}` as MessageKey })
    }
  }
  return out
}

function constructionOnTile(state: SimState, x: number, y: number) {
  for (const agent of state.agents) {
    const task = agent.tasks[0]
    if (task?.kind === 'build' && task.x === x && task.y === y) {
      const working = !agent.moving && agent.x === x && agent.y === y
      const pct = working ? Math.round((agent.progress / Math.max(1, agent.progressMax)) * 100) : 0
      return { agent, task, pct, eta: Math.max(0, agent.progressMax - agent.progress) }
    }
  }
  return null
}

function surveyedPercent(state: SimState): number {
  const land = state.tiles.filter((tile) => tile.kind !== 'ocean')
  if (land.length === 0) return 0
  const surveyed = land.filter((tile) => tile.surveyed).length
  if (surveyed === 0) return 0
  const raw = (surveyed / land.length) * 100
  if (raw < 10) return Math.max(0.1, Math.round(raw * 10) / 10)
  return Math.round(raw)
}

function locationForTile(state: SimState, x: number, y: number): 'ocean' | 'jungle' | 'logging' | 'village' | 'river' | 'lodge' | 'hq' {
  const building = state.buildings.find((item) => item.x === x && item.y === y)
  if (building?.kind === 'village') return 'village'
  if (building?.kind === 'logging_camp' || building?.kind === 'sawmill') return 'logging'
  if (building?.kind === 'eco_lodge') return 'lodge'
  if (building?.kind === 'hq') return 'hq'
  const tile = state.tiles.find((item) => item.x === x && item.y === y)
  if (!tile) return 'hq'
  if (tile.kind === 'ocean') return 'ocean'
  if (tile.kind === 'river') return 'river'
  if (tile.kind === 'jungle' || tile.kind === 'forest') return 'jungle'
  if (tile.kind === 'clearing') return 'logging'
  return 'hq'
}

function MissionBar({ label, now, goal, text }: { label: string; now: number; goal: number; text: string }) {
  const pct = Math.max(0, Math.min(100, Math.round((now / goal) * 100)))
  return (
    <div className={`mission-bar ${now >= goal ? 'done' : ''}`}>
      <div className="mission-bar-label">
        <span>{label}</span>
        <b>{text}</b>
      </div>
      <div className="bar"><span style={{ width: `${pct}%` }} /></div>
    </div>
  )
}

function readIslandSize(): number {
  try {
    const raw = Number(localStorage.getItem('selva-accord-island-size'))
    if (raw === 48 || raw === 96 || raw === 128) return raw
    if (raw === 32) return 48
    if (raw === 64) return 96
  } catch {
    /* ignore */
  }
  return GAME_CONFIG.mapWidth
}

function storeIslandSize(size: number): void {
  try {
    localStorage.setItem('selva-accord-island-size', String(size))
  } catch {
    /* ignore */
  }
}

const DEFAULT_AUDIO: AudioSettings = {
  ambient: 0.28,
  sfx: 0.55,
  alerts: 0.6,
  muteAmbient: false,
  muteSfx: false,
  muteAlerts: false,
}

export function GameApp() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [boot] = useState(() => bootSimulation())
  const simRef = useRef(boot.sim)
  const rendererRef = useRef<GameRenderer | null>(null)
  const audioRef = useRef(new AudioEngine())
  const fileRef = useRef<HTMLInputElement>(null)
  const hudClock = useRef(0)
  const localeRef = useRef<Locale>(readStoredLocale())
  const eligibleCache = useRef<{ key: string; tiles: ReturnType<Simulation['getEligibleTiles']> }>({ key: '', tiles: [] })
  const uiRef = useRef({
    selectedAgentId: 'scout-1' as string | null,
    overlay: 'default' as OverlayMode,
    hover: null as { x: number; y: number } | null,
    tool: 'inspect' as ToolMode,
    buildKind: 'logging_camp' as BuildingKind,
    selectedTile: null as { x: number; y: number } | null,
  })

  const [locale, setLocale] = useState<Locale>(() => readStoredLocale())
  const [hud, setHud] = useState<HudState>(() => ({
    sim: simRef.current.snapshot(),
    selectedAgentId: 'scout-1',
    selectedTile: null,
    overlay: 'default',
    tool: 'inspect',
    buildKind: 'logging_camp',
    locale: readStoredLocale(),
    toast: null,
    showHelp: false,
    showSettings: false,
    showAudio: false,
    pendingAction: null,
  }))
  const [audio, setAudio] = useState<AudioSettings>(DEFAULT_AUDIO)
  const [ready, setReady] = useState(false)
  const [webglError, setWebglError] = useState(false)
  const [islandSize, setIslandSize] = useState<number>(() => boot.sim.getState().width)
  const [minimapCollapsed, setMinimapCollapsed] = useState(() => window.innerWidth < 860)
  const [cameraView, setCameraView] = useState<CameraView | null>(null)
  const [showBriefing, setShowBriefing] = useState(() => !boot.restored)
  const [dismissedAlertId, setDismissedAlertId] = useState<string | null>(null)
  const [guideCollapsed, setGuideCollapsed] = useState(false)
  const [guideDismissed, setGuideDismissed] = useState(false)
  const [missionCollapsed, setMissionCollapsed] = useState(false)
  const [leftTab, setLeftTab] = useState<'guide' | 'survey'>('guide')
  const [deltas, setDeltas] = useState(() => ({
    emu: recurringEmuDelta(simRef.current.getState()),
    timber: 0,
    food: 0,
    biodiversity: 0,
    trust: 0,
    labor: 0,
  }))
  const [statPopover, setStatPopover] = useState<StatId | null>(null)
  const [statAnchor, setStatAnchor] = useState({ left: 96, top: 84 })
  const [showHq, setShowHq] = useState(false)
  const [eventMinimized, setEventMinimized] = useState(false)
  const [questsCollapsed, setQuestsCollapsed] = useState(true)
  const settingsSpeedRef = useRef<Speed | null>(null)
  const eventSpeedRef = useRef<Speed | null>(null)
  const eventKeyRef = useRef<string | null>(null)
  const guideTilesRef = useRef<{ x: number; y: number }[]>([])
  const surveyedAtStart = useRef(simRef.current.getState().tiles.filter((tile) => tile.surveyed).length)
  const cycleMark = useRef({
    progress: 0,
    emu: START.emu as number,
    timber: START.timber as number,
    food: START.food as number,
    biodiversity: START.biodiversity as number,
    trust: START.trust as number,
    labor: START.population as number,
  })

  const t = useCallback(
    (key: MessageKey, vars?: Record<string, string | number>) => translate(locale, key, vars),
    [locale],
  )

  const pushHud = useCallback((patch?: Partial<HudState>) => {
    setHud((prev) => ({
      ...prev,
      sim: simRef.current.snapshot(),
      selectedAgentId: uiRef.current.selectedAgentId,
      overlay: uiRef.current.overlay,
      tool: uiRef.current.tool,
      buildKind: uiRef.current.buildKind,
      locale,
      ...patch,
    }))
  }, [locale])

  const toast = useCallback((key: MessageKey) => {
    setHud((prev) => ({ ...prev, toast: translate(locale, key) }))
    window.setTimeout(() => setHud((prev) => ({ ...prev, toast: null })), 2200)
  }, [locale])

  const toastText = useCallback((text: string) => {
    setHud((prev) => ({ ...prev, toast: text }))
    window.setTimeout(() => setHud((prev) => ({ ...prev, toast: null })), 2800)
  }, [])

  useEffect(() => {
    localeRef.current = locale
    document.documentElement.lang = locale
    document.title = translate(locale, 'game.title')
    storeLocale(locale)
  }, [locale])

  useEffect(() => {
    audioRef.current.setSettings(audio)
  }, [audio])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const renderer = new GameRenderer(canvas)
    rendererRef.current = renderer
    let raf = 0
    let last = performance.now()
    let alive = true

    const onTile = (x: number, y: number) => {
      audioRef.current.unlock()
      handleTileClick(x, y)
    }
    const onHover = (x: number, y: number) => {
      uiRef.current.hover = { x, y }
    }
    const onCancel = () => {
      if (uiRef.current.tool === 'build') {
        uiRef.current.tool = 'inspect'
        pushHud({ pendingAction: null })
        return
      }
      uiRef.current.selectedAgentId = null
      uiRef.current.tool = 'inspect'
      if (uiRef.current.overlay === 'survey') uiRef.current.overlay = 'default'
      pushHud({ pendingAction: null })
    }

    renderer
      .init()
      .then(() => {
        if (!alive) {
          renderer.destroy()
          return
        }
        renderer.setHandlers(onTile, onHover, onCancel)
        if (import.meta.env.DEV) {
          ;(window as unknown as { __selva?: unknown }).__selva = { renderer, simRef, uiRef }
        }
        setReady(true)
        const loop = (now: number) => {
          if (!alive) return
          const dt = Math.min(0.05, (now - last) / 1000)
          last = now
          simRef.current.advance(dt * 1000)
          audioRef.current.tick(dt)
          const sim = simRef.current
          const selected = uiRef.current.selectedAgentId
          const agent = sim.getState().agents.find((a) => a.id === selected)
          const eligibleKey = `${selected}:${uiRef.current.tool}:${uiRef.current.buildKind}:${Math.floor(sim.getState().tick / 8)}:${agent?.x}:${agent?.y}:${sim.getState().buildings.length}`
          if (eligibleCache.current.key !== eligibleKey) {
            let tiles = selected ? sim.getEligibleTiles(selected) : []
            if (uiRef.current.tool === 'build') tiles = sim.eligibleBuildTiles(uiRef.current.buildKind)
            else if (uiRef.current.tool === 'explore') {
              tiles = tiles.filter((tile) => tile.actions.includes('explore') || tile.actions.includes('survey'))
            } else if (uiRef.current.tool === 'forest') {
              tiles = tiles.filter((tile) => tile.actions.includes('reforest') || tile.actions.includes('survey'))
            } else if (uiRef.current.tool === 'inspect') {
              tiles = tiles.filter((tile) =>
                tile.actions.some((action) => action === 'train_village' || action === 'build_trust' || action === 'negotiate_grant'),
              )
            }
            eligibleCache.current = { key: eligibleKey, tiles }
          }
          const eligible = eligibleCache.current.tiles
          const reforestMarks =
            uiRef.current.tool === 'forest'
              ? sim.getState().tiles.filter((tile) => isReforestEligible(tile)).map((tile) => ({ x: tile.x, y: tile.y, elevation: tile.elevation }))
              : []
          const hover = uiRef.current.hover
          let buildPreview = null as { kind: typeof uiRef.current.buildKind; valid: boolean; reason: string | null; costLabel?: string | null } | null
          let reasonLabel: string | null = null
          if (uiRef.current.tool === 'build' && hover) {
            const place = sim.buildPlacement(uiRef.current.buildKind, hover.x, hover.y)
            const cost = BUILD_COST[uiRef.current.buildKind as keyof typeof BUILD_COST]
            buildPreview = {
              kind: uiRef.current.buildKind,
              valid: place.valid,
              reason: place.reason,
              costLabel: cost ? `-${translate(localeRef.current, 'build.cost', { emu: cost.emu, timber: cost.timber })}` : null,
            }
            reasonLabel = place.reason ? translate(localeRef.current, place.reason as MessageKey) : null
          }
          renderer.frame(
            sim.getState(),
            {
              selectedAgentId: selected,
              overlay: uiRef.current.overlay,
              eligible,
              hover,
              guideTiles: guideTilesRef.current,
              reforestMarks,
              buildPreview,
              reasonLabel,
              tool: uiRef.current.tool,
              selectedTile: uiRef.current.selectedTile,
            },
            dt,
          )
          hudClock.current += dt * 1000
          if (hudClock.current >= GAME_CONFIG.hudIntervalMs) {
            hudClock.current = 0
            const live = sim.getState()
            if ((live.crisis || live.islandEvent) && live.speed !== 0) {
              if (eventSpeedRef.current == null) eventSpeedRef.current = live.speed
              sim.setSpeed(0)
            }
            const snap = sim.snapshot()
            setHud((prev) => ({ ...prev, sim: snap }))
            setCameraView(renderer.getCameraView())
            const emuDelta = recurringEmuDelta(snap)
            if (snap.cycleProgress < cycleMark.current.progress) {
              setDeltas({
                emu: emuDelta,
                timber: snap.timber - cycleMark.current.timber,
                food: Math.round(snap.village.food - cycleMark.current.food),
                biodiversity: snap.biodiversity - cycleMark.current.biodiversity,
                trust: Math.round(snap.village.trust - cycleMark.current.trust),
                labor: snap.village.population - cycleMark.current.labor,
              })
              cycleMark.current = {
                progress: snap.cycleProgress,
                emu: snap.emu,
                timber: snap.timber,
                food: snap.village.food,
                biodiversity: snap.biodiversity,
                trust: snap.village.trust,
                labor: snap.village.population,
              }
            } else {
              cycleMark.current.progress = snap.cycleProgress
              setDeltas((prev) => (prev.emu === emuDelta ? prev : { ...prev, emu: emuDelta }))
            }
          }
          raf = requestAnimationFrame(loop)
        }
        raf = requestAnimationFrame(loop)
      })
      .catch(() => {
        setWebglError(true)
      })

    const onResize = () => renderer.resize()
    window.addEventListener('resize', onResize)
    return () => {
      alive = false
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', onResize)
      renderer.destroy()
      rendererRef.current = null
    }
    // handleTileClick is stable enough via refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleTileClick = (x: number, y: number) => {
    const sim = simRef.current
    const state = sim.getState()
    const agent = state.agents.find((a) => a.id === uiRef.current.selectedAgentId)
    const tile = state.tiles[y * state.width + x]
    uiRef.current.selectedTile = { x, y }
    setHud((prev) => ({ ...prev, selectedTile: { x, y }, pendingAction: null }))
    audioRef.current.playArrival(locationForTile(state, x, y))
    audioRef.current.setLocation(locationForTile(state, x, y))

    const water = tile?.kind === 'ocean' || (tile?.kind === 'river' && !state.buildings.some((building) => building.kind === 'road' && building.x === x && building.y === y))
    if (water && uiRef.current.tool !== 'build') {
      uiRef.current.selectedAgentId = null
      uiRef.current.tool = 'inspect'
      pushHud({ pendingAction: null, selectedTile: { x, y } })
      return
    }

    if (uiRef.current.tool === 'build' && agent && (agent.role === 'builder' || (agent.skills.construction ?? 0) > 0)) {
      const result = sim.dispatch({
        agentId: agent.id,
        kind: 'build',
        x,
        y,
        buildingKind: uiRef.current.buildKind,
      })
      if (result.ok) audioRef.current.play('dispatch')
      else toast(result.reason as MessageKey)
      pushHud()
      return
    }

    if (!agent) {
      if (uiRef.current.tool === 'forest' && tile && isReforestEligible(tile)) {
        dispatchReforest(x, y)
      }
      return
    }
    const blocked = sim.inspectMove(agent.id, x, y)
    if (blocked) {
      toast(blocked as MessageKey)
      return
    }
    const eligible = sim.getEligibleTiles(agent.id).find((t) => t.x === x && t.y === y)
    if (!eligible) return
    if (!eligible.reachable) {
      toast((eligible.blockedReason ?? 'err.unreachable') as MessageKey)
      return
    }
    const preferred =
      uiRef.current.tool === 'explore' && eligible.actions.includes('survey')
        ? 'survey'
        : uiRef.current.tool === 'explore' && eligible.actions.includes('explore')
          ? 'explore'
          : uiRef.current.tool === 'forest' && eligible.actions.includes('reforest')
            ? 'reforest'
            : uiRef.current.tool === 'forest' && eligible.actions.includes('survey')
              ? 'survey'
              : eligible.actions.length === 1
                ? eligible.actions[0]
                : null
    if (preferred) {
      const result = sim.dispatch({ agentId: agent.id, kind: preferred, x, y })
      if (result.ok) audioRef.current.play('dispatch')
      else toast(result.reason as MessageKey)
      pushHud()
      return
    }
    setHud((prev) => ({ ...prev, pendingAction: { x, y, actions: eligible.actions } }))
  }

  const dispatchReforest = (x: number, y: number) => {
    const sim = simRef.current
    const state = sim.getState()
    const selected = state.agents.find((agent) => agent.id === uiRef.current.selectedAgentId)
    const scouts = state.agents.filter((agent) => agent.role === 'scout' || (agent.skills.exploration ?? 0) > 0 || (agent.skills.flora ?? 0) > 0)
    const ranked = [...scouts].sort((a, b) => {
      const idleA = a.tasks.length === 0 ? 0 : 1
      const idleB = b.tasks.length === 0 ? 0 : 1
      if (selected && a.id === selected.id) return -1
      if (selected && b.id === selected.id) return 1
      if (idleA !== idleB) return idleA - idleB
      return Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y)
    })
    const scout = ranked.find((agent) => agent.tasks.length < 3)
    if (!scout) {
      toast('err.no_agent')
      return
    }
    const result = sim.dispatch({ agentId: scout.id, kind: 'reforest', x, y })
    if (result.ok) audioRef.current.play('dispatch')
    else toast(result.reason as MessageKey)
    uiRef.current.selectedTile = { x, y }
    pushHud({ pendingAction: null, selectedTile: { x, y } })
  }

  const respondEvent = (action: EventResponse) => {
    const result = simRef.current.respondToEvent(action)
    if (!result.ok) toast(result.reason as MessageKey)
    else audioRef.current.play('trust')
    pushHud()
  }

  const choosePoi = (x: number, y: number, regime: PoiRegime) => {
    const result = simRef.current.setPoiRegime(x, y, regime)
    if (!result.ok) toast(result.reason as MessageKey)
    else audioRef.current.play('dispatch')
    pushHud()
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (statPopover) {
          setStatPopover(null)
          return
        }
        if (showHq) {
          setShowHq(false)
          return
        }
        if (hud.showSettings || hud.showAudio || hud.showHelp) {
          setHud((prev) => ({ ...prev, showSettings: false, showAudio: false, showHelp: false }))
          return
        }
        if (uiRef.current.tool === 'build') {
          uiRef.current.tool = 'inspect'
          pushHud({ pendingAction: null })
          return
        }
        uiRef.current.selectedAgentId = null
        uiRef.current.tool = 'inspect'
        if (uiRef.current.overlay === 'survey') uiRef.current.overlay = 'default'
        pushHud({ pendingAction: null })
      }
      if (hud.showSettings) return
      if (e.code === 'Space') {
        e.preventDefault()
        if (simRef.current.getState().crisis || simRef.current.getState().islandEvent) return
        audioRef.current.unlock()
        simRef.current.togglePause()
        audioRef.current.play('pause')
        pushHud()
      }
      if (simRef.current.getState().crisis || simRef.current.getState().islandEvent) {
        /* keep the island paused until the decision is made */
      } else {
        if (e.key === '1') simRef.current.setSpeed(1)
        if (e.key === '2') simRef.current.setSpeed(2)
        if (e.key === '3') simRef.current.setSpeed(3)
        if (e.key === '0') simRef.current.setSpeed(0)
      }
      const step = 36
      if (e.key === 'ArrowLeft' || e.key === 'a') rendererRef.current?.panBy(step, 0)
      if (e.key === 'ArrowRight' || e.key === 'd') rendererRef.current?.panBy(-step, 0)
      if (e.key === 'ArrowUp' || e.key === 'w') rendererRef.current?.panBy(0, step)
      if (e.key === 'ArrowDown' || e.key === 's') rendererRef.current?.panBy(0, -step)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pushHud, statPopover, showHq, hud.showSettings, hud.showAudio, hud.showHelp])

  useEffect(() => {
    const persist = () => {
      try {
        saveLocal(simRef.current.snapshot())
      } catch {
        /* ignore quota / private mode */
      }
    }
    const id = window.setInterval(persist, 3000)
    window.addEventListener('beforeunload', persist)
    document.addEventListener('visibilitychange', persist)
    return () => {
      persist()
      window.clearInterval(id)
      window.removeEventListener('beforeunload', persist)
      document.removeEventListener('visibilitychange', persist)
    }
  }, [])

  const selectedAgent = hud.sim.agents.find((a) => a.id === hud.selectedAgentId) ?? null
  const selectedTile = hud.selectedTile
    ? hud.sim.tiles.find((t) => t.x === hud.selectedTile?.x && t.y === hud.selectedTile?.y)
    : null
  const selectedBuilding = hud.selectedTile
    ? hud.sim.buildings.find((b) => b.x === hud.selectedTile?.x && b.y === hud.selectedTile?.y)
    : null
  const selectedConstruction = hud.selectedTile ? constructionOnTile(hud.sim, hud.selectedTile.x, hud.selectedTile.y) : null
  const surveyPct = surveyedPercent(hud.sim)
  const foundSites = discoveredSites(hud.sim)
  const builderTask = selectedAgent?.tasks[0]?.kind === 'build' ? selectedAgent.tasks[0] : null
  const builderPct = selectedAgent && builderTask && !selectedAgent.moving
    ? Math.round((selectedAgent.progress / Math.max(1, selectedAgent.progressMax)) * 100)
    : 0

  const latestAlert = hud.sim.alerts[hud.sim.alerts.length - 1]
  const prevAlertId = useRef<string | null>(null)
  useEffect(() => {
    if (!latestAlert || latestAlert.id === prevAlertId.current) return
    prevAlertId.current = latestAlert.id
    if (latestAlert.kind === 'discovery' || latestAlert.kind === 'survey') {
      audioRef.current.play('discover')
      if (latestAlert.kind === 'survey') toastText(surveyToastText(latestAlert.detail, t))
    }
    else if (latestAlert.kind === 'build_complete') audioRef.current.play('build')
    else if (latestAlert.kind === 'grant' || latestAlert.kind === 'mission_won') audioRef.current.play('trust')
    else if (latestAlert.kind === 'crisis' || latestAlert.kind === 'trust_low') audioRef.current.play('crisis')
    else if (latestAlert.kind === 'quest_complete') {
      audioRef.current.play('trust')
      toastText(t('quest.done', { name: t(`quest.${latestAlert.detail}` as MessageKey) }))
    }
  }, [latestAlert, t])

  useEffect(() => {
    if (!latestAlert || latestAlert.kind === 'survey') return
    const id = window.setTimeout(() => setDismissedAlertId(latestAlert.id), 4200)
    return () => window.clearTimeout(id)
  }, [latestAlert?.id, latestAlert?.kind])

  const setSpeed = (speed: Speed) => {
    if ((hud.sim.crisis || hud.sim.islandEvent) && speed !== 0) return
    audioRef.current.unlock()
    simRef.current.setSpeed(speed)
    audioRef.current.play(speed === 0 ? 'pause' : 'click')
    pushHud()
  }

  const deselectAgent = () => {
    uiRef.current.selectedAgentId = null
    uiRef.current.tool = 'inspect'
    if (uiRef.current.overlay === 'survey') uiRef.current.overlay = 'default'
    audioRef.current.play('click')
    pushHud({ pendingAction: null })
  }

  const selectAgent = (id: string) => {
    audioRef.current.unlock()
    uiRef.current.selectedAgentId = id
    const role = simRef.current.getState().agents.find((a) => a.id === id)?.role
    if (role === 'builder') {
      uiRef.current.tool = 'build'
      if (uiRef.current.overlay === 'survey') uiRef.current.overlay = 'default'
    } else if (role === 'scout') {
      uiRef.current.tool = 'explore'
      uiRef.current.overlay = 'survey'
    } else {
      uiRef.current.tool = 'inspect'
      if (uiRef.current.overlay === 'survey') uiRef.current.overlay = 'default'
    }
    audioRef.current.play('click')
    pushHud()
  }

  const focusAgent = (id: string) => {
    const agent = simRef.current.getState().agents.find((item) => item.id === id)
    if (!agent) return
    selectAgent(id)
    rendererRef.current?.focusTile(agent.x, agent.y)
  }

  const agentStatusText = (agent: { moving: boolean; tasks: { kind: TaskKind }[]; x: number; y: number }) => {
    const mood = agentMood(agent)
    if (mood === 'moving') return t('agent.moving')
    if (mood === 'working') {
      const task = agent.tasks[0]
      return task ? t(`task.${task.kind}` as MessageKey) : t('agent.working')
    }
    const hq = hud.sim.buildings.find((building) => building.kind === 'hq')
    if (hq && (agent.x !== hq.x || agent.y !== hq.y)) return t('agent.waiting')
    return t('agent.idle')
  }

  const agentBio = (catalogId: string, role: string) => {
    const key = agentBioKey(catalogId)
    return key ? t(key) : t(`agent.${role}.blurb` as MessageKey)
  }

  const mission = GAME_CONFIG.mission
  const winVisible = hud.sim.missionWon && !hud.sim.freeForm

  const resourcePills = useMemo(
    () => [
      { id: 'biodiversity' as const, key: 'hud.biodiversity' as const, value: hud.sim.biodiversity, icon: 'leaf', delta: deltas.biodiversity },
      { id: 'emu' as const, key: 'hud.emu' as const, value: hud.sim.emu, icon: 'coin', delta: deltas.emu },
      { id: 'timber' as const, key: 'hud.timber' as const, value: hud.sim.timber, icon: 'wood', delta: deltas.timber },
      { id: 'food' as const, key: 'hud.food' as const, value: Math.round(hud.sim.village.food), icon: 'drop', delta: deltas.food },
      { id: 'labor' as const, key: 'hud.labor' as const, value: hud.sim.village.population, icon: 'people', delta: deltas.labor },
      { id: 'trust' as const, key: 'hud.trust' as const, value: Math.round(hud.sim.village.trust), icon: 'trust', delta: deltas.trust },
    ],
    [hud.sim, deltas],
  )

  const surveyedNow = hud.sim.tiles.filter((tile) => tile.surveyed).length
  const guideSteps = [
    surveyedNow > surveyedAtStart.current || hud.sim.discoveries.length > 0,
    hud.sim.buildings.some((building) => building.kind === 'logging_camp' || building.kind === 'sawmill' || building.kind === 'eco_lodge'),
    hud.sim.village.training > 0 || hud.sim.village.trust > START.trust,
    hud.sim.tiles.some((tile) => tile.kind === 'forest' && tile.forestHealth >= 60 && tile.timberMax > 0 && tile.timberMax <= 16),
  ]
  const guideDone = guideSteps.every(Boolean)
  const guideAvailable = !guideDismissed && !guideDone
  const surveyAvailable = hud.overlay === 'survey'
  const leftHasTabs = guideAvailable && surveyAvailable
  const showSurveySlot = surveyAvailable && (!guideAvailable || leftTab === 'survey')
  const showGuideSlot = guideAvailable && !showSurveySlot
  const leftHasContext = showSurveySlot || showGuideSlot
  const showInspector = Boolean(selectedAgent || selectedTile || selectedBuilding)

  useEffect(() => {
    if (!showBriefing) return
    simRef.current.setSpeed(0)
    pushHud()
  }, [showBriefing, pushHud])

  useEffect(() => {
    if (hud.showSettings) {
      if (settingsSpeedRef.current == null) {
        settingsSpeedRef.current = simRef.current.getState().speed
        simRef.current.setSpeed(0)
        pushHud()
      }
      return
    }
    if (settingsSpeedRef.current == null) return
    const resume = settingsSpeedRef.current
    settingsSpeedRef.current = null
    if (!showBriefing) simRef.current.setSpeed(resume)
    pushHud()
  }, [hud.showSettings, pushHud, showBriefing])

  useEffect(() => {
    setLeftTab(hud.overlay === 'survey' ? 'survey' : 'guide')
  }, [hud.overlay])

  const storyKey = hud.sim.crisis
    ? `crisis:${hud.sim.crisis.kind}:${hud.sim.crisis.tick}`
    : hud.sim.islandEvent
      ? `event:${hud.sim.islandEvent.id}`
      : null

  useEffect(() => {
    if (storyKey) {
      if (eventKeyRef.current !== storyKey) {
        eventKeyRef.current = storyKey
        setEventMinimized(false)
      }
      if (eventSpeedRef.current == null) {
        eventSpeedRef.current = simRef.current.getState().speed
        simRef.current.setSpeed(0)
        pushHud()
      }
      return
    }
    if (eventSpeedRef.current == null) return
    const resume = eventSpeedRef.current
    eventSpeedRef.current = null
    eventKeyRef.current = null
    setEventMinimized(false)
    if (!showBriefing && !hud.showSettings) simRef.current.setSpeed(resume)
    pushHud()
  }, [storyKey, pushHud, showBriefing, hud.showSettings])

  const beginMission = (freeForm = false) => {
    setShowBriefing(false)
    if (freeForm) simRef.current.continueFreeForm()
    simRef.current.setSpeed(1)
    audioRef.current.play('click')
    pushHud()
  }

  const runGuideStep = (step: number) => {
    const state = simRef.current.getState()
    if (step === 0) {
      selectAgent('scout-1')
      const jungle = nearestSurveyJungle(state)
      guideTilesRef.current = jungle ? [jungle] : []
      if (jungle) {
        rendererRef.current?.jumpToTile(jungle.x, jungle.y)
        rendererRef.current?.snapCamera()
      }
    } else if (step === 1) {
      selectAgent('builder-1')
      uiRef.current.tool = 'build'
      uiRef.current.buildKind = 'logging_camp'
      const sites = simRef.current.eligibleBuildTiles('logging_camp').filter((tile) => tile.reachable)
      const site = sites.sort((a, b) => {
        const timber = (x: number, y: number) =>
          state.tiles.filter((tile) => Math.max(Math.abs(tile.x - x), Math.abs(tile.y - y)) <= 3).reduce((s, tile) => s + tile.timber, 0)
        return timber(b.x, b.y) - timber(a.x, a.y)
      })[0]
      guideTilesRef.current = site ? [{ x: site.x, y: site.y }] : []
      if (site) {
        rendererRef.current?.jumpToTile(site.x, site.y)
        rendererRef.current?.snapCamera()
      }
      pushHud()
    } else if (step === 2) {
      selectAgent('envoy-1')
      const village = state.buildings.find((building) => building.kind === 'village')
      guideTilesRef.current = village ? [{ x: village.x, y: village.y }] : []
      if (village) {
        rendererRef.current?.jumpToTile(village.x, village.y)
        rendererRef.current?.snapCamera()
      }
    } else {
      selectAgent('scout-1')
      uiRef.current.tool = 'forest'
      const clearing = state.tiles.find((tile) => isReforestEligible(tile))
      guideTilesRef.current = clearing ? [{ x: clearing.x, y: clearing.y }] : []
      if (clearing) {
        rendererRef.current?.jumpToTile(clearing.x, clearing.y)
        rendererRef.current?.snapCamera()
      }
      pushHud()
    }
  }

  const resetMissionUi = () => {
    surveyedAtStart.current = simRef.current.getState().tiles.filter((tile) => tile.surveyed).length
    guideTilesRef.current = []
    setGuideDismissed(false)
    setGuideCollapsed(false)
    setShowBriefing(true)
    try {
      clearLocal()
    } catch {
      /* ignore */
    }
    setDeltas({
      emu: recurringEmuDelta(simRef.current.getState()),
      timber: 0,
      food: 0,
      biodiversity: 0,
      trust: 0,
      labor: 0,
    })
    setStatPopover(null)
    setShowHq(false)
  }

  return (
    <div
      className={`game-shell ${hud.tool === 'build' ? 'build-open' : ''}`}
      onPointerDown={(event) => {
        audioRef.current.unlock()
        const target = event.target as HTMLElement
        if (statPopover && !target.closest('.stat-pop') && !target.closest('.pill')) setStatPopover(null)
        if (hud.showAudio && !target.closest('.popover') && !target.closest('.speed-row')) {
          setHud((prev) => ({ ...prev, showAudio: false }))
        }
      }}
    >
      <canvas ref={canvasRef} className="game-canvas" />
      {!ready && !webglError && <div className="boot-card">{t('game.loading')}</div>}
      {webglError && <div className="boot-card">{t('game.webgl')}</div>}

      <div className={`hud-layer ${hud.showSettings ? 'hud-hidden' : ''}`}>
      <header className="top-bar glass">
        <div className="brand">
          <span className="brand-mark" />
          <div>
            <strong>{t('game.title')}</strong>
            <small>{t('game.subtitle')}</small>
          </div>
        </div>
        <div className="resource-row">
          {resourcePills.map((pill) => (
            <button
              type="button"
              className={`pill ${statPopover === pill.id ? 'on' : ''}`}
              key={pill.key}
              title={t(`pill.hint.${pill.id}` as MessageKey)}
              onClick={(event) => {
                setHud((prev) => ({ ...prev, showSettings: false, showAudio: false }))
                const next = statPopover === pill.id ? null : pill.id
                setStatPopover(next)
                if (!next) return
                const pillRect = event.currentTarget.getBoundingClientRect()
                const layer = event.currentTarget.closest('.hud-layer')?.getBoundingClientRect()
                const topBar = document.querySelector('.top-bar')?.getBoundingClientRect()
                const center = document.querySelector('.hud-center')?.getBoundingClientRect()
                if (!layer || !center || !topBar) return
                const width = Math.min(320, Math.max(220, center.width))
                const minLeft = center.left - layer.left
                const maxLeft = Math.max(minLeft, center.right - layer.left - width)
                const left = Math.max(minLeft, Math.min(pillRect.left - layer.left, maxLeft))
                const top = Math.max(pillRect.bottom, topBar.bottom) - layer.top + 8
                setStatAnchor({ left, top })
              }}
            >
              <span className={`ico ${pill.icon}`} />
              <span className="pill-copy">
                <small>{t(pill.key)}</small>
                <b>{pill.value}</b>
              </span>
              <em className={pill.delta > 0 ? 'up' : pill.delta < 0 ? 'down' : ''}>{formatDelta(pill.delta)}</em>
            </button>
          ))}
        </div>
        <div className="agent-row">
          {hud.sim.agents.map((agent) => {
            const mood = agentMood(agent)
            const selected = hud.selectedAgentId === agent.id
            return (
              <button
                key={agent.id}
                className={`agent-chip ${agent.role} ${mood} ${selected ? 'on' : ''}`}
                title={`${agent.name} — ${agentStatusText(agent)}. ${t('hud.agentHint')}`}
                onClick={() => {
                  if (selected) deselectAgent()
                  else selectAgent(agent.id)
                }}
                onDoubleClick={() => focusAgent(agent.id)}
              >
                <span className="portrait">
                  <AgentPortrait role={agent.role} catalogId={agent.catalogId} />
                  <i className={`status-pip ${mood}`} />
                </span>
                <span className="agent-copy">
                  <strong>{agent.name}</strong>
                  <small>
                    <i className={mood} />
                    {agentStatusText(agent)}
                  </small>
                </span>
              </button>
            )
          })}
        </div>
        <button
          type="button"
          className={`season-pill ${hud.sim.season}`}
          title={t(`season.${hud.sim.season}.hint` as MessageKey)}
        >
          {t(`season.${hud.sim.season}` as MessageKey)}
        </button>
        <div className="speed-row">
          {([0, 1, 2, 3] as Speed[]).map((speed) => (
            <button
              key={speed}
              className={hud.sim.speed === speed ? 'on' : ''}
              onClick={() => setSpeed(speed)}
              title={speed === 0 ? t('hud.pause') : `${speed}x`}
            >
              {speed === 0 ? '❚❚' : speed === 1 ? '▶' : `${speed}▶`}
            </button>
          ))}
          <button className="lang" onClick={() => setLocale(locale === 'pl' ? 'en' : 'pl')}>
            {locale === 'pl' ? 'PL / EN' : 'EN / PL'}
          </button>
          <button onClick={() => { setStatPopover(null); setHud((p) => ({ ...p, showAudio: !p.showAudio, showSettings: false })) }}>♪</button>
          <button
            title={t('hud.settings')}
            aria-label={t('hud.settings')}
            onClick={() => {
              setStatPopover(null)
              setHud((p) => ({ ...p, showSettings: !p.showSettings, showAudio: false }))
            }}
          >
            ⚙
          </button>
        </div>
      </header>

      <div className="hud-body">
        <div className={`hud-left ${leftHasContext ? 'has-context' : ''}`}>
          <nav className="tool-rail glass">
            <button className={hud.overlay === 'default' ? 'on' : ''} title={t('overlay.default')} onClick={() => { uiRef.current.overlay = 'default'; pushHud() }}><span>◎</span><small>{t('overlay.default.short')}</small></button>
            <button className={hud.overlay === 'ecology' ? 'on' : ''} title={t('overlay.ecology')} onClick={() => { uiRef.current.overlay = 'ecology'; pushHud() }}><span>❧</span><small>{t('overlay.ecology.short')}</small></button>
            <button className={hud.overlay === 'resources' ? 'on' : ''} title={t('overlay.resources')} onClick={() => { uiRef.current.overlay = 'resources'; pushHud() }}><span>▣</span><small>{t('overlay.resources.short')}</small></button>
            <button className={hud.overlay === 'deposits' ? 'on' : ''} title={t('overlay.deposits')} onClick={() => { uiRef.current.overlay = 'deposits'; pushHud() }}><span>◆</span><small>{t('overlay.deposits.short')}</small></button>
            <button className={hud.overlay === 'height' ? 'on' : ''} title={t('overlay.height')} onClick={() => { uiRef.current.overlay = 'height'; pushHud() }}><span>▲</span><small>{t('overlay.height.short')}</small></button>
            <button className={showHq ? 'on' : ''} title={t('hud.hq')} onClick={() => { setShowHq((v) => !v); setStatPopover(null) }}><span> HQ</span><small>{t('hud.hq')}</small></button>
            <button className={hud.tool === 'build' ? 'on' : ''} title={t('tool.build')} onClick={() => { uiRef.current.tool = 'build'; uiRef.current.selectedAgentId = 'builder-1'; if (uiRef.current.overlay === 'survey') uiRef.current.overlay = 'default'; pushHud() }}><span>⌂</span><small>{t('tool.build.short')}</small></button>
            <button className={hud.tool === 'forest' ? 'on' : ''} title={t('tool.forest.hint')} onClick={() => { uiRef.current.tool = 'forest'; uiRef.current.selectedAgentId = 'scout-1'; if (uiRef.current.overlay === 'survey') uiRef.current.overlay = 'default'; pushHud() }}><span>♣</span><small>{t('tool.forest.short')}</small></button>
            <button className={hud.overlay === 'survey' ? 'on' : ''} title={t('tool.explore')} onClick={() => { uiRef.current.tool = 'explore'; uiRef.current.selectedAgentId = 'scout-1'; uiRef.current.overlay = 'survey'; pushHud() }}><span>◉</span><small>{t('tool.explore.short')}</small></button>
          </nav>

          {leftHasContext && (
            <div className="left-slot">
              {leftHasTabs && (
                <div className="slot-tabs">
                  <button className={leftTab === 'guide' ? 'on' : ''} onClick={() => setLeftTab('guide')}>{t('slot.guide')}</button>
                  <button className={leftTab === 'survey' ? 'on' : ''} onClick={() => setLeftTab('survey')}>{t('slot.survey')}</button>
                </div>
              )}
              {showGuideSlot && (
                <aside className={`guide-card glass ${guideCollapsed ? 'collapsed' : ''}`}>
                  <div className="mission-head">
                    <h2>{t('guide.title')}</h2>
                    <button onClick={() => setGuideCollapsed((v) => !v)}>{guideCollapsed ? t('guide.expand') : t('guide.collapse')}</button>
                  </div>
                  {!guideCollapsed && (
                    <ol>
                      {(['guide.step1', 'guide.step2', 'guide.step3', 'guide.step4'] as const).map((key, index) => (
                        <li key={key} className={guideSteps[index] ? 'done' : ''}>
                          <button onClick={() => runGuideStep(index)}>{t(key)}</button>
                        </li>
                      ))}
                    </ol>
                  )}
                </aside>
              )}
              {showSurveySlot && (
                <aside className="survey-card glass">
                  <h3>{t('survey.title')}</h3>
                  <p>{t('survey.progress', { pct: surveyPct })}</p>
                  <div className="bar"><span style={{ width: `${Math.min(100, surveyPct)}%` }} /></div>
                  <ul className="survey-legend">
                    <li><i className="surveyed" />{t('survey.surveyed')}</li>
                    <li><i className="unsurveyed" />{t('survey.unsurveyed')}</li>
                    <li><i className="found" />{t('survey.sites')}</li>
                  </ul>
                  <div className="site-list">
                    {foundSites.length === 0 && <p className="muted">{t('survey.none')}</p>}
                    {foundSites.map((site) => (
                      <button key={`${site.x},${site.y}`} onClick={() => rendererRef.current?.focusTile(site.x, site.y)}>
                        {t(site.labelKey)} ({site.x}, {site.y})
                      </button>
                    ))}
                  </div>
                </aside>
              )}
            </div>
          )}

          <Minimap
            state={hud.sim}
            view={cameraView}
            label={t('hud.minimap')}
            collapsed={minimapCollapsed}
            onToggle={() => setMinimapCollapsed((v) => !v)}
            onJump={(x, y) => rendererRef.current?.jumpToTile(x, y)}
          />
        </div>

        <div className="hud-center">
          <div className="center-stack">
            {hud.toast && <div className="toast glass">{hud.toast}</div>}
            {storyKey && eventMinimized && (
              <button
                type="button"
                className="event-pill glass"
                onClick={() => setEventMinimized(false)}
              >
                {t('event.open')}
              </button>
            )}
            {latestAlert && latestAlert.kind !== 'survey' && latestAlert.kind !== 'island_event' && dismissedAlertId !== latestAlert.id && (
              <div className="alert-card glass">
                {t(`alert.${latestAlert.kind}` as MessageKey)}
              </div>
            )}
            {hud.showAudio && (
              <div className="popover glass audio">
                {(['ambient', 'sfx', 'alerts'] as const).map((bus) => (
                  <label key={bus}>
                    {t(`hud.${bus}` as MessageKey)}
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={audio[bus]}
                      onChange={(e) => setAudio((prev) => ({ ...prev, [bus]: Number(e.target.value) }))}
                    />
                    <input
                      type="checkbox"
                      checked={bus === 'ambient' ? audio.muteAmbient : bus === 'sfx' ? audio.muteSfx : audio.muteAlerts}
                      onChange={(e) =>
                        setAudio((prev) => ({
                          ...prev,
                          muteAmbient: bus === 'ambient' ? e.target.checked : prev.muteAmbient,
                          muteSfx: bus === 'sfx' ? e.target.checked : prev.muteSfx,
                          muteAlerts: bus === 'alerts' ? e.target.checked : prev.muteAlerts,
                        }))
                      }
                    />
                    {t('hud.mute')}
                  </label>
                ))}
              </div>
            )}
            {hud.pendingAction && selectedAgent && (
              <div className="action-card glass">
                {hud.pendingAction.actions.map((action) => (
                  <button
                    key={action}
                    onClick={() => {
                      const result = simRef.current.dispatch({
                        agentId: selectedAgent.id,
                        kind: action,
                        x: hud.pendingAction!.x,
                        y: hud.pendingAction!.y,
                      })
                      if (result.ok) audioRef.current.play('dispatch')
                      else toast(result.reason as MessageKey)
                      pushHud({ pendingAction: null })
                    }}
                  >
                    {t(`task.${action}` as MessageKey)}
                    {action === 'survey' && hud.pendingAction && (
                      <small> {t('task.survey.reward', { bio: simRef.current.surveyPreview(hud.pendingAction.x, hud.pendingAction.y).biodiversity })}</small>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {(hud.overlay === 'deposits' || hud.overlay === 'resources' || hud.overlay === 'height') && (
            <div className="overlay-legend glass" role="note">
              {hud.overlay === 'deposits' && (
                <>
                  <span><i className="swatch timber" />{t('legend.timber')}</span>
                  <span><i className="swatch coal" />{t('legend.coal')}</span>
                  <span><i className="swatch iron" />{t('legend.iron')}</span>
                  <span><i className="swatch gold" />{t('legend.gold')}</span>
                </>
              )}
              {hud.overlay === 'resources' && (
                <>
                  <span><i className="swatch flow" />{t('legend.flow')}</span>
                  <span><i className="swatch priority" />{t('legend.priority')}</span>
                  <span><i className="swatch stalled" />{t('legend.stalled')}</span>
                </>
              )}
              {hud.overlay === 'height' && (
                <>
                  <span><i className="swatch low" />{t('legend.low')}</span>
                  <span><i className="swatch mid" />{t('legend.mid')}</span>
                  <span><i className="swatch high" />{t('legend.high')}</span>
                </>
              )}
            </div>
          )}

          {hud.tool === 'forest' && <p className="forest-hint glass">{t('tool.forest.hint')}</p>}

          {hud.tool === 'build' && (
            <div className="build-bar glass">
              {(['logging_camp', 'eco_lodge', 'ranger_station', 'road', 'sawmill', 'warehouse', 'coal_mine', 'gold_mine'] as BuildingKind[]).map((kind) => (
                <button
                  key={kind}
                  className={hud.buildKind === kind ? 'on' : ''}
                  title={t(`build.effect.${kind}` as MessageKey)}
                  onClick={() => {
                    uiRef.current.buildKind = kind
                    pushHud()
                  }}
                >
                  <strong>{t(`build.${kind}` as MessageKey)}</strong>
                  <span>{t('build.cost', { emu: BUILD_COST[kind as keyof typeof BUILD_COST].emu, timber: BUILD_COST[kind as keyof typeof BUILD_COST].timber })}</span>
                  <span>{t('build.upkeep', { n: UPKEEP[kind] })}</span>
                </button>
              ))}
              <small className="build-hint">{t('build.hint')}</small>
            </div>
          )}
        </div>

        <div className="hud-right">
          {showHq ? (
            <aside className="hq-panel glass">
              <div className="mission-head">
                <h3>{t('hq.title')}</h3>
                <button onClick={() => setShowHq(false)}>{t('hud.close')}</button>
              </div>
              <p>{t('hq.staff', { n: hud.sim.agents.length })}</p>
              {hud.sim.agents.map((agent) => (
                <div className="hq-row" key={agent.id}>
                  <span className="portrait hq-portrait">
                    <AgentPortrait role={agent.role} catalogId={agent.catalogId} />
                    <i className={`status-pip ${agentMood(agent)}`} />
                  </span>
                  <div>
                    <strong>{agent.name}</strong>
                    <span className="hq-badges">
                      <span className="hq-badge">{t(`agent.${agent.role}` as MessageKey)}</span>
                      {Object.keys(agent.skills).map((skill) => (
                        <span className="hq-badge skill" key={skill}>{t(`skill.${skill}` as MessageKey)}</span>
                      ))}
                    </span>
                    <span className="hq-status">{agentStatusText(agent)}</span>
                    <small className="hq-bio">{agentBio(agent.catalogId, agent.role)}</small>
                    <small>{t('hq.wage', { n: agent.upkeep })}</small>
                  </div>
                  <div className="hq-actions">
                    <button onClick={() => { const result = simRef.current.trainAgent(agent.id); if (!result.ok) toast(result.reason as MessageKey); else audioRef.current.play('trust'); pushHud() }}>{t('hq.train')}</button>
                    <button onClick={() => { const result = simRef.current.fireAgent(agent.id); if (!result.ok) toast(result.reason as MessageKey); pushHud() }}>{t('hq.fire')}</button>
                  </div>
                </div>
              ))}
              <h3>{t('hq.candidates')}</h3>
              {hud.sim.roster.filter((entry) => !entry.hired).map((entry) => (
                <div className="hq-row" key={entry.catalogId}>
                  <span className="portrait hq-portrait"><AgentPortrait role={entry.role} catalogId={entry.catalogId} /></span>
                  <div>
                    <strong>{entry.name}</strong>
                    <span className="hq-badges">
                      <span className="hq-badge">{t(`agent.${entry.role}` as MessageKey)}</span>
                      {Object.keys(entry.skills).map((skill) => (
                        <span className="hq-badge skill" key={skill}>{t(`skill.${skill}` as MessageKey)}</span>
                      ))}
                    </span>
                    <small className="hq-bio">{agentBio(entry.catalogId, entry.role)}</small>
                  </div>
                  <button onClick={() => { const result = simRef.current.hireAgent(entry.catalogId); if (!result.ok) toast(result.reason as MessageKey); else audioRef.current.play('build'); pushHud() }}>{t('hq.hire')}</button>
                </div>
              ))}
            </aside>
          ) : (
            <>
              <aside className={`mission-card glass ${missionCollapsed ? 'collapsed' : ''}`}>
                <div className="mission-head">
                  <h2>{t('mission.title')}</h2>
                  <button onClick={() => setMissionCollapsed((v) => !v)}>{missionCollapsed ? t('mission.expand') : t('mission.collapse')}</button>
                  <button className="brief-reopen" onClick={() => setShowBriefing(true)} title={t('briefing.reopen')}>{t('briefing.reopen')}</button>
                </div>
                {!missionCollapsed && (
                  <>
                    <p>{t('mission.body')}</p>
                    <MissionBar label={t('mission.emu', { n: mission.emu })} now={hud.sim.emu} goal={mission.emu} text={t('mission.progress', { now: hud.sim.emu, goal: mission.emu })} />
                    <MissionBar label={t('mission.bio', { n: mission.biodiversity })} now={hud.sim.biodiversity} goal={mission.biodiversity} text={t('mission.progress', { now: hud.sim.biodiversity, goal: mission.biodiversity })} />
                    <MissionBar label={t('mission.trust', { n: mission.trust })} now={Math.round(hud.sim.village.trust)} goal={mission.trust} text={t('mission.progress', { now: Math.round(hud.sim.village.trust), goal: mission.trust })} />
                    <p className={hud.sim.sanctuaryFound ? 'done' : ''}>{t('mission.sanctuary')} · {hud.sim.sanctuaryFound ? '1 / 1' : '0 / 1'}</p>
                    <div className="quest-block">
                      <button type="button" className="quest-toggle" onClick={() => setQuestsCollapsed((v) => !v)}>
                        {t('quest.title')} · {t('quest.progress', { done: hud.sim.questsCompleted, total: 9 })}
                      </button>
                      {!questsCollapsed && hud.sim.quests.map((quest) => (
                        <p key={quest.id} className={quest.done ? 'done' : ''}>
                          {t('quest.line', { name: t(`quest.${quest.kind}` as MessageKey), now: quest.progress, goal: quest.goal })}
                        </p>
                      ))}
                    </div>
                  </>
                )}
              </aside>

              {showInspector && (
                <aside className="inspector-card glass">
                  <button
                    className="card-close"
                    title={t('hud.deselect')}
                    onClick={() => {
                      deselectAgent()
                      uiRef.current.selectedTile = null
                      pushHud({ selectedTile: null, pendingAction: null })
                    }}
                  >
                    ×
                  </button>
                  {selectedAgent && (
                    <section className="inspector-section agent-card">
                      <div className="agent-card-head">
                        <span className="portrait inspector-portrait">
                          <AgentPortrait role={selectedAgent.role} catalogId={selectedAgent.catalogId} />
                          <i className={`status-pip ${agentMood(selectedAgent)}`} />
                        </span>
                        <div>
                          <h3>{selectedAgent.name}</h3>
                          <p>{t(`agent.${selectedAgent.role}` as MessageKey)}</p>
                          <p>{agentStatusText(selectedAgent)}</p>
                          <p>{t('hud.eta')}: {simRef.current.etaTicks(selectedAgent.id)} {t('hud.ticks')}</p>
                        </div>
                      </div>
                      <p className="muted">{agentBio(selectedAgent.catalogId, selectedAgent.role)}</p>
                      {builderTask?.buildingKind && (
                        <p className="build-progress-line">{t('build.working', { name: t(`build.${builderTask.buildingKind}` as MessageKey), pct: builderPct })}</p>
                      )}
                      {Object.entries(selectedAgent.skills).map(([skill, value]) => (
                        <div className="skill-bar" key={skill}>
                          <span>{t(`skill.${skill}` as MessageKey)}</span>
                          <div className="bar"><span style={{ width: `${value}%` }} /></div>
                        </div>
                      ))}
                      <p>{t('hud.upkeep')}: {selectedAgent.upkeep} $</p>
                      <p>{t('hud.queue')}: {selectedAgent.tasks.map((task) => t(`task.${task.kind}` as MessageKey)).join(' → ') || '—'}</p>
                      {selectedAgent.progressMax > 0 && (
                        <div className="bar"><span style={{ width: `${Math.round((selectedAgent.progress / selectedAgent.progressMax) * 100)}%` }} /></div>
                      )}
                      <div className="agent-card-actions">
                        <button onClick={() => focusAgent(selectedAgent.id)}>{t('hud.focus')}</button>
                        <button onClick={() => { simRef.current.cancelTasks(selectedAgent.id); pushHud() }}>{t('hud.cancel')}</button>
                      </div>
                    </section>
                  )}
                  {(selectedTile || selectedBuilding) && (
                    <section className="inspector-section tile-card">
                      <h3>{t('panel.tile')}</h3>
                      {selectedTile && (
                        <div className="inspect">
                          {!selectedTile.explored ? (
                            <p className="muted">{t('tile.fogged')}</p>
                          ) : (
                          <>
                          <p>{t(`tile.${selectedTile.kind}` as MessageKey)}</p>
                          {isReforestEligible(selectedTile) && (
                            <button className="reforest-btn" onClick={() => dispatchReforest(selectedTile.x, selectedTile.y)}>{t('task.reforest')}</button>
                          )}
                          {selectedTile.feature && selectedTile.discovered && (
                            <div className="feature-card poi-card">
                              <strong>{t(`feature.${selectedTile.feature}` as MessageKey)}</strong>
                              <p>{t(`feature.${selectedTile.feature}.role` as MessageKey)}</p>
                              <p>{t('feature.status')}: {Math.round(selectedTile.featureHealth)}</p>
                              <p className="muted">{t(`feature.${selectedTile.feature}.effect` as MessageKey)}</p>
                              {(() => {
                                const poi = hud.sim.pois.find((item) => item.x === selectedTile.x && item.y === selectedTile.y)
                                const effects = simRef.current.poiEffects(selectedTile.x, selectedTile.y)
                                if (!poi) return null
                                return (
                                  <>
                                    <p>{t('poi.phase')}: {t(`poi.${poi.phase}` as MessageKey)}</p>
                                    <p>{t('poi.pressure')}: {Math.round(poi.pressure)}</p>
                                    <div className="bar pressure"><span style={{ width: `${Math.round(poi.pressure)}%` }} /></div>
                                    {poi.pressure >= 80 ? <p className="warn">{t('poi.crisis')}</p> : poi.pressure >= 50 ? <p className="warn">{t('poi.stress')}</p> : null}
                                    {effects && poi.phase !== 'hidden' && poi.phase !== 'discovered' && (
                                      <p className="muted">{t('poi.cycle', { emu: effects.income, bio: effects.bio, zad: effects.happiness })}</p>
                                    )}
                                    {poi.phase !== 'degraded' && (
                                      <div className="poi-actions">
                                        {(['sanctuary', 'eco_tourism', 'exploitation'] as PoiRegime[]).map((regime) => (
                                          <button key={regime} className={poi.phase === regime ? 'on' : ''} onClick={() => choosePoi(selectedTile.x, selectedTile.y, regime)}>
                                            {t(`poi.${regime}` as MessageKey)}
                                            <small>{t('poi.setup', { n: regime === 'sanctuary' ? 24 : regime === 'eco_tourism' ? 48 : 36 })}</small>
                                          </button>
                                        ))}
                                      </div>
                                    )}
                                    {poi.phase === 'degraded' && (
                                      <button onClick={() => { const result = simRef.current.restorePoi(selectedTile.x, selectedTile.y); if (!result.ok) toast(result.reason as MessageKey); else audioRef.current.play('dispatch'); pushHud() }}>{t('poi.restore')}</button>
                                    )}
                                    {(() => {
                                      const quest = hud.sim.quests.find((item) => item.poiId === poi.id)
                                      const crew = simRef.current.poiCrew(poi.x, poi.y)
                                      return (
                                        <>
                                          {quest && (
                                            <p className={quest.done ? 'done' : 'muted'}>
                                              {quest.done
                                                ? t('quest.complete')
                                                : t('quest.line', { name: t(`quest.${quest.kind}` as MessageKey), now: quest.progress, goal: quest.goal })}
                                            </p>
                                          )}
                                          {crew && (
                                            <p className="muted">
                                              {crew.progress > 0
                                                ? t('quest.working', { name: crew.name, pct: crew.progress })
                                                : t('quest.crew', { name: crew.name, eta: crew.eta })}
                                            </p>
                                          )}
                                        </>
                                      )
                                    })()}
                                  </>
                                )
                              })()}
                              {selectedTile.feature === 'bat_cave' && selectedTile.featureHealth < 50 && <p className="warn">{t('feature.bat_cave.warn')}</p>}
                              {selectedTile.feature === 'coral_reef' && selectedTile.featureHealth < 55 && <p className="warn">{t('feature.coral_reef.warn')}</p>}
                            </div>
                          )}
                          <p>{t('tile.health')}: {Math.round(selectedTile.forestHealth)}</p>
                          <p>{t('hud.biodiversity')}: {Math.round(selectedTile.biodiversity)}</p>
                          <p>{t('tile.pollution')}: {Math.round(selectedTile.pollution)}</p>
                          <p>{t('tile.timber')}: {selectedTile.timber}/{selectedTile.timberMax}</p>
                          {selectedTile.deposit && (
                            <p>
                              {t('tile.deposit')}: {selectedTile.surveyed || selectedTile.deposit === 'timber' ? `${t(`deposit.${selectedTile.deposit}` as MessageKey)} ${selectedTile.depositAmount}` : t('tile.hidden')}
                            </p>
                          )}
                          {selectedTile.discovered && selectedTile.hiddenSite && <p>{t(`site.${selectedTile.hiddenSite}` as MessageKey)}</p>}
                          </>
                          )}
                          {selectedTile.explored && selectedAgent?.role === 'scout' && (hud.overlay === 'survey' || hud.tool === 'explore') && selectedTile && (
                            <p className="muted">{t('task.survey.reward', { bio: simRef.current.surveyPreview(selectedTile.x, selectedTile.y).biodiversity })}</p>
                          )}
                          {selectedConstruction && selectedConstruction.task.buildingKind && (
                            <p>{t('build.site', { name: t(`build.${selectedConstruction.task.buildingKind}` as MessageKey), builder: selectedConstruction.agent.name, pct: selectedConstruction.pct, eta: simRef.current.etaTicks(selectedConstruction.agent.id) })}</p>
                          )}
                        </div>
                      )}
                      {selectedBuilding && selectedBuilding.kind !== 'hq' && selectedBuilding.kind !== 'village' && selectedBuilding.kind !== 'road' && (
                        <div>
                          <h3>{t(`build.${selectedBuilding.kind}` as MessageKey)}</h3>
                          <p>{selectedBuilding.stalled ? t('hud.stalled') : selectedBuilding.active ? t('hud.active') : t('hud.idle')}</p>
                          {selectedBuilding.stallReason && <p className="muted">{t(`stall.${selectedBuilding.stallReason}` as MessageKey)}</p>}
                          {(selectedBuilding.kind === 'warehouse' || selectedBuilding.kind === 'sawmill' || selectedBuilding.kind === 'coal_mine') && (
                            <div className="priority-row">
                              {(['internal', 'export'] as const).map((mode) => (
                                <button
                                  key={mode}
                                  className={selectedBuilding.mode === mode ? 'on' : ''}
                                  onClick={() => { simRef.current.setWarehouseMode(selectedBuilding.id, mode); pushHud() }}
                                >
                                  {t(`mode.${mode}` as MessageKey)}
                                </button>
                              ))}
                            </div>
                          )}
                          <div className="priority-row">
                            {(['high', 'normal', 'low'] as Priority[]).map((priority) => (
                              <button
                                key={priority}
                                className={selectedBuilding.priority === priority ? 'on' : ''}
                                onClick={() => { simRef.current.setPriority(selectedBuilding.id, priority); pushHud() }}
                              >
                                {t(`priority.${priority}` as MessageKey)}
                              </button>
                            ))}
                          </div>
                          <button onClick={() => { simRef.current.setBuildingActive(selectedBuilding.id, !selectedBuilding.active); pushHud() }}>
                            {selectedBuilding.active ? t('hud.idle') : t('hud.active')}
                          </button>
                        </div>
                      )}
                      {(selectedBuilding?.kind === 'village' || selectedBuilding?.kind === 'hq') && (
                        <div>
                          <h3>{t(`build.${selectedBuilding.kind}` as MessageKey)}</h3>
                          <p>{t('village.food')}: {Math.round(hud.sim.village.food)}</p>
                          <p>{t('village.population')}: {hud.sim.village.population}</p>
                          <p>{t('village.efficiency')}: {Math.round(hud.sim.village.efficiency)}</p>
                          <p>{t('village.labor')}: {hud.sim.village.laborUsed}/{hud.sim.village.labor}</p>
                          <p>{t('village.unskilled')}: {hud.sim.village.unskilledLabor || t('village.laborLock')}</p>
                          <p>{t('village.prosperity')}: {Math.round(hud.sim.village.prosperity)}</p>
                          <p>{t('hud.trust')}: {Math.round(hud.sim.village.trust)}</p>
                          <p className="muted">{t('flow.hint')}</p>
                        </div>
                      )}
                    </section>
                  )}
                </aside>
              )}
            </>
          )}
        </div>
      </div>
      {statPopover && (
        <aside className="stat-pop glass" style={{ left: statAnchor.left, top: statAnchor.top }}>
          {(() => {
            const report = simRef.current.resourceBreakdown(statPopover)
            const onceSpend = hud.sim.lastOneTimeSpend
            const onceGain = hud.sim.lastOneTimeGain
            return (
              <>
                <div className="mission-head">
                  <h3>{t(`hud.${statPopover === 'emu' ? 'emu' : statPopover === 'labor' ? 'labor' : statPopover === 'trust' ? 'trust' : statPopover}` as MessageKey)}</h3>
                  <button onClick={() => setStatPopover(null)}>{t('hud.close')}</button>
                </div>
                <p><b>{report.value}</b></p>
                <p className="muted">{t(`pill.about.${statPopover}` as MessageKey)}</p>
                {statPopover === 'emu' && (
                  <p className="muted">{t('flow.bioMul')}: {hud.sim.lastCycle.bioMultiplier.toFixed(2)}</p>
                )}
                <strong>{t('pill.sources')}</strong>
                {report.sources.map((line) => (
                  <p key={line.key}>{t(line.key as MessageKey)}: +{line.amount}</p>
                ))}
                <strong>{t('pill.drains')}</strong>
                {report.drains.map((line) => (
                  <p key={line.key}>{t(line.key as MessageKey)}: −{line.amount}</p>
                ))}
                {statPopover === 'emu' && (onceSpend > 0 || onceGain > 0) && (
                  <>
                    <strong>{t('pill.once')}</strong>
                    {onceSpend > 0 && <p>{t('pill.onceSpend')}: −{onceSpend}</p>}
                    {onceGain > 0 && <p>{t('pill.onceGain')}: +{onceGain}</p>}
                  </>
                )}
                <strong>{t('pill.actions')}</strong>
                <p>{t(`pill.hint.${statPopover}` as MessageKey)}</p>
              </>
            )
          })()}
        </aside>
      )}
      </div>

      {storyKey && !eventMinimized && (
        <div className={`modal story-modal ${hud.sim.crisis ? 'village' : hud.sim.islandEvent?.kind ?? 'village'}`}>
          <div className="story-card glass">
            <div className={`story-hero ${hud.sim.crisis ? 'village' : hud.sim.islandEvent?.kind ?? 'village'}`} aria-hidden="true">
              <i /><i /><i /><i /><i />
            </div>
            <div className="story-scroll">
            {hud.sim.crisis ? (
              <>
                <p className="story-kicker">{t('event.paused')}</p>
                <h2>{t(`crisis.${hud.sim.crisis.kind}` as MessageKey)}</h2>
                <p className="story-lead">{t(`crisis.${hud.sim.crisis.kind}.body` as MessageKey)}</p>
                <div className="story-choices">
                  {(['social', 'intervene', 'compromise'] as CrisisChoice[]).map((choice) => {
                    const reason =
                      choice === 'social' && hud.sim.emu < 60
                        ? t('event.need_budget', { n: 60 })
                        : choice === 'intervene' && !hud.sim.agents.some((agent) => agent.role === 'envoy')
                          ? t('crisis.need_envoy')
                          : null
                    return (
                      <button
                        key={choice}
                        type="button"
                        className="story-choice"
                        disabled={Boolean(reason)}
                        onClick={() => {
                          const result = simRef.current.resolveCrisis(choice)
                          if (!result.ok) toast(result.reason as MessageKey)
                          else audioRef.current.play('trust')
                          pushHud()
                        }}
                      >
                        <strong>{t(`crisis.${choice}` as MessageKey)}</strong>
                        <span>{t(`crisis.${choice}.body` as MessageKey)}</span>
                        <em>{t(`crisis.badge.${choice}` as MessageKey)}</em>
                        {reason && <small className="reason">{reason}</small>}
                      </button>
                    )
                  })}
                </div>
              </>
            ) : hud.sim.islandEvent ? (
              <>
                <p className="story-kicker">{t('event.paused')}</p>
                <h2>{t(`event.${hud.sim.islandEvent.kind}` as MessageKey)}</h2>
                <p className="story-lead">{t(`event.${hud.sim.islandEvent.kind}.body` as MessageKey)}</p>
                <p className="muted">{t('event.window', { n: hud.sim.islandEvent.cyclesLeft })}</p>
                <div className="story-choices">
                  {([
                    ['engineer', 'builder', 'event.send_engineer', `event.${hud.sim.islandEvent.kind}.send_engineer.sub`, 'event.badge.engineer'],
                    ['diplomat', 'envoy', 'event.send_diplomat', `event.${hud.sim.islandEvent.kind}.send_diplomat.sub`, 'event.badge.diplomat'],
                    ['scout', 'scout', 'event.send_scout', `event.${hud.sim.islandEvent.kind}.send_scout.sub`, 'event.badge.scout'],
                    ['budget', null, 'event.budget', `event.${hud.sim.islandEvent.kind}.budget.sub`, 'event.badge.budget'],
                  ] as const).map(([action, role, title, sub, badge]) => {
                    const reason =
                      action === 'budget' && hud.sim.emu < 40
                        ? t('event.need_budget', { n: 40 })
                        : role && !hud.sim.agents.some((agent) => agent.role === role)
                          ? t('event.need_agent')
                          : null
                    return (
                      <button
                        key={action}
                        type="button"
                        className="story-choice"
                        disabled={Boolean(reason)}
                        onClick={() => respondEvent(action)}
                      >
                        <strong>{t(title)}</strong>
                        <span>{t(sub as MessageKey)}</span>
                        <em>{t(badge)}</em>
                        {reason && <small className="reason">{reason}</small>}
                      </button>
                    )
                  })}
                </div>
              </>
            ) : null}
            </div>
            <div className="story-foot">
              <button type="button" onClick={() => setEventMinimized(true)}>{t('event.minimize')}</button>
              {(hud.sim.islandEvent || hud.sim.crisis) && (
                <button
                  type="button"
                  onClick={() => {
                    const spot = hud.sim.islandEvent
                      ?? hud.sim.buildings.find((building) => building.kind === 'village')
                    if (spot) rendererRef.current?.focusTile(spot.x, spot.y)
                    setEventMinimized(true)
                  }}
                >
                  {t('event.jump')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {winVisible && (
        <div className="modal">
          <div className="modal-card glass">
            <h2>{t('hud.missionWon')}</h2>
            <p>{t('hud.missionWonBody')}</p>
            <button onClick={() => { simRef.current.continueFreeForm(); pushHud() }}>{t('hud.freeform')}</button>
          </div>
        </div>
      )}

      {showBriefing && (
        <div className="modal briefing-modal">
          <div className="briefing-card">
            <p className="kicker">{t('briefing.kicker')}</p>
            <h2>{t('briefing.title')}</h2>
            <p>{t('briefing.story')}</p>
            <p className="goal">{t('briefing.goal', { emu: mission.emu, bio: mission.biodiversity, trust: mission.trust })}</p>
            <p>{t('briefing.secondary')}</p>
            <p>{t('briefing.budget', { emu: START.emu, timber: START.timber, food: START.food })}</p>
            <p>{t('briefing.team')}</p>
            <div className="briefing-actions">
              <button className="primary" onClick={() => beginMission(false)}>{t('briefing.start')}</button>
              <button onClick={() => beginMission(false)}>{t('briefing.skip')}</button>
              <button onClick={() => beginMission(true)}>{t('briefing.freeform')}</button>
            </div>
          </div>
        </div>
      )}

      {hud.showHelp && (
        <div className="modal">
          <div className="modal-card glass">
            <h2>{t('help.title')}</h2>
            <p>{t('help.body')}</p>
            <button onClick={() => setHud((p) => ({ ...p, showHelp: false }))}>{t('hud.close')}</button>
          </div>
        </div>
      )}

      {hud.showSettings && (
        <div
          className="modal settings-modal"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) {
              setHud((prev) => ({ ...prev, showSettings: false }))
            }
          }}
        >
          <div className="settings-card glass" role="dialog" aria-modal="true" aria-labelledby="settings-title">
            <div className="settings-head">
              <h2 id="settings-title">{t('hud.settings')}</h2>
              <button
                className="card-close"
                title={t('hud.close')}
                aria-label={t('hud.close')}
                onClick={() => setHud((prev) => ({ ...prev, showSettings: false }))}
              >
                ×
              </button>
            </div>
            <div className="settings-grid">
              <button onClick={() => { saveLocal(simRef.current.snapshot()); toast('hud.saved') }}>{t('hud.save')}</button>
              <button onClick={() => {
                try {
                  const loaded = loadLocal()
                  if (!loaded) return toast('hud.noSave')
                  simRef.current = Simulation.fromState(loaded)
                  setShowBriefing(false)
                  toast('hud.loaded')
                  pushHud()
                } catch {
                  simRef.current = new Simulation(GAME_CONFIG.startingSeed, islandSize)
                  resetMissionUi()
                  toast('save.incompatible')
                  pushHud()
                }
              }}>{t('hud.load')}</button>
              <button onClick={() => { exportSave(simRef.current.snapshot()); toast('hud.exported') }}>{t('hud.export')}</button>
              <button onClick={() => fileRef.current?.click()}>{t('hud.import')}</button>
              <button onClick={() => {
                if (!window.confirm(t('hud.confirmNew'))) return
                simRef.current = new Simulation(Date.now() % 100000, islandSize)
                resetMissionUi()
                pushHud()
              }}>{t('hud.newIsland')}</button>
              <button onClick={() => { simRef.current = new Simulation(GAME_CONFIG.startingSeed, islandSize); resetMissionUi(); pushHud() }}>{t('hud.reset')}</button>
            </div>
            <div className="size-row settings-size">
              <span>{t('hud.islandSize')}</span>
              {([
                ['small', GAME_CONFIG.islandSizes.small],
                ['medium', GAME_CONFIG.islandSizes.medium],
                ['large', GAME_CONFIG.islandSizes.large],
              ] as const).map(([key, size]) => (
                <button
                  key={key}
                  className={islandSize === size ? 'on' : ''}
                  onClick={() => {
                    setIslandSize(size)
                    storeIslandSize(size)
                  }}
                >
                  {t(`hud.size.${key}` as MessageKey)}
                </button>
              ))}
            </div>
            <button className="settings-help" onClick={() => setHud((p) => ({ ...p, showHelp: true, showSettings: false }))}>{t('hud.help')}</button>
          </div>
        </div>
      )}

      <input
        ref={fileRef}
        type="file"
        accept="application/json"
        hidden
        onChange={async (e) => {
          const file = e.target.files?.[0]
          if (!file) return
          try {
            const state = await importSave(file)
            simRef.current = Simulation.fromState(deserializeState(JSON.stringify(state)))
            setShowBriefing(false)
            toast('hud.imported')
            pushHud()
          } catch {
            simRef.current = new Simulation(GAME_CONFIG.startingSeed, islandSize)
            resetMissionUi()
            toast('save.incompatible')
            pushHud()
          }
          e.target.value = ''
        }}
      />
    </div>
  )
}
