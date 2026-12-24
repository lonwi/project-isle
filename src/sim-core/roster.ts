import type { AgentRole, RosterEntry, SkillId } from './types.ts'

export interface CatalogAgent {
  catalogId: string
  name: string
  role: AgentRole
  skills: SkillId[]
  startHired: boolean
  startId?: string
}

export const AGENT_CATALOG: CatalogAgent[] = [
  {
    catalogId: 'rick-groves',
    name: 'Rick Groves',
    role: 'scout',
    skills: ['exploration', 'flora'],
    startHired: true,
    startId: 'scout-1',
  },
  {
    catalogId: 'bob-moon',
    name: 'Bob Moon',
    role: 'builder',
    skills: ['industrial', 'construction'],
    startHired: true,
    startId: 'builder-1',
  },
  {
    catalogId: 'billy-tell',
    name: 'Billy Tell',
    role: 'envoy',
    skills: ['negotiation', 'localCulture'],
    startHired: true,
    startId: 'envoy-1',
  },
  {
    catalogId: 'karen-krelin',
    name: 'Karen Krelin',
    role: 'scout',
    skills: ['flora', 'exploration'],
    startHired: false,
  },
  {
    catalogId: 'marty-henson',
    name: 'Marty Henson',
    role: 'builder',
    skills: ['construction'],
    startHired: false,
  },
  {
    catalogId: 'emma-herby',
    name: 'Emma Herby',
    role: 'envoy',
    skills: ['localEcology'],
    startHired: false,
  },
  {
    catalogId: 'dee-jarvis',
    name: 'Dee Jarvis',
    role: 'envoy',
    skills: ['negotiation', 'employment'],
    startHired: false,
  },
  {
    catalogId: 'ian-banwell',
    name: 'Ian Banwell',
    role: 'builder',
    skills: ['employment', 'construction'],
    startHired: false,
  },
  {
    catalogId: 'doug-hammer',
    name: 'Doug Hammer',
    role: 'builder',
    skills: ['industrial', 'flora'],
    startHired: false,
  },
  {
    catalogId: 'iain-mcneil',
    name: 'Iain McNeil',
    role: 'envoy',
    skills: ['localEcology', 'fauna'],
    startHired: false,
  },
]

export function skillMap(skills: SkillId[], rating = 50): Partial<Record<SkillId, number>> {
  const out: Partial<Record<SkillId, number>> = {}
  for (const skill of skills) out[skill] = rating
  return out
}

export function startingRoster(): RosterEntry[] {
  return AGENT_CATALOG.map((agent) => ({
    catalogId: agent.catalogId,
    name: agent.name,
    role: agent.role,
    skills: skillMap(agent.skills),
    hired: agent.startHired,
  }))
}

export function catalogById(catalogId: string): CatalogAgent | undefined {
  return AGENT_CATALOG.find((agent) => agent.catalogId === catalogId)
}

export function wageFor(skills: Partial<Record<SkillId, number>>): number {
  const ratings = Object.values(skills)
  const avg = ratings.length ? ratings.reduce((sum, value) => sum + value, 0) / ratings.length : 50
  return Math.max(3, Math.round(3 + ratings.length + avg / 40))
}

export function hasSkill(skills: Partial<Record<SkillId, number>> | undefined, skill: SkillId): boolean {
  return (skills?.[skill] ?? 0) > 0
}
