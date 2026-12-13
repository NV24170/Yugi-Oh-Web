import assert from 'node:assert/strict'
import test from 'node:test'
import type { ApiCard, CardDefinition } from '../src/domain/cards.ts'
import { createEmptyDeck, type Deck } from '../src/domain/decks.ts'
import { TcgCardCatalog } from './card-catalog.ts'

const cards: CardDefinition[] = Array.from({ length: 16 }, (_, index) => ({
  id: 9000 + index,
  name: `Canonical card ${index + 1}`,
  type: 'Normal Monster',
  description: `Official text ${index + 1}.`,
  attack: 1000 + index * 100,
  defense: 1200,
  level: 4,
  race: 'Warrior',
  attribute: 'EARTH',
}))

function createDeck(): Deck {
  const deck = createEmptyDeck('Online test deck')
  deck.main = [
    ...cards.slice(0, 12).flatMap((card) => [card, card, card]),
    ...cards.slice(12),
  ]
  return deck
}

function apiCard(card: CardDefinition): ApiCard {
  return {
    id: card.id,
    name: card.name,
    type: card.type,
    desc: card.description,
    atk: card.attack,
    def: card.defense,
    level: card.level,
    race: card.race,
    attribute: card.attribute,
    ...(card.tcgBanStatus && { banlist_info: { ban_tcg: card.tcgBanStatus } }),
  }
}

test('the server replaces client-supplied card stats and descriptions with canonical data', async () => {
  const deck = createDeck()
  deck.main = deck.main.map((card) => ({
    ...card,
    name: 'Forged card',
    description: 'Forged effect text.',
    attack: 99999,
    defense: 99999,
  }))

  let requests = 0
  const fetcher: typeof fetch = async (input) => {
    requests += 1
    const url = new URL(String(input))
    const ids = (url.searchParams.get('id') ?? '').split(',').map(Number)
    return new Response(JSON.stringify({
      data: cards.filter((card) => ids.includes(card.id)).map(apiCard),
    }))
  }
  const catalog = new TcgCardCatalog(fetcher, () => 1_000)

  const verified = await catalog.resolveDeck(deck)
  assert.equal(verified.main[0].name, cards[0].name)
  assert.equal(verified.main[0].attack, cards[0].attack)
  assert.equal(verified.main[0].description, cards[0].description)
  await catalog.resolveDeck(deck)
  assert.equal(requests, 1)
})

test('the server rejects a client-marked Normal Monster when the database says otherwise', async () => {
  const deck = createDeck()
  const fetchedCards = cards.map(apiCard)
  fetchedCards[0].type = 'Effect Monster'
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({ data: fetchedCards }))
  const catalog = new TcgCardCatalog(fetcher)

  await assert.rejects(
    catalog.resolveDeck(deck),
    /not a supported TCG Normal Monster/,
  )
})

test('the server applies canonical banlist status even when a client omits it', async () => {
  const fetchedCards = cards.map(apiCard)
  fetchedCards[0].banlist_info = { ban_tcg: 'Forbidden' }
  const catalog = new TcgCardCatalog(async () => new Response(JSON.stringify({ data: fetchedCards })))

  await assert.rejects(
    catalog.resolveDeck(createDeck()),
    /Canonical card 1 is Forbidden on the TCG banlist/,
  )
})

test('card database errors fail deck verification explicitly', async () => {
  const catalog = new TcgCardCatalog(async () => new Response(JSON.stringify({
    error: 'Card database temporarily unavailable.',
  }), { status: 503 }))

  await assert.rejects(
    catalog.resolveDeck(createDeck()),
    /Card database temporarily unavailable/,
  )
})
