import { GAME_CONFIG, type Locale } from '../config.ts'
import { en } from './en.ts'
import { pl, type MessageKey } from './pl.ts'

const TABLES = { pl, en }

export type { Locale, MessageKey }

export function isLocale(value: string | null): value is Locale {
  return value === 'pl' || value === 'en'
}

export function translate(locale: Locale, key: MessageKey, vars?: Record<string, string | number>): string {
  const table = TABLES[locale] ?? TABLES[GAME_CONFIG.defaultLocale]
  let text = table[key] ?? pl[key] ?? key
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.replaceAll(`{${name}}`, String(value))
    }
  }
  return text
}

export function readStoredLocale(): Locale {
  try {
    const stored = localStorage.getItem(GAME_CONFIG.localeKey)
    if (isLocale(stored)) return stored
  } catch {
    /* private mode */
  }
  return GAME_CONFIG.defaultLocale
}

export function storeLocale(locale: Locale): void {
  try {
    localStorage.setItem(GAME_CONFIG.localeKey, locale)
  } catch {
    /* ignore */
  }
}
