import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { SupabaseClient } from '@supabase/supabase-js'
import WebSocket from 'ws'
import type { CardDefinition } from '../src/domain/cards.ts'
import { createEmptyDeck, type Deck } from '../src/domain/decks.ts'
import type { DuelState } from '../src/domain/duel.ts'
import type { MatchRecord } from '../src/domain/matches.ts'
import { multiplayerProtocols } from '../src/domain/protocol.ts'
import { AccountStore } from './accounts.ts'
import { createDuelServer, isEphemeralDatabasePath } from './index.ts'
import { SupabaseIntegration, SupabaseUnavailableError } from './supabase.ts'

// A small in-memory stand-in for the parts of supabase-js the server uses. It lets these
// tests cover server behaviour without network access; the SQL itself is covered by
// supabase-migrations.test.ts.

const PLAYER_ONE = { id: '11111111-1111-4111-8111-111111111111', token: 'token-one', username: 'PlayerOne' }
const PLAYER_TWO = { id: '22222222-2222-4222-8222-222222222222', token: 'token-two', username: 'PlayerTwo' }

interface FakeSupabaseState {
  authFailure?: { status: number; name: string; message: string }
  standings?: Record<string, unknown>[]
  standingsError?: { message: string }
  /** Number of RPC calls that fail before calls start succeeding; Infinity fails all. */
  rpcFailuresBeforeSuccess?: number
  /** HTTP status of a failed RPC call; 503 (transient) unless set. */
  rpcFailureStatus?: number
  /** Error returned when reading a player's profile. */
  profileError?: { message: string }
  rpcCalls: Record<string, unknown>[]
  getUserCalls: number
  ratings?: Record<string, number>
}

function createFakeSupabase(state: FakeSupabaseState): SupabaseClient {
  const users = new Map([PLAYER_ONE, PLAYER_TWO].map((player) => [player.token, player]))
  const ratings: Record<string, number> = state.ratings ?? { [PLAYER_ONE.id]: 1040, [PLAYER_TWO.id]: 990 }

  function resolveQuery(query: { table: string; filters: [string, unknown][] }) {
    if (query.table === 'online_standings') {
      return state.standingsError
        ? { data: null, error: state.standingsError }
        : { data: state.standings ?? [], error: null }
    }
    const id = query.filters.find(([column]) => column === 'id' || column === 'player_id')?.[1]
    const player = [PLAYER_ONE, PLAYER_TWO].find((candidate) => candidate.id === id)
    if (query.table === 'profiles') {
      if (state.profileError) return { data: null, error: state.profileError }
      return { data: player ? { username: player.username } : null, error: null }
    }
    if (query.table === 'rankings') return { data: player ? { rating: ratings[player.id] } : null, error: null }
    return { data: null, error: { message: `unexpected table ${query.table}` } }
  }

  const client = {
    auth: {
      async getUser(token: string) {
        state.getUserCalls += 1
        if (state.authFailure) return { data: { user: null }, error: state.authFailure }
        const player = users.get(token)
        if (!player) {
          return { data: { user: null }, error: { status: 401, name: 'AuthApiError', message: 'invalid JWT' } }
        }
        // Metadata is player-editable and must never become the display name.
        return { data: { user: { id: player.id, user_metadata: { username: 'Impostor' } } }, error: null }
      },
    },
    from(table: string) {
      const query = { table, filters: [] as [string, unknown][] }
      const builder = {
        select: () => builder,
        eq: (column: string, value: unknown) => {
          query.filters.push([column, value])
          return builder
        },
        order: () => builder,
        limit: () => builder,
        maybeSingle: async () => resolveQuery(query),
        then: (
          onFulfilled: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => Promise.resolve(resolveQuery(query)).then(onFulfilled, onRejected),
      }
      return builder
    },
    rpc(name: string, parameters: Record<string, unknown>) {
      const result = () => {
        state.rpcCalls.push({ name, ...parameters })
        const failures = state.rpcFailuresBeforeSuccess ?? 0
        if (state.rpcCalls.length <= failures) {
          return { data: null, error: { message: 'temporarily unavailable' }, status: state.rpcFailureStatus ?? 503 }
        }
        return { data: null, error: null, status: 204 }
      }
      return { abortSignal: async () => result() }
    },
  }
  return client as unknown as SupabaseClient
}

function newFakeState(overrides: Partial<FakeSupabaseState> = {}): FakeSupabaseState {
  return { rpcCalls: [], getUserCalls: 0, ...overrides }
}

const cardList: CardDefinition[] = Array.from({ length: 16 }, (_, index) => ({
  id: 8000 + index,
  name: `Persistence card ${index + 1}`,
  type: 'Normal Monster',
  description: 'A monster used by persistence tests.',
  attack: 1000 + index * 100,
  defense: 1000,
  level: 4,
  race: 'Warrior',
  attribute: 'EARTH',
}))

function createTestDeck(owner: string): Deck {
  const deck = createEmptyDeck(owner)
  deck.main = [
    ...cardList.slice(0, 12).flatMap((card) => [card, card, card]),
    ...cardList.slice(12, 16),
  ]
  return deck
}

function connect(port: number, accessToken?: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, multiplayerProtocols(accessToken))
    socket.once('open', () => resolve(socket))
    socket.once('error', reject)
  })
}

