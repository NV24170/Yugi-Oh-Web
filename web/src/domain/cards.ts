export type TcgBanStatus = 'Forbidden' | 'Limited' | 'Semi-Limited'

export interface CardDefinition {
  id: number
  name: string
  type: string
  description: string
  attack?: number
  defense?: number
  level?: number
  race?: string
  attribute?: string
  archetype?: string
  tcgBanStatus?: TcgBanStatus
}

export interface ApiCard {
  id?: unknown
  name?: unknown
  type?: unknown
  desc?: unknown
  atk?: unknown
  def?: unknown
  level?: unknown
  race?: unknown
  attribute?: unknown
  archetype?: unknown
  banlist_info?: { ban_tcg?: unknown } | null
}

interface ApiResponse {
  data?: ApiCard[]
  error?: string
}

export interface CardSearch {
  name: string
  type: string
  attribute?: string
  level?: string
  race?: string
  archetype?: string
}

const API_URL = 'https://db.ygoprodeck.com/api/v7/cardinfo.php'
const CACHE_PREFIX = 'aegis.card-search.v1:'

export function mapApiCard(card: ApiCard): CardDefinition {
  if (
    typeof card.id !== 'number' ||
    typeof card.name !== 'string' ||
    typeof card.type !== 'string' ||
    typeof card.desc !== 'string'
  ) {
    throw new Error('The card database returned a card with invalid fields.')
  }

  let tcgBanStatus: TcgBanStatus | undefined
  if (card.banlist_info !== undefined) {
    if (!card.banlist_info || typeof card.banlist_info !== 'object' || Array.isArray(card.banlist_info)) {
      throw new Error('The card database returned invalid banlist information.')
    }
    const status = card.banlist_info.ban_tcg
    if (
      status !== undefined &&
      status !== 'Forbidden' &&
      status !== 'Limited' &&
      status !== 'Semi-Limited'
    ) {
      throw new Error('The card database returned an unknown TCG banlist status.')
    }
    if (status !== undefined) tcgBanStatus = status
  }

  return {
    id: card.id,
    name: card.name,
    type: card.type,
    description: card.desc,
    ...(typeof card.atk === 'number' && { attack: card.atk }),
    ...(typeof card.def === 'number' && { defense: card.def }),
    ...(typeof card.level === 'number' && { level: card.level }),
    ...(typeof card.race === 'string' && { race: card.race }),
    ...(typeof card.attribute === 'string' && { attribute: card.attribute }),
    ...(typeof card.archetype === 'string' && { archetype: card.archetype }),
    ...(tcgBanStatus && { tcgBanStatus }),
  }
}

function readCache(key: string): CardDefinition[] | null {
  const cached = window.localStorage.getItem(key)
  if (cached === null) return null

  try {
    const parsed: unknown = JSON.parse(cached)
    if (
      !Array.isArray(parsed) ||
      !parsed.every(
        (card) =>
          typeof card.id === 'number' &&
          typeof card.name === 'string' &&
          typeof card.type === 'string' &&
          typeof card.description === 'string' &&
          (card.tcgBanStatus === undefined ||
            card.tcgBanStatus === 'Forbidden' ||
            card.tcgBanStatus === 'Limited' ||
            card.tcgBanStatus === 'Semi-Limited'),
      )
    ) {
      throw new Error('Cached card search has an invalid shape.')
    }
    return parsed as CardDefinition[]
  } catch (error) {
    throw new Error('Could not read the saved card-search cache.', {
      cause: error,
    })
  }
}

export async function searchCards(
  query: CardSearch,
  signal?: AbortSignal,
): Promise<CardDefinition[]> {
  const name = query.name.trim()
  if (name.length > 0 && name.length < 2) {
    throw new Error('Enter at least two characters to search card names.')
  }
  if (
    name.length === 0 &&
    !query.type &&
    !query.attribute &&
    !query.level &&
    !query.race &&
    !query.archetype?.trim()
  ) {
    throw new Error('Enter a card name or select at least one search filter.')
  }

  const params = new URLSearchParams({ format: 'tcg' })
  if (name) params.set('fname', name)
  if (query.type) params.set('type', query.type)
  if (query.attribute) params.set('attribute', query.attribute)
  if (query.level) params.set('level', query.level)
  if (query.race) params.set('race', query.race)
  const archetype = query.archetype?.trim()
  if (archetype) params.set('archetype', archetype)

  const cacheKey = `${CACHE_PREFIX}${params.toString()}`
  const cached = readCache(cacheKey)
  if (cached !== null) return cached

  const response = await fetch(`${API_URL}?${params.toString()}`, { signal })
  const payload = (await response.json()) as ApiResponse
  if (payload.error?.startsWith('No card matching your query was found')) {
    window.localStorage.setItem(cacheKey, JSON.stringify([]))
    return []
  }
  if (!response.ok) {
    throw new Error(`Card database request failed (${response.status}).`)
  }
  if (!Array.isArray(payload.data)) {
    throw new Error(payload.error ?? 'The card database returned an invalid response.')
  }

  const cards = payload.data.map(mapApiCard)
  window.localStorage.setItem(cacheKey, JSON.stringify(cards))
  return cards
}

export async function fetchCardsByIds(
  cardIds: number[],
  signal?: AbortSignal,
): Promise<CardDefinition[]> {
  const ids = [...new Set(cardIds)]
  if (ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
    throw new Error('Card IDs must be positive safe integers.')
  }
  if (ids.length === 0) return []

  const cards: CardDefinition[] = []
  for (let index = 0; index < ids.length; index += 40) {
    const batch = ids.slice(index, index + 40)
    const params = new URLSearchParams({ format: 'tcg', id: batch.join(',') })
    const cacheKey = `${CACHE_PREFIX}ids:${params.toString()}`
    const cached = readCache(cacheKey)
    if (cached !== null) {
      cards.push(...cached)
      continue
    }

    const response = await fetch(`${API_URL}?${params.toString()}`, { signal })
    const payload = (await response.json()) as ApiResponse
    if (payload.error?.startsWith('No card matching your query was found')) {
      throw new Error(`The card database could not find card ID(s): ${batch.join(', ')}.`)
    }
    if (!response.ok) {
      throw new Error(`Card database request failed (${response.status}).`)
    }
    if (!Array.isArray(payload.data)) {
      throw new Error(payload.error ?? 'The card database returned an invalid response.')
    }

    const batchCards = payload.data.map(mapApiCard)
    const returnedIds = new Set(batchCards.map((card) => card.id))
    const missingIds = batch.filter((id) => !returnedIds.has(id))
    if (missingIds.length > 0) {
      throw new Error(`The card database could not find card ID(s): ${missingIds.join(', ')}.`)
    }
    window.localStorage.setItem(cacheKey, JSON.stringify(batchCards))
    cards.push(...batchCards)
  }

  return cards
}

export function isNormalMonster(card: CardDefinition): boolean {
  return card.type === 'Normal Monster'
}
