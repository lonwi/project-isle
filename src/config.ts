/** Working title and tunable slice constants. Change the title here or via i18n. */
export const GAME_CONFIG = {
  workingTitle: 'Selva Accord',
  titleKey: 'game.title' as const,
  defaultLocale: 'pl' as const,
  saveKey: 'selva-accord-save-v1',
  localeKey: 'selva-accord-locale',
  audioKey: 'selva-accord-audio',
  mapWidth: 48,
  mapHeight: 48,
  islandSizes: {
    small: 32,
    medium: 48,
    large: 64,
  },
  tickMs: 100,
  cycleTicks: 40,
  maxQueue: 3,
  maxDpr: 2,
  hudIntervalMs: 160,
  startingSeed: 1995,
  mission: {
    emu: 680,
    biodiversity: 78,
    trust: 68,
  },
} as const

export type Locale = 'pl' | 'en'