function nextMessage(socket: WebSocket, type: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off('message', onMessage)
      reject(new Error(`Timed out waiting for ${type}.`))
    }, 3000)
    const onMessage = (data: WebSocket.RawData) => {
      const message = JSON.parse(data.toString()) as { type: string; payload: Record<string, unknown> }
      if (message.type !== type) return
      clearTimeout(timeout)
      socket.off('message', onMessage)
      resolve(message.payload)
    }
    socket.on('message', onMessage)
  })
}

async function startSupabaseServer(
  state: FakeSupabaseState,
  extra: { databasePath?: string; matchRetryDelaysMs?: number[]; matchmakingSweepMs?: number } = {},
) {
  const app = createDuelServer({
    staticRoot: null,
    resolveDeck: async (deck) => deck,
    databasePath: extra.databasePath ?? ':memory:',
    supabase: new SupabaseIntegration({ client: createFakeSupabase(state) }),
    matchRetryDelaysMs: extra.matchRetryDelaysMs ?? [0, 0],
    matchmakingSweepMs: extra.matchmakingSweepMs,
  })
  const port = await app.listen(0, '127.0.0.1')
  return { app, port, baseUrl: `http://127.0.0.1:${port}` }
}

/** Two signed-in players start a private duel; the first then surrenders. */
async function playSurrenderedDuel(port: number): Promise<WebSocket[]> {
  const first = await connect(port, PLAYER_ONE.token)
  const second = await connect(port, PLAYER_TWO.token)
  const createdPromise = nextMessage(first, 'room:created')
  first.send(JSON.stringify({ type: 'room:create', payload: { deck: createTestDeck('First') } }))
  const created = await createdPromise
  const firstStarted = nextMessage(first, 'duel:state')
  const secondStarted = nextMessage(second, 'duel:state')
  second.send(JSON.stringify({ type: 'room:join', payload: { code: created.code, deck: createTestDeck('Second') } }))
  await Promise.all([firstStarted, secondStarted])
  const firstFinished = nextMessage(first, 'duel:state')
  const secondFinished = nextMessage(second, 'duel:state')
  first.send(JSON.stringify({ type: 'duel:action', payload: { action: 'surrender' } }))
  const [finished] = await Promise.all([firstFinished, secondFinished])
  assert.equal((finished.state as DuelState).gameOver, true)
  return [first, second]
}

