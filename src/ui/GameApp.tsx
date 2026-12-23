import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { GAME_CONFIG, type Locale } from '../config.ts'
import { AudioEngine, type AudioSettings } from '../audio/AudioEngine.ts'
import { readStoredLocale, storeLocale, translate, type MessageKey } from '../i18n/index.ts'
import { exportSave, importSave, loadLocal, saveLocal } from '../persist/storage.ts'
import { GameRenderer, type CameraView } from '../render/GameRenderer.ts'
import { Minimap } from './Minimap.tsx'
import { AgentPortrait } from './AgentPortrait.tsx'
import {
  BUILD_COST,
  START,
  Simulation,
  UPKEEP,
  deserializeState,
  type BuildingKind,
  type CrisisChoice,
  type OverlayMode,
  type Priority,
  type SimState,
  type Speed,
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

function hasLocalSave(): boolean {
  try {
    return Boolean(localStorage.getItem(GAME_CONFIG.saveKey))
  } catch {
    return false
  }
}

function formatDelta(value: number): string {
  if (value > 0) return `+${value}`
  if (value < 0) return `${value}`
  return '±0'
}

function nearestFogJungle(state: SimState): { x: number; y: number } | null {
  const hq = state.buildings.find((building) => building.kind === 'hq')
  if (!hq) return null
  let best: { x: number; y: number } | null = null
  let bestD = Infinity
  for (const tile of state.tiles) {
    if (tile.kind !== 'jungle' || tile.explored) continue
    const dist = Math.hypot(tile.x - hq.x, tile.y - hq.y)
    if (dist < bestD) {
      bestD = dist
      best = { x: tile.x, y: tile.y }
    }
  }
  return best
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
    if (raw === 32 || raw === 48 || raw === 64) return raw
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
  const simRef = useRef(new Simulation(GAME_CONFIG.startingSeed, readIslandSize()))
  const rendererRef = useRef<GameRenderer | null>(null)
  const audioRef = useRef(new AudioEngine())
  const fileRef = useRef<HTMLInputElement>(null)
  const hudClock = useRef(0)
  const eligibleCache = useRef<{ key: string; tiles: ReturnType<Simulation['getEligibleTiles']> }>({ key: '', tiles: [] })
  const uiRef = useRef({
    selectedAgentId: 'scout-1' as string | null,
    overlay: 'default' as OverlayMode,
    hover: null as { x: number; y: number } | null,
    tool: 'inspect' as ToolMode,
    buildKind: 'logging_camp' as BuildingKind,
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
  const [islandSize, setIslandSize] = useState<number>(() => readIslandSize())
  const [minimapCollapsed, setMinimapCollapsed] = useState(() => window.innerWidth < 860)
  const [cameraView, setCameraView] = useState<CameraView | null>(null)
  const [showBriefing, setShowBriefing] = useState(() => !hasLocalSave())
  const [guideCollapsed, setGuideCollapsed] = useState(false)
  const [guideDismissed, setGuideDismissed] = useState(false)
  const [deltas, setDeltas] = useState({ emu: 0, timber: 0, food: 0, biodiversity: 0, trust: 0 })
  const guideTilesRef = useRef<{ x: number; y: number }[]>([])
  const exploredAtStart = useRef(simRef.current.getState().tiles.filter((tile) => tile.explored).length)
  const cycleMark = useRef({
    progress: 0,
    emu: START.emu as number,
    timber: START.timber as number,
    food: START.food as number,
    biodiversity: START.biodiversity as number,
    trust: START.trust as number,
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

  useEffect(() => {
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

    renderer
      .init()
      .then(() => {
        if (!alive) {
          renderer.destroy()
          return
        }
        renderer.setHandlers(onTile, onHover)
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
          const eligibleKey = `${selected}:${uiRef.current.tool}:${uiRef.current.buildKind}:${sim.getState().tick}:${agent?.x}:${agent?.y}:${sim.getState().buildings.length}`
          if (eligibleCache.current.key !== eligibleKey) {
            let tiles = selected ? sim.getEligibleTiles(selected) : []
            if (uiRef.current.tool === 'build') tiles = sim.eligibleBuildTiles(uiRef.current.buildKind)
            else if (uiRef.current.tool === 'explore') tiles = tiles.filter((tile) => tile.actions.includes('explore'))
            else if (uiRef.current.tool === 'forest') {
              tiles = tiles.filter((tile) => tile.actions.includes('reforest') || tile.actions.includes('survey'))
            } else if (uiRef.current.tool === 'inspect') {
              tiles = tiles.filter((tile) =>
                tile.actions.some((action) => action === 'train_village' || action === 'build_trust' || action === 'negotiate_grant'),
              )
            }
            eligibleCache.current = { key: eligibleKey, tiles }
          }
          const eligible = eligibleCache.current.tiles
          renderer.frame(
            sim.getState(),
            {
              selectedAgentId: selected,
              overlay: uiRef.current.overlay,
              eligible,
              hover: uiRef.current.hover,
              guideTiles: guideTilesRef.current,
            },
            dt,
          )
          hudClock.current += dt * 1000
          if (hudClock.current >= GAME_CONFIG.hudIntervalMs) {
            hudClock.current = 0
            const snap = sim.snapshot()
            setHud((prev) => ({ ...prev, sim: snap }))
            setCameraView(renderer.getCameraView())
            if (snap.cycleProgress < cycleMark.current.progress) {
              setDeltas({
                emu: snap.emu - cycleMark.current.emu,
                timber: snap.timber - cycleMark.current.timber,
                food: Math.round(snap.village.food - cycleMark.current.food),
                biodiversity: snap.biodiversity - cycleMark.current.biodiversity,
                trust: Math.round(snap.village.trust - cycleMark.current.trust),
              })
              cycleMark.current = {
                progress: snap.cycleProgress,
                emu: snap.emu,
                timber: snap.timber,
                food: snap.village.food,
                biodiversity: snap.biodiversity,
                trust: snap.village.trust,
              }
            } else {
              cycleMark.current.progress = snap.cycleProgress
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
    setHud((prev) => ({ ...prev, selectedTile: { x, y }, pendingAction: null }))

    if (uiRef.current.tool === 'build' && agent?.role === 'builder') {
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

    if (!agent) return
    const eligible = sim.getEligibleTiles(agent.id).find((t) => t.x === x && t.y === y)
    if (!eligible || !eligible.reachable) return
    const preferred =
      uiRef.current.tool === 'explore' && eligible.actions.includes('explore')
        ? 'explore'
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        e.preventDefault()
        audioRef.current.unlock()
        simRef.current.togglePause()
        audioRef.current.play('pause')
        pushHud()
      }
      if (e.key === '1') simRef.current.setSpeed(1)
      if (e.key === '2') simRef.current.setSpeed(2)
      if (e.key === '3') simRef.current.setSpeed(3)
      if (e.key === '0') simRef.current.setSpeed(0)
      if (e.key === 'Escape') {
        uiRef.current.selectedAgentId = null
        pushHud({ pendingAction: null })
      }
      const step = 36
      if (e.key === 'ArrowLeft' || e.key === 'a') rendererRef.current?.panBy(step, 0)
      if (e.key === 'ArrowRight' || e.key === 'd') rendererRef.current?.panBy(-step, 0)
      if (e.key === 'ArrowUp' || e.key === 'w') rendererRef.current?.panBy(0, step)
      if (e.key === 'ArrowDown' || e.key === 's') rendererRef.current?.panBy(0, -step)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pushHud])

  const selectedAgent = hud.sim.agents.find((a) => a.id === hud.selectedAgentId) ?? null
  const selectedTile = hud.selectedTile
    ? hud.sim.tiles.find((t) => t.x === hud.selectedTile?.x && t.y === hud.selectedTile?.y)
    : null
  const selectedBuilding = hud.selectedTile
    ? hud.sim.buildings.find((b) => b.x === hud.selectedTile?.x && b.y === hud.selectedTile?.y)
    : null

  const latestAlert = hud.sim.alerts[hud.sim.alerts.length - 1]
  const prevAlertId = useRef<string | null>(null)
  useEffect(() => {
    if (!latestAlert || latestAlert.id === prevAlertId.current) return
    prevAlertId.current = latestAlert.id
    if (latestAlert.kind === 'discovery') audioRef.current.play('discover')
    else if (latestAlert.kind === 'build_complete') audioRef.current.play('build')
    else if (latestAlert.kind === 'grant' || latestAlert.kind === 'mission_won') audioRef.current.play('trust')
    else if (latestAlert.kind === 'crisis' || latestAlert.kind === 'trust_low') audioRef.current.play('crisis')
  }, [latestAlert])

  const setSpeed = (speed: Speed) => {
    audioRef.current.unlock()
    simRef.current.setSpeed(speed)
    audioRef.current.play(speed === 0 ? 'pause' : 'click')
    pushHud()
  }

  const selectAgent = (id: string) => {
    audioRef.current.unlock()
    uiRef.current.selectedAgentId = id
    const role = simRef.current.getState().agents.find((a) => a.id === id)?.role
    if (role === 'builder') uiRef.current.tool = 'build'
    else if (role === 'scout') uiRef.current.tool = 'explore'
    else uiRef.current.tool = 'inspect'
    audioRef.current.play('click')
    pushHud()
  }

  const mission = GAME_CONFIG.mission
  const winVisible = hud.sim.missionWon && !hud.sim.freeForm

  const resourcePills = useMemo(
    () => [
      { key: 'hud.biodiversity' as const, value: hud.sim.biodiversity, icon: 'leaf', delta: deltas.biodiversity },
      { key: 'hud.timber' as const, value: hud.sim.timber, icon: 'wood', delta: deltas.timber },
      { key: 'hud.food' as const, value: Math.round(hud.sim.village.food), icon: 'drop', delta: deltas.food },
      { key: 'hud.emu' as const, value: hud.sim.emu, icon: 'coin', delta: deltas.emu },
    ],
    [hud.sim, deltas],
  )

  const exploredNow = hud.sim.tiles.filter((tile) => tile.explored).length
  const guideSteps = [
    exploredNow > exploredAtStart.current,
    hud.sim.buildings.some((building) => building.kind === 'logging_camp' || building.kind === 'eco_lodge'),
    hud.sim.village.training > 0 || hud.sim.village.trust > START.trust,
  ]
  const guideDone = guideSteps.every(Boolean)

  useEffect(() => {
    if (!showBriefing) return
    simRef.current.setSpeed(0)
    pushHud()
  }, [showBriefing, pushHud])

  const beginMission = () => {
    setShowBriefing(false)
    simRef.current.setSpeed(1)
    audioRef.current.play('click')
    pushHud()
  }

  const runGuideStep = (step: number) => {
    const state = simRef.current.getState()
    if (step === 0) {
      selectAgent('scout-1')
      const fog = nearestFogJungle(state)
      guideTilesRef.current = fog ? [fog] : []
      if (fog) {
        rendererRef.current?.jumpToTile(fog.x, fog.y)
        rendererRef.current?.snapCamera()
      }
    } else if (step === 1) {
      selectAgent('builder-1')
      uiRef.current.tool = 'build'
      uiRef.current.buildKind = 'logging_camp'
      const site = simRef.current.eligibleBuildTiles('logging_camp').find((tile) => tile.reachable)
      guideTilesRef.current = site ? [{ x: site.x, y: site.y }] : []
      if (site) {
        rendererRef.current?.jumpToTile(site.x, site.y)
        rendererRef.current?.snapCamera()
      }
      pushHud()
    } else {
      selectAgent('envoy-1')
      const village = state.buildings.find((building) => building.kind === 'village')
      guideTilesRef.current = village ? [{ x: village.x, y: village.y }] : []
      if (village) {
        rendererRef.current?.jumpToTile(village.x, village.y)
        rendererRef.current?.snapCamera()
      }
    }
  }

  const resetMissionUi = () => {
    exploredAtStart.current = simRef.current.getState().tiles.filter((tile) => tile.explored).length
    guideTilesRef.current = []
    setGuideDismissed(false)
    setGuideCollapsed(false)
    setShowBriefing(true)
    setDeltas({ emu: 0, timber: 0, food: 0, biodiversity: 0, trust: 0 })
  }

  return (
    <div className="game-shell" onPointerDown={() => audioRef.current.unlock()}>
      <canvas ref={canvasRef} className="game-canvas" />
      {!ready && !webglError && <div className="boot-card">{t('game.loading')}</div>}
      {webglError && <div className="boot-card">{t('game.webgl')}</div>}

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
            <div className="pill" key={pill.key} title={`${t(pill.key)} · ${t('hud.perCycle')}`}>
              <span className={`ico ${pill.icon}`} />
              <span className="pill-copy">
                <small>{t(pill.key)}</small>
                <b>{pill.value}</b>
              </span>
              <em className={pill.delta > 0 ? 'up' : pill.delta < 0 ? 'down' : ''}>{formatDelta(pill.delta)}</em>
            </div>
          ))}
          <div className="pill" title={`${t('hud.trust')} · ${t('hud.perCycle')}`}>
            <span className="ico trust" />
            <span className="pill-copy">
              <small>{t('hud.trust')}</small>
              <b>{Math.round(hud.sim.village.trust)}</b>
            </span>
            <em className={deltas.trust > 0 ? 'up' : deltas.trust < 0 ? 'down' : ''}>{formatDelta(deltas.trust)}</em>
          </div>
        </div>
        <div className="agent-row">
          {hud.sim.agents.map((agent) => {
            const busy = agent.tasks.length > 0
            return (
              <button
                key={agent.id}
                className={`agent-chip ${agent.role} ${hud.selectedAgentId === agent.id ? 'on' : ''}`}
                title={`${t(`agent.${agent.role}` as MessageKey)} — ${t(`agent.${agent.role}.skills` as MessageKey)}`}
                onClick={() => selectAgent(agent.id)}
              >
                <span className="portrait">
                  <AgentPortrait role={agent.role} />
                </span>
                <span className="agent-copy">
                  <strong>{t(`agent.${agent.role}` as MessageKey)}</strong>
                  <small>
                    <i className={busy ? 'busy' : 'idle'} />
                    {busy ? t('agent.working') : t('agent.idle')}
                  </small>
                </span>
              </button>
            )
          })}
        </div>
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
          <button onClick={() => setHud((p) => ({ ...p, showAudio: !p.showAudio, showSettings: false }))}>♪</button>
          <button onClick={() => setHud((p) => ({ ...p, showSettings: !p.showSettings, showAudio: false }))}>⚙</button>
        </div>
      </header>

      <nav className="tool-rail glass">
        <button className={hud.overlay === 'default' ? 'on' : ''} title={t('overlay.default')} onClick={() => { uiRef.current.overlay = 'default'; pushHud() }}><span>◎</span><small>{t('overlay.default.short')}</small></button>
        <button className={hud.overlay === 'ecology' ? 'on' : ''} title={t('overlay.ecology')} onClick={() => { uiRef.current.overlay = 'ecology'; pushHud() }}><span>❧</span><small>{t('overlay.ecology.short')}</small></button>
        <button className={hud.overlay === 'resources' ? 'on' : ''} title={t('overlay.resources')} onClick={() => { uiRef.current.overlay = 'resources'; pushHud() }}><span>▣</span><small>{t('overlay.resources.short')}</small></button>
        <button className={hud.tool === 'build' ? 'on' : ''} title={t('tool.build')} onClick={() => { uiRef.current.tool = 'build'; uiRef.current.selectedAgentId = 'builder-1'; pushHud() }}><span>⌂</span><small>{t('tool.build.short')}</small></button>
        <button className={hud.tool === 'forest' ? 'on' : ''} title={t('tool.forest')} onClick={() => { uiRef.current.tool = 'forest'; uiRef.current.selectedAgentId = 'scout-1'; pushHud() }}><span>♣</span><small>{t('tool.forest.short')}</small></button>
        <button className={hud.tool === 'explore' ? 'on' : ''} title={t('tool.explore')} onClick={() => { uiRef.current.tool = 'explore'; uiRef.current.selectedAgentId = 'scout-1'; pushHud() }}><span>◉</span><small>{t('tool.explore.short')}</small></button>
      </nav>

      {hud.tool === 'build' && (
        <div className="build-bar glass">
          {(['logging_camp', 'eco_lodge', 'ranger_station', 'road'] as BuildingKind[]).map((kind) => (
            <button
              key={kind}
              className={hud.buildKind === kind ? 'on' : ''}
              onClick={() => {
                uiRef.current.buildKind = kind
                pushHud()
              }}
            >
              <strong>{t(`build.${kind}` as MessageKey)}</strong>
              <span>{t('build.cost', { emu: BUILD_COST[kind as keyof typeof BUILD_COST].emu, timber: BUILD_COST[kind as keyof typeof BUILD_COST].timber })}</span>
              <span>{t('build.upkeep', { n: UPKEEP[kind] })}</span>
              <small>{t(`build.effect.${kind}` as MessageKey)}</small>
            </button>
          ))}
          <small className="build-hint">{t('build.hint')}</small>
        </div>
      )}

      <aside className="mission-card glass">
        <div className="mission-head">
          <h2>{t('mission.title')}</h2>
          <button className="brief-reopen" onClick={() => setShowBriefing(true)} title={t('briefing.reopen')}>{t('briefing.reopen')}</button>
        </div>
        <p>{t('mission.body')}</p>
        <MissionBar label={t('mission.emu', { n: mission.emu })} now={hud.sim.emu} goal={mission.emu} text={t('mission.progress', { now: hud.sim.emu, goal: mission.emu })} />
        <MissionBar label={t('mission.bio', { n: mission.biodiversity })} now={hud.sim.biodiversity} goal={mission.biodiversity} text={t('mission.progress', { now: hud.sim.biodiversity, goal: mission.biodiversity })} />
        <MissionBar label={t('mission.trust', { n: mission.trust })} now={Math.round(hud.sim.village.trust)} goal={mission.trust} text={t('mission.progress', { now: Math.round(hud.sim.village.trust), goal: mission.trust })} />
        <p className={hud.sim.sanctuaryFound ? 'done' : ''}>{t('mission.sanctuary')} · {hud.sim.sanctuaryFound ? '1 / 1' : '0 / 1'}</p>
      </aside>

      {!guideDismissed && !guideDone && (
        <aside className={`guide-card glass ${guideCollapsed ? 'collapsed' : ''}`}>
          <div className="mission-head">
            <h2>{t('guide.title')}</h2>
            <button onClick={() => setGuideCollapsed((v) => !v)}>{guideCollapsed ? t('guide.expand') : t('guide.collapse')}</button>
          </div>
          {!guideCollapsed && (
            <ol>
              {(['guide.step1', 'guide.step2', 'guide.step3'] as const).map((key, index) => (
                <li key={key} className={guideSteps[index] ? 'done' : ''}>
                  <button onClick={() => runGuideStep(index)}>{t(key)}</button>
                </li>
              ))}
            </ol>
          )}
        </aside>
      )}

      {selectedAgent && (
        <aside className="agent-card glass">
          <h3>{t('panel.agent')}: {t(`agent.${selectedAgent.role}` as MessageKey)}</h3>
          <p>{t(`agent.${selectedAgent.role}.skills` as MessageKey)}</p>
          <p className="muted">{t(`agent.${selectedAgent.role}.blurb` as MessageKey)}</p>
          <p>{selectedAgent.tasks.length > 0 ? t('agent.working') : t('agent.idle')}</p>
          <p>{t('hud.upkeep')}: {selectedAgent.upkeep} EMU</p>
          <p>{t('hud.queue')}: {selectedAgent.tasks.map((task) => t(`task.${task.kind}` as MessageKey)).join(' → ') || '—'}</p>
          <p>{t('hud.eta')}: {simRef.current.etaTicks(selectedAgent.id)} {t('hud.ticks')}</p>
          {selectedAgent.progressMax > 0 && (
            <div className="bar"><span style={{ width: `${Math.round((selectedAgent.progress / selectedAgent.progressMax) * 100)}%` }} /></div>
          )}
          <button onClick={() => { simRef.current.cancelTasks(selectedAgent.id); pushHud() }}>{t('hud.cancel')}</button>
        </aside>
      )}

      {(selectedTile || selectedBuilding) && (
        <aside className="tile-card glass">
          <h3>{t('panel.tile')}</h3>
          {selectedTile && (
            <div className="inspect">
              <p>{selectedTile.explored ? t(`tile.${selectedTile.kind}` as MessageKey) : t('tile.fog')}</p>
              <p>{t('tile.health')}: {Math.round(selectedTile.forestHealth)}</p>
              <p>{t('hud.biodiversity')}: {Math.round(selectedTile.biodiversity)}</p>
              <p>{t('tile.pollution')}: {Math.round(selectedTile.pollution)}</p>
              <p>{t('tile.timber')}: {selectedTile.timber}/{selectedTile.timberMax}</p>
              {selectedTile.discovered && selectedTile.hiddenSite && <p>{t(`site.${selectedTile.hiddenSite}` as MessageKey)}</p>}
            </div>
          )}
          {selectedBuilding && selectedBuilding.kind !== 'hq' && selectedBuilding.kind !== 'village' && selectedBuilding.kind !== 'road' && (
            <div>
              <h3>{t(`build.${selectedBuilding.kind}` as MessageKey)}</h3>
              <p>{selectedBuilding.stalled ? t('hud.stalled') : selectedBuilding.active ? t('hud.active') : t('hud.idle')}</p>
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
              <p>{t('village.labor')}: {hud.sim.village.laborUsed}/{hud.sim.village.labor}</p>
              <p>{t('village.prosperity')}: {Math.round(hud.sim.village.prosperity)}</p>
              <p>{t('hud.trust')}: {Math.round(hud.sim.village.trust)}</p>
              <p className="muted">{t('flow.hint')}</p>
            </div>
          )}
        </aside>
      )}

      {latestAlert && (
        <div className="alert-card glass">
          {t(`alert.${latestAlert.kind}` as MessageKey)}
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
            </button>
          ))}
        </div>
      )}

      {hud.sim.crisis && (
        <div className="modal">
          <div className="modal-card glass">
            <h2>{t(`crisis.${hud.sim.crisis.kind}` as MessageKey)}</h2>
            <p>{t(`crisis.${hud.sim.crisis.kind}.body` as MessageKey)}</p>
            {(['social', 'intervene', 'compromise'] as CrisisChoice[]).map((choice) => (
              <button
                key={choice}
                className="choice"
                onClick={() => {
                  const result = simRef.current.resolveCrisis(choice)
                  if (!result.ok) toast(result.reason as MessageKey)
                  else audioRef.current.play('trust')
                  pushHud()
                }}
              >
                <strong>{t(`crisis.${choice}` as MessageKey)}</strong>
                <span>{t(`crisis.${choice}.body` as MessageKey)}</span>
              </button>
            ))}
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
              <button className="primary" onClick={beginMission}>{t('briefing.start')}</button>
              <button onClick={beginMission}>{t('briefing.skip')}</button>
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
        <div className="popover glass settings">
          <button onClick={() => { saveLocal(simRef.current.snapshot()); toast('hud.saved') }}>{t('hud.save')}</button>
          <div className="size-row">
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
          <button onClick={() => setHud((p) => ({ ...p, showHelp: true, showSettings: false }))}>{t('hud.help')}</button>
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

      <Minimap
        state={hud.sim}
        view={cameraView}
        label={t('hud.minimap')}
        collapsed={minimapCollapsed}
        onToggle={() => setMinimapCollapsed((v) => !v)}
        onJump={(x, y) => rendererRef.current?.jumpToTile(x, y)}
      />

      {hud.toast && <div className="toast glass">{hud.toast}</div>}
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
