import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { GAME_CONFIG, type Locale } from '../config.ts'
import { AudioEngine, type AudioSettings } from '../audio/AudioEngine.ts'
import { readStoredLocale, storeLocale, translate, type MessageKey } from '../i18n/index.ts'
import { exportSave, importSave, loadLocal, saveLocal } from '../persist/storage.ts'
import { GameRenderer } from '../render/GameRenderer.ts'
import {
  Simulation,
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
  const simRef = useRef(new Simulation(GAME_CONFIG.startingSeed))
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
            },
            dt,
          )
          hudClock.current += dt * 1000
          if (hudClock.current >= GAME_CONFIG.hudIntervalMs) {
            hudClock.current = 0
            setHud((prev) => ({ ...prev, sim: sim.snapshot() }))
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
    if (eligible.actions.length === 1) {
      const result = sim.dispatch({ agentId: agent.id, kind: eligible.actions[0], x, y })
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
      { key: 'hud.biodiversity' as const, value: hud.sim.biodiversity, icon: 'leaf' },
      { key: 'hud.timber' as const, value: hud.sim.timber, icon: 'wood' },
      { key: 'hud.food' as const, value: Math.round(hud.sim.village.food), icon: 'drop' },
      { key: 'hud.emu' as const, value: hud.sim.emu, icon: 'coin' },
    ],
    [hud.sim],
  )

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
            <div className="pill" key={pill.key} title={t(pill.key)}>
              <span className={`ico ${pill.icon}`} />
              <b>{pill.value}</b>
            </div>
          ))}
          <div className="pill" title={t('hud.trust')}>
            <span className="ico trust" />
            <b>{Math.round(hud.sim.village.trust)}</b>
          </div>
        </div>
        <div className="agent-row">
          {hud.sim.agents.map((agent) => (
            <button
              key={agent.id}
              className={`portrait ${agent.role} ${hud.selectedAgentId === agent.id ? 'on' : ''}`}
              title={`${t(`agent.${agent.role}` as MessageKey)} — ${t(`agent.${agent.role}.skills` as MessageKey)}`}
              onClick={() => selectAgent(agent.id)}
            >
              <span />
            </button>
          ))}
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
        <button className={hud.overlay === 'default' ? 'on' : ''} title={t('overlay.default')} onClick={() => { uiRef.current.overlay = 'default'; pushHud() }}>◎</button>
        <button className={hud.overlay === 'ecology' ? 'on' : ''} title={t('overlay.ecology')} onClick={() => { uiRef.current.overlay = 'ecology'; pushHud() }}>❧</button>
        <button className={hud.overlay === 'resources' ? 'on' : ''} title={t('overlay.resources')} onClick={() => { uiRef.current.overlay = 'resources'; pushHud() }}>▣</button>
        <button className={hud.tool === 'build' ? 'on' : ''} title={t('tool.build')} onClick={() => { uiRef.current.tool = 'build'; uiRef.current.selectedAgentId = 'builder-1'; pushHud() }}>⌂</button>
        <button className={hud.tool === 'forest' ? 'on' : ''} title={t('tool.forest')} onClick={() => { uiRef.current.tool = 'forest'; uiRef.current.selectedAgentId = 'scout-1'; pushHud() }}>♣</button>
        <button className={hud.tool === 'explore' ? 'on' : ''} title={t('tool.explore')} onClick={() => { uiRef.current.tool = 'explore'; uiRef.current.selectedAgentId = 'scout-1'; pushHud() }}>◉</button>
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
              {t(`build.${kind}` as MessageKey)}
            </button>
          ))}
          <small>{t('build.hint')}</small>
        </div>
      )}

      <aside className="mission-card glass">
        <h2>{t('mission.title')}</h2>
        <p>{t('mission.body')}</p>
        <ul>
          <li className={hud.sim.emu >= mission.emu ? 'done' : ''}>{t('mission.emu', { n: mission.emu })} · {hud.sim.emu}</li>
          <li className={hud.sim.biodiversity >= mission.biodiversity ? 'done' : ''}>{t('mission.bio', { n: mission.biodiversity })} · {hud.sim.biodiversity}</li>
          <li className={hud.sim.village.trust >= mission.trust ? 'done' : ''}>{t('mission.trust', { n: mission.trust })} · {Math.round(hud.sim.village.trust)}</li>
        </ul>
        <p className="or">{t('mission.or')}</p>
        <p className={hud.sim.sanctuaryFound ? 'done' : ''}>{t('mission.sanctuary')}</p>
      </aside>

      <aside className="side-card glass">
        {selectedAgent && (
          <div>
            <h3>{t(`agent.${selectedAgent.role}` as MessageKey)}</h3>
            <p>{t(`agent.${selectedAgent.role}.skills` as MessageKey)}</p>
            <p className="muted">{t(`agent.${selectedAgent.role}.blurb` as MessageKey)}</p>
            <p>{t('hud.upkeep')}: {selectedAgent.upkeep} EMU</p>
            <p>{t('hud.queue')}: {selectedAgent.tasks.map((task) => t(`task.${task.kind}` as MessageKey)).join(' → ') || '—'}</p>
            <p>{t('hud.eta')}: {simRef.current.etaTicks(selectedAgent.id)} {t('hud.ticks')}</p>
            {selectedAgent.progressMax > 0 && (
              <div className="bar"><span style={{ width: `${Math.round((selectedAgent.progress / selectedAgent.progressMax) * 100)}%` }} /></div>
            )}
            <button onClick={() => { simRef.current.cancelTasks(selectedAgent.id); pushHud() }}>{t('hud.cancel')}</button>
          </div>
        )}
        {selectedTile && (
          <div className="inspect">
            <h3>{t('hud.inspect')}</h3>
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
          <button onClick={() => {
            try {
              const loaded = loadLocal()
              if (!loaded) return toast('hud.noSave')
              simRef.current = Simulation.fromState(loaded)
              toast('hud.loaded')
              pushHud()
            } catch {
              toast('hud.noSave')
            }
          }}>{t('hud.load')}</button>
          <button onClick={() => { exportSave(simRef.current.snapshot()); toast('hud.exported') }}>{t('hud.export')}</button>
          <button onClick={() => fileRef.current?.click()}>{t('hud.import')}</button>
          <button onClick={() => {
            if (!window.confirm(t('hud.confirmNew'))) return
            simRef.current = new Simulation(Date.now() % 100000)
            pushHud()
          }}>{t('hud.newIsland')}</button>
          <button onClick={() => { simRef.current = new Simulation(GAME_CONFIG.startingSeed); pushHud() }}>{t('hud.reset')}</button>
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
            toast('hud.imported')
            pushHud()
          } catch {
            toast('hud.noSave')
          }
          e.target.value = ''
        }}
      />
    </div>
  )
}