async function waitFor(condition: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 3000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}.`)
    await new Promise((resolveWait) => setTimeout(resolveWait, 10))
  }
}

const sampleMatch: MatchRecord = {
  id: 'online:sample',
  mode: 'online',
  opponent: 'PlayerTwo',
  outcome: 'win',
  turns: 4,
  completedAt: Date.parse('2026-12-19T12:00:00.000Z'),
}

test('with Supabase configured the server disables SQLite accounts and never creates the SQLite file', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aegis-persistence-test-'))
  const databasePath = join(directory, 'aegis.sqlite')
  const { app, baseUrl } = await startSupabaseServer(newFakeState(), { databasePath })
  try {
    assert.equal(app.persistence, 'supabase')
    assert.equal(existsSync(databasePath), false)

    const health = await fetch(`${baseUrl}/healthz`)
    assert.deepEqual(await health.json(), { status: 'ok' })

    for (const [path, method] of [
      ['/api/account/register', 'POST'],
      ['/api/account/login', 'POST'],
      ['/api/account/me', 'GET'],
      ['/api/account/decks', 'GET'],
      ['/api/account/replays', 'POST'],
    ] as const) {
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { 'content-type': 'application/json', origin: baseUrl },
        ...(method === 'POST' ? { body: '{}' } : {}),
      })
      assert.equal(response.status, 410, `${method} ${path}`)
      assert.match((await response.json() as { message: string }).message, /Supabase sign-in/)
    }
    assert.equal(existsSync(databasePath), false)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('an existing SQLite account file is left unmodified when Supabase is configured', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aegis-persistence-test-'))
  const databasePath = join(directory, 'aegis.sqlite')
  const legacy = new AccountStore(databasePath)
  await legacy.register('LegacyDuelist', 'a sufficiently long password')
  legacy.close()
  const fingerprint = () => createHash('sha256').update(readFileSync(databasePath)).digest('hex')
  const before = fingerprint()

  const warnings: unknown[] = []
  const originalWarn = console.warn
  console.warn = (...values: unknown[]) => { warnings.push(values.join(' ')) }
  try {
    const { app } = await startSupabaseServer(newFakeState(), { databasePath })
    await app.close()
  } finally {
    console.warn = originalWarn
    assert.equal(fingerprint(), before)
    await rm(directory, { recursive: true, force: true })
  }
  assert.ok(warnings.some((warning) => String(warning).includes('not used while Supabase is configured')))
})

test('the leaderboard comes from Supabase standings and reports an outage as 503', async () => {
  const state = newFakeState({
    standings: [
      { username: 'PlayerOne', matches: 3, wins: 2, losses: 0, draws: 1, rating: 1034 },
      { username: 'PlayerTwo', matches: 3, wins: 0, losses: 2, draws: 1, rating: 978 },
    ],
  })
  const { app, baseUrl } = await startSupabaseServer(state)
  try {
    const response = await fetch(`${baseUrl}/api/leaderboard`)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      entries: [
        { rank: 1, username: 'PlayerOne', matches: 3, wins: 2, losses: 0, draws: 1, rating: 1034 },
        { rank: 2, username: 'PlayerTwo', matches: 3, wins: 0, losses: 2, draws: 1, rating: 978 },
      ],
    })

    // Standings are cached briefly, so a second request does not reach the database.
    state.standingsError = { message: 'connection refused' }
    const cached = await fetch(`${baseUrl}/api/leaderboard`)
    assert.equal(cached.status, 200)

    const { app: coldApp, baseUrl: coldUrl } = await startSupabaseServer(state)
    const originalError = console.error
    console.error = () => {}
    try {
      const outage = await fetch(`${coldUrl}/api/leaderboard`).finally(() => coldApp.close())
      assert.equal(outage.status, 503)
      assert.match((await outage.json() as { message: string }).message, /temporarily unavailable/)
    } finally {
      console.error = originalError
    }
  } finally {
    await app.close()
  }
})

test('without Supabase the server keeps using SQLite and reports temporary storage', async () => {
  const app = createDuelServer({
    staticRoot: null,
    databasePath: ':memory:',
    supabase: new SupabaseIntegration({ client: null }),
  })
  const port = await app.listen(0, '127.0.0.1')
  try {
    assert.equal(app.persistence, 'sqlite-ephemeral')
    const health = await fetch(`http://127.0.0.1:${port}/healthz`)
    assert.deepEqual(await health.json(), { status: 'ok' })
  } finally {
    await app.close()
  }
})

