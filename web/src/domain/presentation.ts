import type { CardDefinition } from './cards.ts'
import type { Deck } from './decks.ts'
import type { MatchRecord } from './matches.ts'

/** Broad card family used for colour coding. The type line is always printed too, so colour is never the only cue. */
export type CardKind = 'monster' | 'effect' | 'spell' | 'trap' | 'extra'

export function cardKind(card: Pick<CardDefinition, 'type'>): CardKind {
  if (card.type.includes('Spell')) return 'spell'
  if (card.type.includes('Trap')) return 'trap'
  if (/Fusion|Synchro|XYZ|Link/i.test(card.type)) return 'extra'
  if (card.type.includes('Normal')) return 'monster'
  return 'effect'
}

export function isMonsterCard(card: Pick<CardDefinition, 'type'>): boolean {
  const kind = cardKind(card)
  return kind === 'monster' || kind === 'effect' || kind === 'extra'
}

/** "Level 4", "Rank 4" or "Link 2", or null for cards without a level. */
export function levelLabel(card: Pick<CardDefinition, 'type' | 'level'>): string | null {
  if (card.level === undefined) return null
  if (card.type.includes('XYZ')) return `Rank ${card.level}`
  if (card.type.includes('Link')) return `Link ${card.level}`
  return `Level ${card.level}`
}

export type CardSortKey = 'database' | 'name' | 'name-desc' | 'attack' | 'defense' | 'level'

export const CARD_SORT_OPTIONS: readonly { key: CardSortKey; label: string }[] = [
  { key: 'database', label: 'Database order' },
  { key: 'name', label: 'Name, A to Z' },
  { key: 'name-desc', label: 'Name, Z to A' },
  { key: 'attack', label: 'ATK, highest first' },
  { key: 'defense', label: 'DEF, highest first' },
  { key: 'level', label: 'Level, highest first' },
]

/** Sorted copy of a card list. Cards without the sorted stat (Spells, Traps) go last; ties keep their order. */
export function sortCards(cards: readonly CardDefinition[], key: CardSortKey): CardDefinition[] {
  if (key === 'database') return [...cards]
  if (key === 'name' || key === 'name-desc') {
    const direction = key === 'name' ? 1 : -1
    return [...cards].sort((first, second) => direction * first.name.localeCompare(second.name))
  }
  const field = key === 'attack' ? 'attack' : key === 'defense' ? 'defense' : 'level'
  return [...cards].sort((first, second) => (second[field] ?? -1) - (first[field] ?? -1))
}

/** Lower-case attribute used to tint card emblems, e.g. "dark". */
export function attributeKey(card: Pick<CardDefinition, 'attribute'>): string | undefined {
  return card.attribute?.toLowerCase()
}

/** The card's own page on YGOPRODeck, where its official picture is shown (passcode URL checked 2026-12-21). */
export function officialCardUrl(card: Pick<CardDefinition, 'id'>): string {
  return `https://ygoprodeck.com/card/?search=${card.id}`
}

const KIND_LABEL: Record<CardKind, string> = {
  monster: 'Normal Monster',
  effect: 'Effect Monster',
  spell: 'Spell',
  trap: 'Trap',
  extra: 'Extra Deck',
}

export function kindLabel(card: Pick<CardDefinition, 'type'>): string {
  return KIND_LABEL[cardKind(card)]
}

export interface DeckCardGroup {
  card: CardDefinition
  count: number
  /** Index of the last copy in the section, so removing one copy keeps the order of the rest. */
  lastIndex: number
}

/** Collapses a deck section into one row per card, in the order each card first appears. */
export function groupDeckSection(cards: readonly CardDefinition[]): DeckCardGroup[] {
  const groups = new Map<number, DeckCardGroup>()
  cards.forEach((card, index) => {
    const existing = groups.get(card.id)
    if (existing) {
      existing.count += 1
      existing.lastIndex = index
    } else {
      groups.set(card.id, { card, count: 1, lastIndex: index })
    }
  })
  return [...groups.values()]
}

export interface MatchSummary {
  played: number
  wins: number
  losses: number
  draws: number
  /** Whole-number win rate, or null before any match is recorded. */
  winRate: number | null
  /** Current streak from the most recent match, e.g. { outcome: 'win', length: 3 }. */
  streak: { outcome: MatchRecord['outcome']; length: number } | null
}

/** Summarises recorded matches only. Returns zeros, never invented numbers, when there is no history. */
export function summarizeMatches(matches: readonly MatchRecord[]): MatchSummary {
  const ordered = [...matches].sort((first, second) => second.completedAt - first.completedAt)
  const wins = ordered.filter((match) => match.outcome === 'win').length
  const losses = ordered.filter((match) => match.outcome === 'loss').length
  const draws = ordered.filter((match) => match.outcome === 'draw').length
  let streak: MatchSummary['streak'] = null
  if (ordered.length > 0) {
    const outcome = ordered[0].outcome
    let length = 0
    while (length < ordered.length && ordered[length].outcome === outcome) length += 1
    streak = { outcome, length }
  }
  return {
    played: ordered.length,
    wins,
    losses,
    draws,
    winRate: ordered.length === 0 ? null : Math.round((wins / ordered.length) * 100),
    streak,
  }
}

/** Most recently edited decks first. */
export function recentDecks(decks: readonly Deck[], limit = 3): Deck[] {
  return [...decks].sort((first, second) => second.updatedAt - first.updatedAt).slice(0, limit)
}

export interface CardFilterState {
  type: string
  attribute: string
  level: string
  race: string
  archetype: string
}

/** Number of filters beyond the card name that narrow a search. */
export function countActiveFilters(filters: CardFilterState): number {
  return [filters.type, filters.attribute, filters.level, filters.race, filters.archetype.trim()]
    .filter((value) => value !== '').length
}

/** Short relative time such as "just now", "5 min ago" or "3 days ago". */
export function formatRelativeTime(timestamp: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000))
  if (seconds < 45) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`
  return new Date(timestamp).toLocaleDateString()
}
