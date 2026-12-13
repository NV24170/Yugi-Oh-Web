import {
  isNormalMonster,
  type CardDefinition,
} from './cards.ts'

export type DeckSection = 'main' | 'extra' | 'side'

export interface Deck {
  id: string
  name: string
  main: CardDefinition[]
  extra: CardDefinition[]
  side: CardDefinition[]
  updatedAt: number
}

export interface YdkDeckIds {
  main: number[]
  extra: number[]
  side: number[]
}

export interface DeckStatistics {
  mainCount: number
  extraCount: number
  sideCount: number
  uniqueMainCards: number
  monsters: number
  spells: number
  traps: number
  averageLevel: number | null
  averageAttack: number | null
}

const STORAGE_KEY = 'aegis.decks.v1'

export function getDeckStatistics(deck: Deck): DeckStatistics {
  const monsters = deck.main.filter((card) => card.type.includes('Monster'))
  const spells = deck.main.filter((card) => card.type.includes('Spell'))
  const traps = deck.main.filter((card) => card.type.includes('Trap'))
  const levels = monsters.flatMap((card) =>
    typeof card.level === 'number' ? [card.level] : [],
  )
  const attacks = monsters.flatMap((card) =>
    typeof card.attack === 'number' ? [card.attack] : [],
  )
  const average = (values: number[], decimalPlaces = 0) => {
    if (values.length === 0) return null
    const scale = 10 ** decimalPlaces
    return Math.round(
      values.reduce((total, value) => total + value, 0) / values.length * scale,
    ) / scale
  }

  return {
    mainCount: deck.main.length,
    extraCount: deck.extra.length,
    sideCount: deck.side.length,
    uniqueMainCards: new Set(deck.main.map((card) => card.id)).size,
    monsters: monsters.length,
    spells: spells.length,
    traps: traps.length,
    averageLevel: average(levels, 1),
    averageAttack: average(attacks),
  }
}

export function createEmptyDeck(name = 'Untitled deck'): Deck {
  return {
    id: crypto.randomUUID(),
    name,
    main: [],
    extra: [],
    side: [],
    updatedAt: Date.now(),
  }
}

export function getCardCopyLimit(card: CardDefinition): number {
  if (card.tcgBanStatus === 'Forbidden') return 0
  if (card.tcgBanStatus === 'Limited') return 1
  if (card.tcgBanStatus === 'Semi-Limited') return 2
  return 3
}

export function validateDeck(deck: Deck): string[] {
  const issues: string[] = []
  if (deck.main.length < 40 || deck.main.length > 60) {
    issues.push('Main Deck must contain 40–60 cards.')
  }
  if (deck.extra.length > 15) issues.push('Extra Deck cannot exceed 15 cards.')
  if (deck.side.length > 15) issues.push('Side Deck cannot exceed 15 cards.')

  const counts = new Map<number, number>()
  const cardsById = new Map<number, CardDefinition>()
  for (const card of [...deck.main, ...deck.extra, ...deck.side]) {
    counts.set(card.id, (counts.get(card.id) ?? 0) + 1)
    const existing = cardsById.get(card.id)
    if (!existing || getCardCopyLimit(card) < getCardCopyLimit(existing)) {
      cardsById.set(card.id, card)
    }
  }

  for (const [id, count] of counts) {
    const card = cardsById.get(id)
    if (!card) continue
    const limit = getCardCopyLimit(card)
    if (count > limit && card.tcgBanStatus) {
      const restriction = limit === 0
        ? 'no copies are allowed'
        : `a maximum of ${limit} ${limit === 1 ? 'copy is' : 'copies are'} allowed`
      issues.push(`${card.name} is ${card.tcgBanStatus} on the TCG banlist; ${restriction}.`)
    }
    if (count > 3) {
      issues.push('A card cannot appear more than three times across the whole deck.')
    }
  }
  return issues
}

export function getDuelSupportIssues(deck: Deck): string[] {
  const unsupported = new Map<string, number>()
  for (const card of deck.main) {
    if (!isNormalMonster(card)) {
      unsupported.set(card.type, (unsupported.get(card.type) ?? 0) + 1)
    }
  }

  if (deck.extra.length > 0) unsupported.set('Extra Deck cards', deck.extra.length)
  if (deck.side.length > 0) unsupported.set('Side Deck cards', deck.side.length)

  return [...unsupported].map(([type, count]) => `${count} ${type} card(s) are not supported in this duel mode.`)
}

export function buildStarterDeck(cards: CardDefinition[]): Deck {
  const monsters = cards
    .filter(isNormalMonster)
    .filter((card, index, all) => all.findIndex((other) => other.id === card.id) === index)
    .sort((a, b) => a.name.localeCompare(b.name))

  if (monsters.length < 16) {
    throw new Error('The card database did not return enough Normal Monsters to build a 40-card deck.')
  }

  const main = monsters.slice(0, 12).flatMap((card) => [card, card, card])
  main.push(...monsters.slice(12, 16))
  const deck = createEmptyDeck('Normal Monster Practice')
  deck.main = main
  return deck
}