test('temporary database locations are recognised as ephemeral', () => {
  assert.equal(isEphemeralDatabasePath(':memory:'), true)
  assert.equal(isEphemeralDatabasePath(join(tmpdir(), 'aegis.sqlite')), true)
  assert.equal(isEphemeralDatabasePath('/tmp/aegis.sqlite'), true)
  assert.equal(isEphemeralDatabasePath('/var/data/aegis.sqlite'), false)
  assert.equal(isEphemeralDatabasePath('data/aegis.sqlite'), false)
  assert.equal(isEphemeralDatabasePath('/tmp'), false)
})

test('access tokens resolve to identities, invalid tokens to guests, and outages to errors', async () => {
  const state = newFakeState()
  const supabase = new SupabaseIntegration({ client: createFakeSupabase(state) })

  assert.deepEqual(await supabase.verifyAccessToken(PLAYER_ONE.token), {
    id: PLAYER_ONE.id,
    username: PLAYER_ONE.username,
    rating: 1040,
  })
  assert.equal(await supabase.verifyAccessToken('forged-token'), null)
  const callsBeforeMissing = state.getUserCalls
  assert.equal(await supabase.verifyAccessToken(null), null)
  assert.equal(state.getUserCalls, callsBeforeMissing)

  state.authFailure = { status: 0, name: 'AuthRetryableFetchError', message: 'fetch failed' }
  await assert.rejects(supabase.verifyAccessToken(PLAYER_ONE.token), SupabaseUnavailableError)
  state.authFailure = { status: 503, name: 'AuthApiError', message: 'unavailable' }
  await assert.rejects(supabase.verifyAccessToken(PLAYER_ONE.token), SupabaseUnavailableError)

  // A failed profile read is an outage, not a reason to trust player-editable metadata.
  state.authFailure = undefined
  state.profileError = { message: 'connection reset' }
  await assert.rejects(supabase.verifyAccessToken(PLAYER_ONE.token), SupabaseUnavailableError)
})

test('verified results are retried until saved and only pass a real opponent account ID', async () => {
  const state = newFakeState({ rpcFailuresBeforeSuccess: 2 })
  const supabase = new SupabaseIntegration({ client: createFakeSupabase(state) })
  await supabase.recordVerifiedMatch(PLAYER_ONE.id, sampleMatch, {
    opponentId: PLAYER_TWO.id,
    retryDelaysMs: [0, 0],
  })
  assert.equal(state.rpcCalls.length, 3)
  assert.deepEqual(state.rpcCalls[2], {
    name: 'submit_verified_online_match',
    p_match_id: 'online:sample',
    p_player_id: PLAYER_ONE.id,
    p_opponent_id: PLAYER_TWO.id,
    p_opponent_name: 'PlayerTwo',
    p_outcome: 'win',
    p_turns: 4,
    p_completed_at: '2026-12-19T12:00:00.000Z',
  })

  const guestState = newFakeState()
  await new SupabaseIntegration({ client: createFakeSupabase(guestState) })
    .recordVerifiedMatch(PLAYER_ONE.id, sampleMatch, { opponentId: 'not-a-uuid', retryDelaysMs: [] })
  assert.equal(guestState.rpcCalls[0].p_opponent_id, null)
})

test('a result that cannot be saved after every retry raises an error', async () => {
  const state = newFakeState({ rpcFailuresBeforeSuccess: Infinity })
  const supabase = new SupabaseIntegration({ client: createFakeSupabase(state) })
  await assert.rejects(
    supabase.recordVerifiedMatch(PLAYER_ONE.id, sampleMatch, { retryDelaysMs: [0, 0] }),
    /Could not record verified match online:sample/,
  )
  assert.equal(state.rpcCalls.length, 3)
})

test('a result the database rejects is not retried', async () => {
  const state = newFakeState({ rpcFailuresBeforeSuccess: Infinity, rpcFailureStatus: 400 })
  const supabase = new SupabaseIntegration({ client: createFakeSupabase(state) })
  await assert.rejects(
    supabase.recordVerifiedMatch(PLAYER_ONE.id, sampleMatch, { retryDelaysMs: [0, 0] }),
    SupabaseUnavailableError,
  )
  assert.equal(state.rpcCalls.length, 1)
})

