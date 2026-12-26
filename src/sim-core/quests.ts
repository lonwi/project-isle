import type { PoiKind, PoiQuest } from './types.ts'

export const QUEST_GOAL: Record<PoiKind, number> = {
  waterfall: 12,
  bat_cave: 1,
  turtle_beach: 10,
  coral_reef: 10,
  bauxite_pit: 1,
  botanical_outpost: 1,
  terrace_shrine: 1,
  hot_springs: 10,
  fishing_bank: 8,
}

export function questFor(kind: PoiKind, poiId: string): PoiQuest {
  return {
    id: `quest-${kind}`,
    poiId,
    kind,
    progress: 0,
    goal: QUEST_GOAL[kind],
    done: false,
  }
}

export function unlockQuest(quests: PoiQuest[], kind: PoiKind, poiId: string): PoiQuest[] {
  if (quests.some((quest) => quest.poiId === poiId || quest.kind === kind)) return quests
  return [...quests, questFor(kind, poiId)]
}
