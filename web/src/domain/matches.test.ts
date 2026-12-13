import assert from 'node:assert/strict'
import test from 'node:test'
import { addMatchRecord, loadMatchHistory, saveMatchRecord, type MatchRecord } from './matches.ts'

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

function createRecord(id: string, completedAt: number): MatchRecord {
  return {
    id,
    mode: 'solo',
    opponent: 'Intermediate AI',
    outcome: 'win',
    turns: 8,
    completedAt,
  }
}

test('match history persists results, orders them by completion, and upserts retries', () => {
  const browser = installBrowserStorage()
  try {
    saveMatchRecord(createRecord('solo-1', 100))
    saveMatchRecord(createRecord('online-1', 200))
    const updated = { ...createRecord('solo-1', 300), outcome: 'loss' as const }

    const history = saveMatchRecord(updated)
    assert.equal(history.length, 2)
    assert.equal(history[0].id, 'solo-1')
    assert.equal(history[0].outcome, 'loss')
    assert.deepEqual(loadMatchHistory(), history)
  } finally {
    browser.restore()
  }
})

test('match history rejects malformed saved records', () => {
  const browser = installBrowserStorage()
  browser.values.set(
    'aegis.match-history.v1',
    JSON.stringify([{ id: '', mode: 'other', outcome: 'win' }]),
  )

  try {
    assert.throws(loadMatchHistory, /Could not load match history/)
  } finally {
    browser.restore()
  }
})

test('match history retains only the 50 newest results', () => {
  const records = Array.from({ length: 50 }, (_, index) =>
    createRecord(`match-${index}`, index),
  )

  const history = addMatchRecord(records, createRecord('match-50', 50))

  assert.equal(history.length, 50)
  assert.equal(history[0].id, 'match-50')
  assert.equal(history.some((match) => match.id === 'match-0'), false)
})