test('WebSocket sign-in uses the subprotocol header and never echoes the token back', async () => {
  const { app, port } = await startSupabaseServer(newFakeState())
  const identities: unknown[] = []
  const originalSetIdentity = app.rooms.setSocketIdentity.bind(app.rooms)
  app.rooms.setSocketIdentity = (socket, identity) => {
    identities.push(identity)
    originalSetIdentity(socket, identity)
  }
  const sockets: WebSocket[] = []
  try {
    const signedIn = await connect(port, PLAYER_ONE.token)
    sockets.push(signedIn)
    assert.equal(signedIn.protocol, 'aegis.v1')
    await waitFor(() => identities.length === 1, 'the signed-in connection to authenticate')
    const guest = await connect(port, 'forged-token')
    sockets.push(guest)
    await waitFor(() => identities.length === 2, 'the guest connection to authenticate')
    assert.deepEqual(identities, [
      { id: PLAYER_ONE.id, username: PLAYER_ONE.username, rating: 1040 },
      null,
    ])
  } finally {
    for (const socket of sockets) socket.terminate()
    await app.close()
  }
})

test('a Supabase Auth outage keeps the connection open as a guest and blocks ranked play', async () => {
  const state = newFakeState({
    authFailure: { status: 0, name: 'AuthRetryableFetchError', message: 'fetch failed' },
  })
  const { app, port } = await startSupabaseServer(state)
  const originalError = console.error
  console.error = () => {}
  let socket: WebSocket | null = null
  try {
    // The notice is sent as soon as the socket opens, so listen before the handshake ends.
    socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, multiplayerProtocols(PLAYER_ONE.token))
    const notice = nextMessage(socket, 'account:error')
    await new Promise((resolveOpen) => socket?.once('open', resolveOpen))
    assert.match(String((await notice).message), /playing as a guest/)
    const rejected = nextMessage(socket, 'duel:error')
    socket.send(JSON.stringify({ type: 'matchmaking:join', payload: { deck: createTestDeck('Ranked'), mode: 'ranked' } }))
    assert.match(String((await rejected).message), /Sign in before joining ranked/)
    assert.equal(socket.readyState, WebSocket.OPEN)
  } finally {
    console.error = originalError
    socket?.terminate()
    await app.close()
  }
})

test('messages sent before the sign-in check finishes are not lost', async () => {
  const state = newFakeState()
  const client = createFakeSupabase(state)
  const getUser = client.auth.getUser.bind(client.auth)
  // A slow Auth answer: the browser sends its first message before it arrives.
  client.auth.getUser = (async (token: string) => {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 150))
    return getUser(token)
  }) as typeof client.auth.getUser
  const app = createDuelServer({
    staticRoot: null,
    resolveDeck: async (deck) => deck,
    supabase: new SupabaseIntegration({ client }),
  })
  const port = await app.listen(0, '127.0.0.1')
  let socket: WebSocket | null = null
  try {
    socket = await connect(port, PLAYER_ONE.token)
    const created = nextMessage(socket, 'room:created')
    socket.send(JSON.stringify({ type: 'room:create', payload: { deck: createTestDeck('Early') } }))
    assert.match(String((await created).code), /^[A-Z2-9]{6}$/)
  } finally {
    socket?.terminate()
    await app.close()
  }
})

test('private-room results are saved to history without an opponent, so they are unrated', async () => {
  const state = newFakeState()
  const { app, port } = await startSupabaseServer(state)
  let sockets: WebSocket[] = []
  try {
    sockets = await playSurrenderedDuel(port)
    await waitFor(() => state.rpcCalls.length === 2, 'two verified results')
    const byPlayer = Object.fromEntries(state.rpcCalls.map((call) => [call.p_player_id, call]))
    assert.equal(byPlayer[PLAYER_ONE.id].p_outcome, 'loss')
    assert.equal(byPlayer[PLAYER_ONE.id].p_opponent_id, null)
    assert.equal(byPlayer[PLAYER_TWO.id].p_outcome, 'win')
    assert.equal(byPlayer[PLAYER_TWO.id].p_opponent_id, null)
    assert.equal(byPlayer[PLAYER_ONE.id].p_match_id, byPlayer[PLAYER_TWO.id].p_match_id)
  } finally {
    for (const socket of sockets) socket.terminate()
    await app.close()
  }
})

