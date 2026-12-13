import {
  isNormalMonster,
  mapApiCard,
  type ApiCard,
  type CardDefinition,
} from '../src/domain/cards.ts'
import {
  getDuelSupportIssues,
  validateDeck,
  type Deck,
} from '../src/domain/decks.ts'

interface ApiResponse {
  data?: ApiCard[]
  error?: string
}

interface CacheEntry {
  card: CardDefinition
  expiresAt: number
}

const API_URL = 'https://db.ygoprodeck.com/api/v7/cardinfo.php'
const CACHE_DURATION_MS = 6 * 60 * 60 * 1000
const REQUEST_TIMEOUT_MS = 10_000

export class TcgCardCatalog {
  private readonly cache = new Map<number, CacheEntry>()
  private readonly fetcher: typeof fetch
  private readonly now: () => number

  constructor(
    fetcher: typeof fetch = fetch,
    now: () => number = Date.now,
  ) {
    this.fetcher = fetcher
    this.now = now
  }

  async resolveDeck(deck: Deck): Promise<Deck> {
    const issues = [...validateDeck(deck), ...getDuelSupportIssues(deck)]
    if (issues.length > 0) throw new Error(issues.join(' '))

    const now = this.now()
    const ids = [...new Set(deck.main.map((card) => card.id))]
    for (const id of ids) {
      if ((this.cache.get(id)?.expiresAt ?? 0) <= now) this.cache.delete(id)
    }

    const missingIds = ids.filter((id) => !this.cache.has(id))
    if (missingIds.length > 0) await this.loadCards(missingIds)

    const canonicalCards = new Map<number, CardDefinition>()
    for (const id of ids) {
      const card = this.cache.get(id)?.card
      if (!card || !isNormalMonster(card)) {
        throw new Error(`Card ${id} is not a supported TCG Normal Monster.`)
      }
      canonicalCards.set(id, card)
    }

    const main = deck.main.map((card) => {
      const canonical = canonicalCards.get(card.id)
      if (!canonical) throw new Error(`Card ${card.id} was not verified.`)
      return canonical
    })

    const canonicalDeck = { ...deck, main, extra: [], side: [] }
    const canonicalIssues = validateDeck(canonicalDeck)
    if (canonicalIssues.length > 0) throw new Error(canonicalIssues.join(' '))
    return canonicalDeck
  }

  private async loadCards(ids: number[]): Promise<void> {
    const params = new URLSearchParams({
      format: 'tcg',
      id: ids.join(','),
    })
    let response: Response
    try {
      response = await this.fetcher(`${API_URL}?${params.toString()}`, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      throw new Error('The server could not reach the TCG card database to verify this deck.', {
        cause: error,
      })
    }

    let payload: ApiResponse
    try {
      payload = (await response.json()) as ApiResponse
    } catch (error) {
      throw new Error('The TCG card database returned an unreadable response.', { cause: error })
    }
    if (!response.ok) {
      throw new Error(payload.error ?? `TCG card verification failed (${response.status}).`)
    }
    if (!Array.isArray(payload.data)) {
      throw new Error(payload.error ?? 'The TCG card database returned an invalid response.')
    }

    const expectedIds = new Set(ids)
    const loaded = new Map<number, CardDefinition>()
    for (const apiCard of payload.data) {
      const card = mapApiCard(apiCard)
      if (expectedIds.has(card.id)) loaded.set(card.id, card)
    }

    const missing = ids.filter((id) => !loaded.has(id))
    if (missing.length > 0) {
      throw new Error(`The card database could not verify card ID(s): ${missing.join(', ')}.`)
    }

    const expiresAt = this.now() + CACHE_DURATION_MS
    for (const [id, card] of loaded) {
      this.cache.set(id, { card, expiresAt })
    }
  }
}

const defaultCatalog = new TcgCardCatalog()

export function resolveTcgDeck(deck: Deck): Promise<Deck> {
  return defaultCatalog.resolveDeck(deck)
}
