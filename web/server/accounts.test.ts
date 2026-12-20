import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createEmptyDeck } from '../src/domain/decks.ts'
import { createDuel } from '../src/domain/duel.ts'
import {
  compactDuelReplay,
  type DuelReplay,
} from '../src/domain/replays.ts'
import { AccountStore } from './accounts.ts'
import { createDuelServer } from './index.ts'
import { SupabaseIntegration } from './supabase.ts'

// SQLite account tests must not pick up Supabase settings from the developer's shell.
const noSupabase = () => new SupabaseIntegration({ client: null })

function makeReplay(id: string, completedAt: number): DuelReplay {
  const deck = createEmptyDeck('Replay test deck')
  const cards = Array.from({ length: 16 }, (_, index) => ({
    id: 9000 + index,
    name: `Replay test monster ${index + 1}`,
    type: 'Normal Monster',
    description: 'A monster in an account replay.',
    attack: 1000 + index * 100,
    defense: 1000,
    level: 4,
    race: 'Warrior',
    attribute: 'EARTH',
  }))
  deck.main = [
    ...cards.slice(0, 12).flatMap((card) => [card, card, card]),
    ...cards.slice(12),
  ]
  return {
    id,
    mode: 'solo',
    deckName: deck.name,
    opponent: 'Intermediate AI',
    completedAt,
    states: [createDuel(deck, deck, () => 0.5)],
  }
}

test('accounts persist securely hashed credentials and sessions across store restarts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aegis-account-test-'))
  const databasePath = join(directory, 'accounts.sqlite')
  let firstStore: AccountStore | null = new AccountStore(databasePath)
  try {
    const registered = await firstStore.register('Duelist_1', 'a sufficiently long password')
    firstStore.close()
    firstStore = null

    const reopenedStore = new AccountStore(databasePath)
    try {
      assert.deepEqual(reopenedStore.getAccount(registered.token), registered.account)
      const loggedIn = await reopenedStore.login('duelist_1', 'a sufficiently long password')
      assert.equal(loggedIn.account.id, registered.account.id)
      reopenedStore.logout(registered.token)
      assert.equal(reopenedStore.getAccount(registered.token), null)
      assert.deepEqual(reopenedStore.getAccount(loggedIn.token), registered.account)
    } finally {
      reopenedStore.close()
    }
  } finally {
    firstStore?.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('account replay storage keeps the five most recent unique records', async () => {
  const store = new AccountStore(':memory:')
  try {
    const { account } = await store.register('ReplayOwner', 'a sufficiently long password')
    for (let index = 0; index < 6; index += 1) {
      store.saveReplays(account.id, [
        compactDuelReplay(makeReplay(`replay-${index}`, 1000 + index)),
      ])
    }
    assert.deepEqual(
      store.listReplays(account.id).map((replay) => replay.id),
      ['replay-5', 'replay-4', 'replay-3', 'replay-2', 'replay-1'],
    )
  } finally {
    store.close()
  }
})

test('account HTTP endpoints register, authenticate, reject cross-origin requests, and log out', async () => {
  const server = createDuelServer({ staticRoot: null, databasePath: ':memory:', supabase: noSupabase() })
  const port = await server.listen(0, '127.0.0.1')
  const baseUrl = `http://127.0.0.1:${port}`
  try {
    const registration = await fetch(`${baseUrl}/api/account/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ username: 'Duelist_2', password: 'a sufficiently long password' }),
    })
    assert.equal(registration.status, 201)
    const account = (await registration.json() as { account: { username: string } }).account
    assert.equal(account.username, 'Duelist_2')
    const cookieHeader = registration.headers.get('set-cookie')
    assert.match(cookieHeader ?? '', /HttpOnly/)
    assert.match(cookieHeader ?? '', /SameSite=Lax/)
    const cookie = cookieHeader?.split(';', 1)[0] ?? ''

    const unsignedReplays = await fetch(`${baseUrl}/api/account/replays`)
    assert.equal(unsignedReplays.status, 401)

    const currentAccount = await fetch(`${baseUrl}/api/account/me`, {
      headers: { cookie },
    })
    assert.equal(currentAccount.status, 200)

    const savedDeck = createEmptyDeck('Saved account deck')
    const saveDecks = await fetch(`${baseUrl}/api/account/decks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, cookie },
      body: JSON.stringify({ decks: [savedDeck] }),
    })
    assert.equal(saveDecks.status, 200)
    const loadedDecks = await fetch(`${baseUrl}/api/account/decks`, { headers: { cookie } })
    assert.deepEqual((await loadedDecks.json() as { decks: unknown[] }).decks, [savedDeck])

    const savedMatch = {
      id: 'solo:account-test',
      mode: 'solo',
      opponent: 'Intermediate AI',
      outcome: 'win',
      turns: 6,
      completedAt: Date.now(),
    }
    const saveMatches = await fetch(`${baseUrl}/api/account/matches`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, cookie },
      body: JSON.stringify({ matches: [savedMatch] }),
    })
    assert.equal(saveMatches.status, 200)
    const loadedMatches = await fetch(`${baseUrl}/api/account/matches`, { headers: { cookie } })
    assert.deepEqual((await loadedMatches.json() as { matches: unknown[] }).matches, [savedMatch])

    const replay = makeReplay('solo:account-replay-test', Date.now())
    const compactReplay = compactDuelReplay(replay)
    const saveReplays = await fetch(`${baseUrl}/api/account/replays`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, cookie },
      body: JSON.stringify({ replays: [compactReplay] }),
    })
    assert.equal(saveReplays.status, 200)
    const loadedReplays = await fetch(`${baseUrl}/api/account/replays`, { headers: { cookie } })
    assert.deepEqual(
      await loadedReplays.json(),
      { replays: [compactReplay] },
    )
    const invalidReplay = await fetch(`${baseUrl}/api/account/replays`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, cookie },
      body: JSON.stringify({ replays: [{ id: 'invalid' }] }),
    })
    assert.equal(invalidReplay.status, 400)

    const duplicate = await fetch(`${baseUrl}/api/account/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ username: 'duelist_2', password: 'a sufficiently long password' }),
    })
    assert.equal(duplicate.status, 409)

    const wrongOrigin = await fetch(`${baseUrl}/api/account/logout`, {
      method: 'POST',
      headers: { origin: 'https://attacker.example' },
    })
    assert.equal(wrongOrigin.status, 403)

    const logout = await fetch(`${baseUrl}/api/account/logout`, {
      method: 'POST',
      headers: { origin: baseUrl, cookie },
    })
    assert.equal(logout.status, 204)
    const afterLogout = await fetch(`${baseUrl}/api/account/me`, { headers: { cookie } })
    assert.equal(afterLogout.status, 401)
  } finally {
    await server.close()
  }
})

test('account login attempts are rate-limited per connection', async () => {
  const server = createDuelServer({ staticRoot: null, databasePath: ':memory:', supabase: noSupabase() })
  const port = await server.listen(0, '127.0.0.1')
  const baseUrl = `http://127.0.0.1:${port}`
  try {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await fetch(`${baseUrl}/api/account/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({ username: 'unknown', password: 'wrong password' }),
      })
      assert.equal(response.status, 401)
    }
    const limited = await fetch(`${baseUrl}/api/account/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ username: 'unknown', password: 'wrong password' }),
    })
    assert.equal(limited.status, 429)
  } finally {
    await server.close()
  }
})