test('ranked results between two accounts carry both opponent IDs so they are rated', async () => {
  const state = newFakeState()
  const { app, port } = await startSupabaseServer(state)
  const sockets: WebSocket[] = []
  try {
    const first = await connect(port, PLAYER_ONE.token)
    const second = await connect(port, PLAYER_TWO.token)
    sockets.push(first, second)
    const queued = nextMessage(first, 'matchmaking:queued')
    first.send(JSON.stringify({ type: 'matchmaking:join', payload: { deck: createTestDeck('First'), mode: 'ranked' } }))
    await queued
    const started = nextMessage(first, 'duel:state')
    second.send(JSON.stringify({ type: 'matchmaking:join', payload: { deck: createTestDeck('Second'), mode: 'ranked' } }))
    await started
    first.send(JSON.stringify({ type: 'duel:action', payload: { action: 'surrender' } }))
    await waitFor(() => state.rpcCalls.length === 2, 'two verified results')
    const byPlayer = Object.fromEntries(state.rpcCalls.map((call) => [call.p_player_id, call]))
    assert.equal(byPlayer[PLAYER_ONE.id].p_opponent_id, PLAYER_TWO.id)
    assert.equal(byPlayer[PLAYER_TWO.id].p_opponent_id, PLAYER_ONE.id)
    assert.equal(byPlayer[PLAYER_ONE.id].p_match_id, byPlayer[PLAYER_TWO.id].p_match_id)
  } finally {
    for (const socket of sockets) socket.terminate()
    await app.close()
  }
})

test('queued ranked players are paired once their widening rating windows overlap', async () => {
  const state = newFakeState({ ratings: { [PLAYER_ONE.id]: 1000, [PLAYER_TWO.id]: 1600 } })
  const { app, port } = await startSupabaseServer(state, { matchmakingSweepMs: 25 })
  const sockets: WebSocket[] = []
  const realNow = Date.now
  try {
    const first = await connect(port, PLAYER_ONE.token)
    const second = await connect(port, PLAYER_TWO.token)
    sockets.push(first, second)
    for (const [socket, name] of [[first, 'First'], [second, 'Second']] as const) {
      const queued = nextMessage(socket, 'matchmaking:queued')
      socket.send(JSON.stringify({ type: 'matchmaking:join', payload: { deck: createTestDeck(name), mode: 'ranked' } }))
      await queued
    }
    // 600 points apart: no match until a minute of waiting widens the window to 750.
    const joined = nextMessage(first, 'room:joined')
    Date.now = () => realNow() + 60_000
    assert.equal(typeof (await joined).code, 'string')
  } finally {
    Date.now = realNow
    for (const socket of sockets) socket.terminate()
    await app.close()
  }
})

test('players are told when their verified result could not be saved', async () => {
  const state = newFakeState({ rpcFailuresBeforeSuccess: Infinity })
  const { app, port } = await startSupabaseServer(state, { matchRetryDelaysMs: [0] })
  const originalError = console.error
  console.error = () => {}
  let sockets: WebSocket[] = []
  try {
    const first = await connect(port, PLAYER_ONE.token)
    const second = await connect(port, PLAYER_TWO.token)
    sockets = [first, second]
    const firstError = nextMessage(first, 'account:error')
    const secondError = nextMessage(second, 'account:error')
    const createdPromise = nextMessage(first, 'room:created')
    first.send(JSON.stringify({ type: 'room:create', payload: { deck: createTestDeck('First') } }))
    const created = await createdPromise
    const started = nextMessage(first, 'duel:state')
    second.send(JSON.stringify({ type: 'room:join', payload: { code: created.code, deck: createTestDeck('Second') } }))
    await started
    first.send(JSON.stringify({ type: 'duel:action', payload: { action: 'surrender' } }))
    const errors = await Promise.all([firstError, secondError])
    for (const error of errors) assert.match(String(error.message), /could not be saved/)
    assert.equal(state.rpcCalls.length, 4)
  } finally {
    console.error = originalError
    for (const socket of sockets) socket.terminate()
    await app.close()
  }
})
