import { assetUrl } from '../assetUrl.ts'

export const AGENT_ART_IDS = [
  'rick-groves',
  'bob-moon',
  'billy-tell',
  'karen-krelin',
  'marty-henson',
  'emma-herby',
  'dee-jarvis',
  'ian-banwell',
  'doug-hammer',
  'iain-mcneil',
] as const

export type AgentArtId = (typeof AGENT_ART_IDS)[number]

export type AgentMood = 'idle' | 'moving' | 'working'

const ART_SET = new Set<string>(AGENT_ART_IDS)

export function normalizeAgentId(raw?: string | null): string {
  return (raw ?? '').trim().toLowerCase().replace(/_/g, '-')
}

export function isAgentArtId(raw?: string | null): raw is AgentArtId {
  return ART_SET.has(normalizeAgentId(raw))
}

export function portraitUrl(raw?: string | null): string | null {
  const id = normalizeAgentId(raw)
  return ART_SET.has(id) ? assetUrl(`assets/v05/portraits/${id}.webp`) : null
}

export function miniUrl(raw?: string | null): string | null {
  const id = normalizeAgentId(raw)
  return ART_SET.has(id) ? assetUrl(`assets/v05/minis/${id}.webp`) : null
}

export function agentMood(agent: { moving: boolean; tasks: readonly unknown[] }): AgentMood {
  if (agent.moving) return 'moving'
  if (agent.tasks.length > 0) return 'working'
  return 'idle'
}

export function agentBioKey(raw?: string | null): `agent.bio.${AgentArtId}` | null {
  const id = normalizeAgentId(raw)
  return ART_SET.has(id) ? (`agent.bio.${id}` as `agent.bio.${AgentArtId}`) : null
}
