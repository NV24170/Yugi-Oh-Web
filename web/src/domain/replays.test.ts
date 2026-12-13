import assert from 'node:assert/strict'
import test from 'node:test'
import { buildStarterDeck } from './decks.ts'
import { createDuel } from './duel.ts'
import { loadDuelReplays, saveDuelReplay, type DuelReplay } from './replays.ts'
import type { CardDefinition } from './cards.ts'

function installBrowserStorage() {
  const values = new Map<string, string>()
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    },
  })

  return {
    values,
    restore() {
      if (previousWindow) {
        Object.defineProperty(globalThis, 'window', previousWindow)
      } else {
        Reflect.deleteProperty(globalThis, 'window')
      }
    },
  }
}

const cards: CardDefinition[] = Array.from({ length: 16 }, (_, index) => ({
  id: 300 + index,
  name: `Replay Monster ${index + 1}`,
  type: 'Normal Monster',
  description: `Replay card description ${index + 1}.`,
  attack: 1000 + index * 100,
  defense: 1000,
  level: 4,
}))

function createReplay(id = 'replay-1', completedAt = 100): DuelReplay {
  const deck = buildStarterDeck(cards)
  const state = createDuel(deck, deck, () => 0.5)
  state.players[0].monsters = [{
    uid: 'position-test',
    definition: cards[0],
    position: 'defense',
    summonedTurn: 1,
    attackedTurn: null,
    positionChangedTurn: 1,
  }]
  return {
    id,
    mode: 'online',
    deckName: 'Practice Deck',
    opponent: 'Duelist 2',
    completedAt,
    states: [state],
  }
}

test('replays compress and restore unique card data without changing the state', () => {
  const browser = installBrowserStorage()
  try {
    const replay = createReplay()
    const saved = saveDuelReplay(replay)
    assert.equal(saved.length, 1)
    assert.deepEqual(loadDuelReplays()[0], replay)
  } finally {
    browser.restore()
  }
})

test('replays preserve the first and final state when long recordings are sampled', () => {
  const browser = installBrowserStorage()
  try {
    const replay = createReplay()
    replay.states = Array.from({ length: 105 }, (_, index) => ({
      ...replay.states[0],
      turn: index + 1,
    }))

    const [saved] = saveDuelReplay(replay)
    assert.equal(saved.states.length, 100)
    assert.equal(saved.states[0].turn, 1)
    assert.equal(saved.states.at(-1)?.turn, 105)
  } finally {
    browser.restore()
  }
})

test('replay saves replace matching IDs and retain only five recent replays', () => {
  const browser = installBrowserStorage()
  try {
    for (let index = 0; index < 6; index += 1) {
      saveDuelReplay(createReplay(`replay-${index}`, index))
    }
    saveDuelReplay(createReplay('replay-5', 10))

    const replays = loadDuelReplays()
    assert.equal(replays.length, 5)
    assert.equal(replays[0].id, 'replay-5')
    assert.equal(replays[0].completedAt, 10)
    assert.equal(replays.some((replay) => replay.id === 'replay-0'), false)
  } finally {
    browser.restore()
  }
})

test('malformed replay storage fails explicitly', () => {
  const browser = installBrowserStorage()
  browser.values.set('aegis.duel-replays.v1', JSON.stringify([{ states: [] }]))
  try {
    assert.throws(loadDuelReplays, /Could not load duel replays/)
  } finally {
    browser.restore()
  }
})
