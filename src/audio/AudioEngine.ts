export type AudioBus = 'ambient' | 'sfx' | 'alerts'

export interface AudioSettings {
  ambient: number
  sfx: number
  alerts: number
  muteAmbient: boolean
  muteSfx: boolean
  muteAlerts: boolean
}

const DEFAULTS: AudioSettings = {
  ambient: 0.28,
  sfx: 0.55,
  alerts: 0.6,
  muteAmbient: false,
  muteSfx: false,
  muteAlerts: false,
}

export class AudioEngine {
  private ctx: AudioContext | null = null
  private ambientGain: GainNode | null = null
  private sfxGain: GainNode | null = null
  private alertGain: GainNode | null = null
  private ambientStarted = false
  private birdTimer = 0
  settings: AudioSettings = { ...DEFAULTS }

  unlock(): void {
    if (!this.ctx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      this.ctx = new Ctx()
      this.ambientGain = this.ctx.createGain()
      this.sfxGain = this.ctx.createGain()
      this.alertGain = this.ctx.createGain()
      this.ambientGain.connect(this.ctx.destination)
      this.sfxGain.connect(this.ctx.destination)
      this.alertGain.connect(this.ctx.destination)
      this.apply()
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume()
    if (!this.ambientStarted) this.startAmbient()
  }

  setSettings(next: AudioSettings): void {
    this.settings = next
    this.apply()
  }

  tick(dt: number): void {
    if (!this.ctx || !this.ambientStarted) return
    this.birdTimer -= dt
    if (this.birdTimer <= 0) {
      this.birdTimer = 2.4 + Math.random() * 4.5
      if (!this.settings.muteAmbient) this.chirp()
    }
  }

  play(kind: 'dispatch' | 'discover' | 'build' | 'trust' | 'crisis' | 'click' | 'pause'): void {
    if (!this.ctx) return
    const alertish = kind === 'crisis'
    if (alertish && this.settings.muteAlerts) return
    if (!alertish && this.settings.muteSfx) return
    const dest = alertish ? this.alertGain : this.sfxGain
    if (!dest) return
    if (kind === 'dispatch') this.chime(dest, [523, 659, 784], 0.09)
    else if (kind === 'discover') this.chime(dest, [392, 523, 659, 784], 0.12)
    else if (kind === 'build') this.chime(dest, [330, 415, 494], 0.1)
    else if (kind === 'trust') this.chime(dest, [440, 554, 659], 0.11)
    else if (kind === 'crisis') this.chime(dest, [196, 185, 165], 0.16)
    else if (kind === 'pause') this.blip(dest, 240, 0.06)
    else this.blip(dest, 520, 0.04)
  }

  private apply(): void {
    if (!this.ambientGain || !this.sfxGain || !this.alertGain) return
    this.ambientGain.gain.value = this.settings.muteAmbient ? 0 : this.settings.ambient
    this.sfxGain.gain.value = this.settings.muteSfx ? 0 : this.settings.sfx
    this.alertGain.gain.value = this.settings.muteAlerts ? 0 : this.settings.alerts
  }

  private startAmbient(): void {
    if (!this.ctx || !this.ambientGain) return
    this.ambientStarted = true
    const buffer = this.ctx.createBuffer(1, this.ctx.sampleRate * 2, this.ctx.sampleRate)
    const data = buffer.getChannelData(0)
    let last = 0
    for (let i = 0; i < data.length; i++) {
      const white = Math.random() * 2 - 1
      last = (last + 0.02 * white) / 1.02
      data[i] = last * 3.2
    }
    const src = this.ctx.createBufferSource()
    src.buffer = buffer
    src.loop = true
    const filter = this.ctx.createBiquadFilter()
    filter.type = 'lowpass'
    filter.frequency.value = 680
    const lfo = this.ctx.createOscillator()
    const lfoGain = this.ctx.createGain()
    lfo.frequency.value = 0.07
    lfoGain.gain.value = 180
    lfo.connect(lfoGain)
    lfoGain.connect(filter.frequency)
    src.connect(filter)
    filter.connect(this.ambientGain)
    src.start()
    lfo.start()

    const ocean = this.ctx.createBufferSource()
    ocean.buffer = buffer
    ocean.loop = true
    const oceanFilter = this.ctx.createBiquadFilter()
    oceanFilter.type = 'bandpass'
    oceanFilter.frequency.value = 420
    oceanFilter.Q.value = 0.7
    const oceanGain = this.ctx.createGain()
    oceanGain.gain.value = 0.35
    ocean.connect(oceanFilter)
    oceanFilter.connect(oceanGain)
    oceanGain.connect(this.ambientGain)
    ocean.start()
  }

  private chirp(): void {
    if (!this.ctx || !this.ambientGain) return
    const osc = this.ctx.createOscillator()
    const gain = this.ctx.createGain()
    osc.type = 'sine'
    const now = this.ctx.currentTime
    const base = 1400 + Math.random() * 900
    osc.frequency.setValueAtTime(base, now)
    osc.frequency.exponentialRampToValueAtTime(base * 1.25, now + 0.08)
    osc.frequency.exponentialRampToValueAtTime(base * 0.9, now + 0.16)
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(0.05, now + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18)
    osc.connect(gain)
    gain.connect(this.ambientGain)
    osc.start(now)
    osc.stop(now + 0.2)
  }

  private chime(dest: GainNode, notes: number[], step: number): void {
    if (!this.ctx) return
    notes.forEach((freq, i) => {
      const osc = this.ctx!.createOscillator()
      const gain = this.ctx!.createGain()
      osc.type = 'triangle'
      osc.frequency.value = freq
      const t = this.ctx!.currentTime + i * step
      gain.gain.setValueAtTime(0.0001, t)
      gain.gain.exponentialRampToValueAtTime(0.18, t + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.28)
      osc.connect(gain)
      gain.connect(dest)
      osc.start(t)
      osc.stop(t + 0.3)
    })
  }

  private blip(dest: GainNode, freq: number, dur: number): void {
    if (!this.ctx) return
    const osc = this.ctx.createOscillator()
    const gain = this.ctx.createGain()
    osc.type = 'square'
    osc.frequency.value = freq
    const t = this.ctx.currentTime
    gain.gain.setValueAtTime(0.08, t)
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    osc.connect(gain)
    gain.connect(dest)
    osc.start(t)
    osc.stop(t + dur + 0.02)
  }
}