function isCardDefinition(value: unknown): value is CardDefinition {
  if (!value || typeof value !== 'object') return false
  const card = value as Record<string, unknown>
  return (
    Number.isSafeInteger(card.id) &&
    typeof card.name === 'string' &&
    card.name.length > 0 &&
    typeof card.type === 'string' &&
    typeof card.description === 'string' &&
    (card.attack === undefined || (typeof card.attack === 'number' && Number.isFinite(card.attack))) &&
    (card.defense === undefined || (typeof card.defense === 'number' && Number.isFinite(card.defense))) &&
    (card.level === undefined || (typeof card.level === 'number' && Number.isFinite(card.level))) &&
    (card.race === undefined || typeof card.race === 'string') &&
    (card.attribute === undefined || typeof card.attribute === 'string') &&
    (card.archetype === undefined || typeof card.archetype === 'string') &&
    (card.tcgBanStatus === undefined ||
      card.tcgBanStatus === 'Forbidden' ||
      card.tcgBanStatus === 'Limited' ||
      card.tcgBanStatus === 'Semi-Limited')
  )
}

export function isDeck(value: unknown): value is Deck {
  if (!value || typeof value !== 'object') return false
  const deck = value as Record<string, unknown>
  return (
    typeof deck.id === 'string' &&
    typeof deck.name === 'string' &&
    typeof deck.updatedAt === 'number' &&
    Array.isArray(deck.main) &&
    deck.main.every(isCardDefinition) &&
    Array.isArray(deck.extra) &&
    deck.extra.every(isCardDefinition) &&
    Array.isArray(deck.side) &&
    deck.side.every(isCardDefinition)
  )
}

export function loadDecks(): Deck[] {
  const stored = window.localStorage.getItem(STORAGE_KEY)
  if (stored === null) return []

  try {
    const parsed: unknown = JSON.parse(stored)
    if (!Array.isArray(parsed) || !parsed.every(isDeck)) {
      throw new Error('Saved decks have an invalid format.')
    }
    return parsed
  } catch (error) {
    throw new Error('Could not load saved decks from this browser.', {
      cause: error,
    })
  }
}

export function storeDecks(decks: Deck[]): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(decks))
}

export function parseDeckFile(contents: string): Deck {
  try {
    const parsed: unknown = JSON.parse(contents)
    if (!isDeck(parsed)) throw new Error('File is not a supported Aegis deck export.')
    return { ...parsed, id: crypto.randomUUID(), updatedAt: Date.now() }
  } catch (error) {
    throw new Error('Could not import deck. Select a valid Aegis JSON deck file.', {
      cause: error,
    })
  }
}

export function parseYdkDeckFile(contents: string): YdkDeckIds {
  const sections: YdkDeckIds = { main: [], extra: [], side: [] }
  let currentSection: DeckSection | null = null
  let recognizedSection = false

  try {
    for (const rawLine of contents.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.toLowerCase().startsWith('#created by')) continue
      if (line === '#main') {
        currentSection = 'main'
        recognizedSection = true
        continue
      }
      if (line === '#extra') {
        currentSection = 'extra'
        recognizedSection = true
        continue
      }
      if (line === '!side') {
        currentSection = 'side'
        recognizedSection = true
        continue
      }
      if (line.startsWith('#') || line.startsWith('!')) {
        throw new Error(`Unsupported YDK section marker: ${line}`)
      }
      if (!currentSection || !/^\d+$/.test(line)) {
        throw new Error(`Invalid YDK card entry: ${line}`)
      }
      const id = Number(line)
      if (!Number.isSafeInteger(id) || id < 1) {
        throw new Error(`Invalid YDK card ID: ${line}`)
      }
      sections[currentSection].push(id)
      if (sections.main.length + sections.extra.length + sections.side.length > 90) {
        throw new Error('YDK decks cannot contain more than 90 cards across all sections.')
      }
    }

    if (!recognizedSection) throw new Error('YDK file has no recognized deck sections.')
    return sections
  } catch (error) {
    throw new Error(
      error instanceof Error ? `Could not import YDK deck: ${error.message}` : 'Could not import YDK deck.',
      { cause: error },
    )
  }
}

export function createDeckFromYdkIds(
  ids: YdkDeckIds,
  cards: CardDefinition[],
  name = 'Imported YDK deck',
): Deck {
  const cardsById = new Map(cards.map((card) => [card.id, card]))
  function resolveSection(cardIds: number[]): CardDefinition[] {
    return cardIds.map((id) => {
      const card = cardsById.get(id)
      if (!card) throw new Error(`Card ID ${id} is missing from the resolved YDK card data.`)
      return card
    })
  }

  const deck = createEmptyDeck(name)
  deck.main = resolveSection(ids.main)
  deck.extra = resolveSection(ids.extra)
  deck.side = resolveSection(ids.side)
  return deck
}

export function exportYdkDeck(deck: Deck): string {
  const lines = [
    '#created by Aegis Arena',
    '#main',
    ...deck.main.map((card) => String(card.id)),
    '#extra',
    ...deck.extra.map((card) => String(card.id)),
    '!side',
    ...deck.side.map((card) => String(card.id)),
  ]
  return `${lines.join('\n')}\n`
}
