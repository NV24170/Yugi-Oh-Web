import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildStarterDeck,
  createDeckFromYdkIds,
  createEmptyDeck,
  exportYdkDeck,
  getDeckStatistics,
  parseYdkDeckFile,
  validateDeck,
} from './decks.ts'
import type { CardDefinition } from './cards.ts'
import { createDuel } from './duel.ts'

const normalMonsters: CardDefinition[] = Array.from({ length: 16 }, (_, index) => ({
  id: 100 + index,
  name: `Deck Card ${index + 1}`,
  type: 'Normal Monster',
  description: 'Normal Monster for deck validation tests.',
  attack: 1000 + index * 100,
  defense: 1000,
  level: 4,
}))

test('quickstart deck contains 40 cards and respects the three-copy limit', () => {
  const deck = buildStarterDeck(normalMonsters)
  assert.equal(deck.main.length, 40)
  assert.deepEqual(validateDeck(deck), [])
  assert.deepEqual(deck.extra, [])
  assert.deepEqual(deck.side, [])
})

test('deck statistics summarize sections, Main Deck types, and monster averages', () => {
  const deck = createEmptyDeck()
  deck.main = [
    normalMonsters[0],
    normalMonsters[0],
    { ...normalMonsters[1], type: 'Effect Monster', level: 6 },
    { ...normalMonsters[2], type: 'Spell Card', attack: undefined, level: undefined },
    { ...normalMonsters[3], type: 'Trap Card', attack: undefined, level: undefined },
  ]
  deck.extra = [normalMonsters[4]]
  deck.side = [normalMonsters[5], normalMonsters[6]]

  assert.deepEqual(getDeckStatistics(deck), {
    mainCount: 5,
    extraCount: 1,
    sideCount: 2,
    uniqueMainCards: 4,
    monsters: 3,
    spells: 1,
    traps: 1,
    averageLevel: 4.7,
    averageAttack: 1033,
  })

  const emptyStatistics = getDeckStatistics(createEmptyDeck())
  assert.equal(emptyStatistics.averageLevel, null)
  assert.equal(emptyStatistics.averageAttack, null)
})

test('deck validation checks section sizes and combined copy limits', () => {
  const deck = createEmptyDeck()
  deck.main = Array.from({ length: 39 }, () => normalMonsters[0])
  deck.extra = Array.from({ length: 16 }, () => normalMonsters[1])
  deck.side = Array.from({ length: 16 }, () => normalMonsters[2])
  const issues = validateDeck(deck)
  assert.ok(issues.some((issue) => issue.includes('40–60')))
  assert.ok(issues.some((issue) => issue.includes('Extra Deck')))
  assert.ok(issues.some((issue) => issue.includes('Side Deck')))
  assert.ok(issues.some((issue) => issue.includes('three times')))
})

test('deck validation enforces canonical TCG forbidden, limited, and semi-limited counts', () => {
  const cases = [
    { status: 'Forbidden', message: /no copies are allowed/ },
    { status: 'Limited', message: /maximum of 1 copy is allowed/ },
    { status: 'Semi-Limited', message: /maximum of 2 copies are allowed/ },
  ] as const

  for (const { status, message } of cases) {
    const deck = buildStarterDeck(normalMonsters)
    deck.main = deck.main.map((card) =>
      card.id === normalMonsters[0].id ? { ...card, tcgBanStatus: status } : card,
    )
    assert.ok(validateDeck(deck).some((issue) => issue.includes(status) && message.test(issue)))
  }
})

test('the duel engine rejects effect cards instead of pretending their text resolves', () => {
  const deck = buildStarterDeck(normalMonsters)
  deck.main[0] = {
    ...normalMonsters[0],
    id: 999,
    type: 'Effect Monster',
    description: 'This effect is deliberately unsupported.',
  }
  assert.throws(() => createDuel(deck, deck), /not supported in this duel mode/)
})

test('YDK import and export preserve main, extra, and side card IDs and order', () => {
  const ids = {
    main: [...normalMonsters.slice(0, 12).flatMap((card) => [card.id, card.id, card.id]), 112, 113, 114, 115],
    extra: [115, 114],
    side: [113, 112],
  }
  const deck = createDeckFromYdkIds(ids, normalMonsters, 'Imported practice')
  const exported = exportYdkDeck(deck)

  assert.deepEqual(parseYdkDeckFile(exported), ids)
  assert.equal(deck.name, 'Imported practice')
  assert.equal(deck.main.length, 40)
  assert.deepEqual(deck.extra.map((card) => card.id), ids.extra)
  assert.deepEqual(deck.side.map((card) => card.id), ids.side)
})

test('YDK parser rejects malformed entries and unknown section markers', () => {
  assert.throws(() => parseYdkDeckFile('#main\nnot-a-card-id'), /Invalid YDK card entry/)
  assert.throws(() => parseYdkDeckFile('#unsupported\n123'), /Unsupported YDK section marker/)
  assert.throws(() => parseYdkDeckFile(''), /no recognized deck sections/)
})
