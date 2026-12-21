import assert from 'node:assert/strict'
import test from 'node:test'
import type { CardDefinition } from './cards.ts'
import type { Deck } from './decks.ts'
import type { MatchRecord } from './matches.ts'
import {
  attributeKey,
  officialCardUrl,
  cardKind,
  countActiveFilters,
  formatRelativeTime,
  groupDeckSection,
  kindLabel,
  levelLabel,
  recentDecks,
  sortCards,
  summarizeMatches,
} from './presentation.ts'

function card(id: number, type = 'Normal Monster'): CardDefinition {
  return { id, name: `Card ${id}`, type, description: '' }
}

function match(id: string, outcome: MatchRecord['outcome'], completedAt: number): MatchRecord {
  return { id, mode: 'solo', opponent: 'Beginner AI', outcome, turns: 5, completedAt }
}

test('cardKind groups card types without relying on colour', () => {
  assert.equal(cardKind({ type: 'Normal Monster' }), 'monster')
  assert.equal(cardKind({ type: 'Effect Monster' }), 'effect')
  assert.equal(cardKind({ type: 'Spell Card' }), 'spell')
  assert.equal(cardKind({ type: 'Trap Card' }), 'trap')
  assert.equal(cardKind({ type: 'XYZ Monster' }), 'extra')
  assert.equal(cardKind({ type: 'Link Monster' }), 'extra')
})

test('groupDeckSection keeps first-seen order and counts copies', () => {
  const groups = groupDeckSection([card(1), card(2), card(1), card(3), card(1)])
  assert.deepEqual(groups.map((group) => [group.card.id, group.count, group.lastIndex]), [
    [1, 3, 4],
    [2, 1, 1],
    [3, 1, 3],
  ])
  assert.deepEqual(groupDeckSection([]), [])
})

test('summarizeMatches reports only recorded results', () => {
  assert.deepEqual(summarizeMatches([]), {
    played: 0, wins: 0, losses: 0, draws: 0, winRate: null, streak: null,
  })
  const summary = summarizeMatches([
    match('a', 'loss', 1),
    match('b', 'win', 3),
    match('c', 'win', 4),
    match('d', 'draw', 2),
  ])
  assert.equal(summary.played, 4)
  assert.equal(summary.wins, 2)
  assert.equal(summary.losses, 1)
  assert.equal(summary.draws, 1)
  assert.equal(summary.winRate, 50)
  assert.deepEqual(summary.streak, { outcome: 'win', length: 2 })
})

test('recentDecks sorts by last edit without mutating the input', () => {
  const decks = [
    { id: 'old', updatedAt: 1 },
    { id: 'new', updatedAt: 3 },
    { id: 'mid', updatedAt: 2 },
  ] as Deck[]
  assert.deepEqual(recentDecks(decks, 2).map((deck) => deck.id), ['new', 'mid'])
  assert.deepEqual(decks.map((deck) => deck.id), ['old', 'new', 'mid'])
})

test('countActiveFilters ignores empty and whitespace-only values', () => {
  assert.equal(countActiveFilters({ type: '', attribute: '', level: '', race: '', archetype: '  ' }), 0)
  assert.equal(countActiveFilters({ type: 'Normal Monster', attribute: 'DARK', level: '', race: '', archetype: 'Blue-Eyes' }), 3)
})

test('formatRelativeTime uses short human-readable steps', () => {
  const now = 10_000_000
  assert.equal(formatRelativeTime(now - 10_000, now), 'just now')
  assert.equal(formatRelativeTime(now - 5 * 60_000, now), '5 min ago')
  assert.equal(formatRelativeTime(now - 2 * 3_600_000, now), '2 h ago')
  assert.equal(formatRelativeTime(now - 86_400_000, now), '1 day ago')
})

test('card labels and attribute keys come from existing card fields only', () => {
  assert.equal(kindLabel({ type: 'Normal Monster' }), 'Normal Monster')
  assert.equal(kindLabel({ type: 'Effect Monster' }), 'Effect Monster')
  assert.equal(kindLabel({ type: 'Spell Card' }), 'Spell')
  assert.equal(kindLabel({ type: 'Fusion Monster' }), 'Extra Deck')
  assert.equal(attributeKey({ attribute: 'DARK' }), 'dark')
  assert.equal(attributeKey({ attribute: undefined }), undefined)
})

test('level label names ranks and link ratings', () => {
  assert.equal(levelLabel({ type: 'Normal Monster', level: 4 }), 'Level 4')
  assert.equal(levelLabel({ type: 'XYZ Monster', level: 4 }), 'Rank 4')
  assert.equal(levelLabel({ type: 'Link Monster', level: 2 }), 'Link 2')
  assert.equal(levelLabel({ type: 'Spell Card' }), null)
})

test('sortCards sorts a copy, keeps ties in order and puts missing stats last', () => {
  const cards: CardDefinition[] = [
    { ...card(1), name: 'Beta', attack: 1500 },
    { ...card(2, 'Spell Card'), name: 'alpha' },
    { ...card(3), name: 'Gamma', attack: 1500 },
    { ...card(4), name: 'Delta', attack: 2000 },
  ]
  assert.deepEqual(sortCards(cards, 'attack').map((item) => item.id), [4, 1, 3, 2])
  assert.deepEqual(sortCards(cards, 'name').map((item) => item.id), [2, 1, 4, 3])
  assert.deepEqual(sortCards(cards, 'name-desc').map((item) => item.id), [3, 4, 1, 2])
  assert.deepEqual(sortCards(cards, 'database').map((item) => item.id), [1, 2, 3, 4])
  assert.deepEqual(cards.map((item) => item.id), [1, 2, 3, 4])
})

test('the official card link opens the card page on YGOPRODeck by passcode', () => {
  assert.equal(officialCardUrl({ id: 46986414 }), 'https://ygoprodeck.com/card/?search=46986414')
})
