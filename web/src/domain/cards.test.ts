import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchCardsByIds, searchCards } from './cards.ts'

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

test('empty card searches from the API are returned and cached', async () => {
  const browser = installBrowserStorage()
  const originalFetch = globalThis.fetch
  let requests = 0
  globalThis.fetch = async () => {
    requests += 1
    return new Response(JSON.stringify({
      error: 'No card matching your query was found in the database.',
    }), { status: 400 })
  }

  try {
    const query = { name: 'No Such Aegis Card', type: '' }
    assert.deepEqual(await searchCards(query), [])
    assert.deepEqual(await searchCards(query), [])
    assert.equal(requests, 1)
    assert.equal(browser.values.size, 1)
  } finally {
    globalThis.fetch = originalFetch
    browser.restore()
  }
})

test('card search maps metadata without retaining artwork fields', async () => {
  const browser = installBrowserStorage()
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    data: [{
      id: 12345678,
      name: 'Sample Normal Monster',
      type: 'Normal Monster',
      desc: 'A sample description.',
      atk: 1800,
      def: 1200,
      level: 4,
      race: 'Warrior',
      attribute: 'EARTH',
      banlist_info: { ban_tcg: 'Limited' },
      card_images: [{ image_url: 'https://example.invalid/card.jpg' }],
    }],
  }))

  try {
    const [card] = await searchCards({ name: 'Sample Normal Monster', type: '' })
    assert.deepEqual(card, {
      id: 12345678,
      name: 'Sample Normal Monster',
      type: 'Normal Monster',
      description: 'A sample description.',
      attack: 1800,
      defense: 1200,
      level: 4,
      race: 'Warrior',
      attribute: 'EARTH',
      tcgBanStatus: 'Limited',
    })
  } finally {
    globalThis.fetch = originalFetch
    browser.restore()
  }
})

test('card search sends metadata filters and caches distinct filter combinations separately', async () => {
  const browser = installBrowserStorage()
  const originalFetch = globalThis.fetch
  const requests: URL[] = []
  globalThis.fetch = async (input) => {
    requests.push(new URL(String(input)))
    return new Response(JSON.stringify({ data: [] }))
  }

  try {
    const query = {
      name: 'dragon',
      type: 'Effect Monster',
      attribute: 'DARK',
      level: '4',
      race: 'Dragon',
      archetype: '  Blue-Eyes  ',
    }
    await searchCards(query)
    await searchCards(query)
    assert.equal(requests.length, 1)
    assert.equal(requests[0].searchParams.get('fname'), 'dragon')
    assert.equal(requests[0].searchParams.get('type'), 'Effect Monster')
    assert.equal(requests[0].searchParams.get('attribute'), 'DARK')
    assert.equal(requests[0].searchParams.get('level'), '4')
    assert.equal(requests[0].searchParams.get('race'), 'Dragon')
    assert.equal(requests[0].searchParams.get('archetype'), 'Blue-Eyes')

    await searchCards({ name: '', type: '', race: 'Dragon' })
    assert.equal(requests.length, 2)
    assert.equal(requests[1].searchParams.get('race'), 'Dragon')
  } finally {
    globalThis.fetch = originalFetch
    browser.restore()
  }
})

test('card lookup by ID deduplicates results and caches database metadata', async () => {
  const browser = installBrowserStorage()
  const originalFetch = globalThis.fetch
  let requests = 0
  globalThis.fetch = async (input) => {
    requests += 1
    const url = new URL(String(input))
    assert.equal(url.searchParams.get('id'), '101,202')
    return new Response(JSON.stringify({
      data: [
        { id: 101, name: 'First card', type: 'Normal Monster', desc: 'First.' },
        { id: 202, name: 'Second card', type: 'Normal Monster', desc: 'Second.' },
      ],
    }))
  }

  try {
    const first = await fetchCardsByIds([101, 202, 101])
    const cached = await fetchCardsByIds([101, 202])
    assert.deepEqual(first.map((card) => card.id), [101, 202])
    assert.deepEqual(cached, first)
    assert.equal(requests, 1)
  } finally {
    globalThis.fetch = originalFetch
    browser.restore()
  }
})

test('card lookup by ID fails instead of silently omitting unknown cards', async () => {
  const browser = installBrowserStorage()
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    data: [{ id: 101, name: 'First card', type: 'Normal Monster', desc: 'First.' }],
  }))

  try {
    await assert.rejects(fetchCardsByIds([101, 202]), /could not find card ID\(s\): 202/)
  } finally {
    globalThis.fetch = originalFetch
    browser.restore()
  }
})
