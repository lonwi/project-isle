import { describe, expect, it } from 'vitest'
import { AGENT_ART_IDS, agentBioKey, agentMood, isAgentArtId, miniUrl, normalizeAgentId, portraitUrl } from './agentArt.ts'

describe('v0.5 agent art mapping', () => {
  it('normalizes catalog ids onto the painted agents', () => {
    expect(normalizeAgentId('Rick_Groves')).toBe('rick-groves')
    expect(normalizeAgentId(' BOB-MOON ')).toBe('bob-moon')
    expect(isAgentArtId('karen_krelin')).toBe(true)
    expect(isAgentArtId('doug-hammer')).toBe(true)
    expect(isAgentArtId('iain-mcneil')).toBe(true)
    expect(AGENT_ART_IDS).toHaveLength(10)
  })

  it('returns portrait and mini urls only for painted agents', () => {
    expect(portraitUrl('ian-banwell')).toBe('/assets/v05/portraits/ian-banwell.webp')
    expect(miniUrl('dee_jarvis')).toBe('/assets/v05/minis/dee-jarvis.webp')
    expect(portraitUrl('iain-mcneil')).toBe('/assets/v05/portraits/iain-mcneil.webp')
    expect(miniUrl('doug-hammer')).toBe('/assets/v05/minis/doug-hammer.webp')
    expect(agentBioKey('emma-herby')).toBe('agent.bio.emma-herby')
    expect(agentBioKey('doug-hammer')).toBe('agent.bio.doug-hammer')
  })

  it('classifies idle, moving, and working moods', () => {
    expect(agentMood({ moving: false, tasks: [] })).toBe('idle')
    expect(agentMood({ moving: true, tasks: [{ kind: 'survey' }] })).toBe('moving')
    expect(agentMood({ moving: false, tasks: [{ kind: 'build' }] })).toBe('working')
  })
})
