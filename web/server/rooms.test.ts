import assert from 'node:assert/strict'
import test from 'node:test'
import WebSocket from 'ws'
import { createEmptyDeck } from '../src/domain/decks.ts'
import type { Deck } from '../src/domain/decks.ts'
import type { CardDefinition } from '../src/domain/cards.ts'
import { createDuel, type DuelState } from '../src/domain/duel.ts'
import type { MatchRecord } from '../src/domain/matches.ts'
import { createDuelServer } from './index.ts'
import { projectDuelState, projectSpectatorState } from './rooms.ts'
import { SupabaseIntegration } from './supabase.ts'

interface ServerMessage {
  type: string
  payload: Record<string, unknown>
}

const cardList: CardDefinition[] = Array.from({ length: 16 }, (_, index) => ({
  id: 7000 + index,
  name: `Private card ${index + 1}`,
  type: 'Normal Monster',
  description: `Private description for owner ${index + 1}.`,
  attack: 1000 + index * 100,
  defense: 1000,
  level: 4,
  race: 'Warrior',
  attribute: 'EARTH',
}))

function createTestDeck(owner: string): Deck {
  const deck = createEmptyDeck(owner)
  deck.main = [
    ...cardList.slice(0, 12).flatMap((card) => [
      { ...card, name: `${owner} ${card.name}` },
      { ...card, name: `${owner} ${card.name}` },
      { ...card, name: `${owner} ${card.name}` },
    ]),
    ...cardList.slice(12, 16).map((card) => ({ ...card, name: `${owner} ${card.name}` })),
  ]
  return deck
}

function connect(port: number, cookie?: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const url = `ws://127.0.0.1:${port}/ws`
    const socket = cookie
      ? new WebSocket(url, { headers: { cookie } })
      : new WebSocket(url)
    socket.once('open', () => resolve(socket))
    socket.once('error', reject)
  })
}

async function registerAccount(
  port: number,
  username: string,
): Promise<{ cookie: string; username: string }> {
  const baseUrl = `http://127.0.0.1:${port}`
  const response = await fetch(`${baseUrl}/api/account/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ username, password: 'a sufficiently long password' }),
  })
  assert.equal(response.status, 201)
  const cookie = response.headers.get('set-cookie')?.split(';', 1)[0]
  assert.ok(cookie)
  return { cookie, username }
}

function nextMessage(socket: WebSocket, type: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off('message', onMessage)
      reject(new Error(`Timed out waiting for ${type}.`))
    }, 3000)
    const onMessage = (data: WebSocket.RawData) => {
      const message = JSON.parse(data.toString()) as ServerMessage
      if (message.type !== type) return
      clearTimeout(timeout)
      socket.off('message', onMessage)
      resolve(message.payload)
    }
    socket.on('message', onMessage)
  })
}

async function applyOnlineAction(
  actionSocket: WebSocket,
  first: WebSocket,
  second: WebSocket,
  action: string,
  payload: Record<string, unknown> = {},
): Promise<[Record<string, unknown>, Record<string, unknown>]> {
  const firstState = nextMessage(first, 'duel:state')
  const secondState = nextMessage(second, 'duel:state')
  actionSocket.send(JSON.stringify({
    type: 'duel:action',
    payload: { action, ...payload },
  }))
  return Promise.all([firstState, secondState])
}

function nextExpiredDuel(socket: WebSocket): Promise<{ state: DuelState; turnRemainingMs: unknown }> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off('message', onMessage)
      reject(new Error('Timed out waiting for the turn clock to expire.'))
    }, 3000)
    const onMessage = (data: WebSocket.RawData) => {
      const message = JSON.parse(data.toString()) as ServerMessage
      if (message.type !== 'duel:state' || !message.payload.state) return
      const state = message.payload.state as DuelState
      if (!state.gameOver || !state.logs[0]?.includes('ran out of time')) return
      clearTimeout(timeout)
      socket.off('message', onMessage)
      resolve({ state, turnRemainingMs: message.payload.turnRemainingMs })
    }
    socket.on('message', onMessage)
  })
}

async function openServer(
  resolveDeck: (deck: Deck) => Promise<Deck> = async (deck) => deck,
  turnDurationMs?: number,
  reconnectGraceMs?: number,
) {
  const app = createDuelServer({
    staticRoot: null,
    resolveDeck,
    turnDurationMs,
    reconnectGraceMs,
    databasePath: ':memory:',
    // SQLite-mode tests must not pick up Supabase settings from the developer's shell.
    supabase: new SupabaseIntegration({ client: null }),
  })
  const port = await app.listen(0, '127.0.0.1')
  return { app, port }
}

function stopSockets(sockets: WebSocket[]): void {
  for (const socket of sockets) socket.terminate()
}

test('the authoritative turn clock awards the opponent a win on timeout', async () => {
  const { app, port } = await openServer(async (deck) => deck, 100)
  const sockets: WebSocket[] = []
  try {
    const first = await connect(port)
    sockets.push(first)
    const createdPromise = nextMessage(first, 'room:created')
    first.send(JSON.stringify({ type: 'room:create', payload: { deck: createTestDeck('First') } }))
    const created = await createdPromise

    const second = await connect(port)
    sockets.push(second)
    const firstExpiredPromise = nextExpiredDuel(first)
    const secondExpiredPromise = nextExpiredDuel(second)
    const firstInitialStatePromise = nextMessage(first, 'duel:state')
    const joinedPromise = nextMessage(second, 'room:joined')
    second.send(JSON.stringify({
      type: 'room:join',
      payload: { code: created.code, deck: createTestDeck('Second') },
    }))
    await joinedPromise
    const firstInitialState = await firstInitialStatePromise
    const activeSeat = (firstInitialState.state as DuelState).currentPlayer

    const [firstResult, secondResult] = await Promise.all([
      firstExpiredPromise,
      secondExpiredPromise,
    ])
    assert.equal(firstResult.state.winner, activeSeat === 0 ? 1 : 0)
    assert.equal(secondResult.state.winner, activeSeat === 0 ? 0 : 1)
    assert.equal(firstResult.turnRemainingMs, null)
    assert.match(firstResult.state.logs[0], /ran out of time/)
  } finally {
    stopSockets(sockets)
    await app.close()
  }
})

test('authenticated duelists use account names and have results saved to both accounts', async () => {
  const { app, port } = await openServer(async (deck) => deck)
  const sockets: WebSocket[] = []
  try {
    const firstAccount = await registerAccount(port, 'OnlineFirst')
    const secondAccount = await registerAccount(port, 'OnlineSecond')
    const first = await connect(port, firstAccount.cookie)
    const second = await connect(port, secondAccount.cookie)
    sockets.push(first, second)

    const createdPromise = nextMessage(first, 'room:created')
    first.send(JSON.stringify({
      type: 'room:create',
      payload: { deck: createTestDeck('First') },
    }))
    const created = await createdPromise
    assert.equal(typeof created.matchId, 'string')

    const duplicateSocket = await connect(port, firstAccount.cookie)
    sockets.push(duplicateSocket)
    const duplicateErrorPromise = nextMessage(duplicateSocket, 'duel:error')
    duplicateSocket.send(JSON.stringify({
      type: 'room:create',
      payload: { deck: createTestDeck('Duplicate') },
    }))
    const duplicateError = await duplicateErrorPromise
    assert.match(String(duplicateError.message), /already in a room/)

    const firstInitialStatePromise = nextMessage(first, 'duel:state')
    const secondInitialStatePromise = nextMessage(second, 'duel:state')
    const joinedPromise = nextMessage(second, 'room:joined')
    second.send(JSON.stringify({
      type: 'room:join',
      payload: { code: created.code, deck: createTestDeck('Second') },
    }))
    await joinedPromise
    const [firstInitial, secondInitial] = await Promise.all([
      firstInitialStatePromise,
      secondInitialStatePromise,
    ])
    const firstView = firstInitial.state as DuelState
    const secondView = secondInitial.state as DuelState
    assert.equal(firstView.players[0].name, firstAccount.username)
    assert.equal(firstView.players[1].name, secondAccount.username)
    assert.equal(secondView.players[0].name, secondAccount.username)
    assert.equal(secondView.players[1].name, firstAccount.username)

    const [firstFinished, secondFinished] = await applyOnlineAction(
      first,
      first,
      second,
      'surrender',
    )
    assert.equal((firstFinished.state as DuelState).gameOver, true)
    assert.equal((secondFinished.state as DuelState).gameOver, true)

    const baseUrl = `http://127.0.0.1:${port}`
    const [firstHistoryResponse, secondHistoryResponse] = await Promise.all([
      fetch(`${baseUrl}/api/account/matches`, { headers: { cookie: firstAccount.cookie } }),
      fetch(`${baseUrl}/api/account/matches`, { headers: { cookie: secondAccount.cookie } }),
    ])
    assert.equal(firstHistoryResponse.status, 200)
    assert.equal(secondHistoryResponse.status, 200)
    const firstHistory = await firstHistoryResponse.json() as { matches: MatchRecord[] }
    const secondHistory = await secondHistoryResponse.json() as { matches: MatchRecord[] }
    const firstMatch = firstHistory.matches.find((match) => match.id === created.matchId)
    const secondMatch = secondHistory.matches.find((match) => match.id === created.matchId)
    assert.ok(firstMatch)
    assert.ok(secondMatch)
    assert.equal(firstMatch.opponent, secondAccount.username)
    assert.equal(secondMatch.opponent, firstAccount.username)
    assert.equal(firstMatch.outcome, 'loss')
    assert.equal(secondMatch.outcome, 'win')

    const forgedHistoryMatch = {
      id: 'online:unverified-result',
      mode: 'online',
      opponent: 'Imaginary duelist',
      outcome: 'win',
      turns: 1,
      completedAt: Date.now() + 1,
    }
    const syncResponse = await fetch(`${baseUrl}/api/account/matches`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: baseUrl,
        cookie: firstAccount.cookie,
      },
      body: JSON.stringify({ matches: [forgedHistoryMatch] }),
    })
    assert.equal(syncResponse.status, 200)

    const leaderboardResponse = await fetch(`${baseUrl}/api/leaderboard`)
    assert.equal(leaderboardResponse.status, 200)
    const leaderboard = await leaderboardResponse.json() as {
      entries: Array<{
        rank: number
        username: string
        matches: number
        wins: number
        losses: number
        draws: number
      }>
    }
    // A private room is unrated: it is in both histories but not on the leaderboard.
    assert.deepEqual(leaderboard.entries, [])

    const rematchCreatedPromise = nextMessage(duplicateSocket, 'room:created')
    duplicateSocket.send(JSON.stringify({
      type: 'room:create',
      payload: { deck: createTestDeck('First rematch') },
    }))
    assert.ok(await rematchCreatedPromise)
  } finally {
    stopSockets(sockets)
    await app.close()
  }
})

test('the turn clock pauses while a player reconnects and resumes with remaining time', async () => {
  const { app, port } = await openServer(async (deck) => deck, 600)
  const sockets: WebSocket[] = []
  try {
    const first = await connect(port)
    sockets.push(first)
    const createdPromise = nextMessage(first, 'room:created')
    first.send(JSON.stringify({ type: 'room:create', payload: { deck: createTestDeck('First') } }))
    const created = await createdPromise

    const second = await connect(port)
    sockets.push(second)
    const joinedPromise = nextMessage(second, 'room:joined')
    const firstInitialStatePromise = nextMessage(first, 'duel:state')
    const secondInitialStatePromise = nextMessage(second, 'duel:state')
    const expiredPromise = nextExpiredDuel(first)
    second.send(JSON.stringify({
      type: 'room:join',
      payload: { code: created.code, deck: createTestDeck('Second') },
    }))
    const joined = await joinedPromise
    const [firstInitialState, secondInitialState] = await Promise.all([
      firstInitialStatePromise,
      secondInitialStatePromise,
    ])
    const activeSeat = (firstInitialState.state as DuelState).currentPlayer
    assert.equal(typeof firstInitialState.turnRemainingMs, 'number')
    assert.equal(typeof secondInitialState.turnRemainingMs, 'number')

    await new Promise((resolve) => setTimeout(resolve, 150))
    const disconnectedPromise = nextMessage(first, 'room:opponent-disconnected')
    const pausedStatePromise = nextMessage(first, 'duel:state')
    second.close()
    await disconnectedPromise
    const pausedState = await pausedStatePromise
    assert.equal(pausedState.turnRemainingMs, null)
    assert.equal((pausedState.state as DuelState).gameOver, false)

    const resultDuringDisconnect = await Promise.race([
      expiredPromise.then(() => 'expired'),
      new Promise<'paused'>((resolve) => setTimeout(() => resolve('paused'), 650)),
    ])
    assert.equal(resultDuringDisconnect, 'paused')

    const reconnected = await connect(port)
    sockets.push(reconnected)
    const resumedPromise = nextMessage(reconnected, 'room:resumed')
    const restartedStatePromise = nextMessage(reconnected, 'duel:state')
    const opponentBackPromise = nextMessage(first, 'room:opponent-reconnected')
    reconnected.send(JSON.stringify({
      type: 'room:resume',
      payload: { code: created.code, token: joined.token },
    }))
    await resumedPromise
    const restartedState = await restartedStatePromise
    await opponentBackPromise
    assert.equal(typeof restartedState.turnRemainingMs, 'number')

    const expiredState = await expiredPromise
    assert.equal(expiredState.state.winner, activeSeat === 0 ? 1 : 0)
  } finally {
    stopSockets(sockets)
    await app.close()
  }
})

test('reconnect time is one budget per match, so repeated drops cannot stall the duel', async () => {
  const { app, port } = await openServer(async (deck) => deck, 60_000, 500)
  const sockets: WebSocket[] = []
  try {
    const first = await connect(port)
    sockets.push(first)
    const createdPromise = nextMessage(first, 'room:created')
    first.send(JSON.stringify({ type: 'room:create', payload: { deck: createTestDeck('First') } }))
    const created = await createdPromise
    const second = await connect(port)
    sockets.push(second)
    const joinedPromise = nextMessage(second, 'room:joined')
    const startedPromise = nextMessage(first, 'duel:state')
    second.send(JSON.stringify({ type: 'room:join', payload: { code: created.code, deck: createTestDeck('Second') } }))
    const joined = await joinedPromise
    await startedPromise

    // The first drop spends about 300 ms of the 500 ms budget.
    const firstDrop = nextMessage(first, 'room:opponent-disconnected')
    second.close()
    await firstDrop
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 300))
    const resumer = await connect(port)
    sockets.push(resumer)
    const resumed = nextMessage(resumer, 'room:resumed')
    resumer.send(JSON.stringify({ type: 'room:resume', payload: { code: created.code, token: joined.token } }))
    await resumed

    // The second drop gets only what is left, not a fresh 500 ms.
    const closed = nextMessage(first, 'room:closed')
    const droppedAt = Date.now()
    resumer.close()
    assert.match(String((await closed).reason), /did not reconnect in time/)
    assert.ok(Date.now() - droppedAt < 400, 'the forfeit used the remaining budget')
  } finally {
    stopSockets(sockets)
    await app.close()
  }
})

test('a connection that floods messages is refused and then disconnected', async () => {
  const { app, port } = await openServer()
  let socket: WebSocket | null = null
  try {
    socket = await connect(port)
    const errors: string[] = []
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString()) as { type: string; payload: { message?: string } }
      if (message.type === 'duel:error') errors.push(String(message.payload.message))
    })
    const closed = new Promise<number>((resolveClose) => socket?.once('close', resolveClose))
    for (let index = 0; index < 61; index += 1) {
      socket.send(JSON.stringify({ type: 'room:spectate', payload: { code: 'ZZZZZZ' } }))
    }
    assert.equal(await closed, 1008)
    assert.ok(errors.some((message) => /Too many requests/.test(message)))
  } finally {
    socket?.terminate()
    await app.close()
  }
})

test('room creation stores resolver-provided canonical card definitions', async () => {
  const canonicalById = new Map(cardList.map((card) => [card.id, card]))
  const { app, port } = await openServer(async (deck) => ({
    ...deck,
    main: deck.main.map((card) => {
      const canonical = canonicalById.get(card.id)
      if (!canonical) throw new Error(`Unknown test card ID ${card.id}.`)
      return canonical
    }),
  }))
  const sockets: WebSocket[] = []
  try {
    const first = await connect(port)
    sockets.push(first)
    const forgedDeck = createTestDeck('First')
    forgedDeck.main = forgedDeck.main.map((card) => ({
      ...card,
      name: 'Forged card',
      attack: 99999,
    }))
    const createdPromise = nextMessage(first, 'room:created')
    first.send(JSON.stringify({ type: 'room:create', payload: { deck: forgedDeck } }))
    const created = await createdPromise

    const second = await connect(port)
    sockets.push(second)
    const joinedPromise = nextMessage(second, 'room:joined')
    const firstStatePromise = nextMessage(first, 'duel:state')
    const secondStatePromise = nextMessage(second, 'duel:state')
    second.send(JSON.stringify({
      type: 'room:join',
      payload: { code: created.code, deck: createTestDeck('Second') },
    }))
    await joinedPromise
    const firstState = (await firstStatePromise).state as DuelState
    await secondStatePromise

    for (const card of firstState.players[0].hand) {
      const canonical = canonicalById.get(card.definition.id)
      assert.ok(canonical)
      assert.equal(card.definition.name, canonical.name)
      assert.equal(card.definition.attack, canonical.attack)
    }
  } finally {
    stopSockets(sockets)
    await app.close()
  }
})

test('casual matchmaking pairs verified decks into a server-owned duel', async () => {
  const { app, port } = await openServer()
  const sockets: WebSocket[] = []
  try {
    const first = await connect(port)
    sockets.push(first)
    const queuedPromise = nextMessage(first, 'matchmaking:queued')
    first.send(JSON.stringify({
      type: 'matchmaking:join',
      payload: { deck: createTestDeck('First') },
    }))
    await queuedPromise

    const second = await connect(port)
    sockets.push(second)
    const firstJoinedPromise = nextMessage(first, 'room:joined')
    const secondJoinedPromise = nextMessage(second, 'room:joined')
    const firstStatePromise = nextMessage(first, 'duel:state')
    const secondStatePromise = nextMessage(second, 'duel:state')
    second.send(JSON.stringify({
      type: 'matchmaking:join',
      payload: { deck: createTestDeck('Second') },
    }))

    const [firstJoined, secondJoined, firstMessage, secondMessage] = await Promise.all([
      firstJoinedPromise,
      secondJoinedPromise,
      firstStatePromise,
      secondStatePromise,
    ])
    assert.equal(firstJoined.code, secondJoined.code)
    assert.equal(firstJoined.seat, 0)
    assert.equal(secondJoined.seat, 1)
    assert.equal((firstMessage.state as DuelState).players[0].hand[0].definition.name.startsWith('First '), true)
    assert.equal((secondMessage.state as DuelState).players[0].hand[0].definition.name.startsWith('Second '), true)
  } finally {
    stopSockets(sockets)
    await app.close()
  }
})

test('ranked matchmaking rejects anonymous players and separates queue modes', async () => {
  const { app, port } = await openServer()
  const sockets: WebSocket[] = []
  try {
    const anonymous = await connect(port)
    sockets.push(anonymous)
    const rankedErrorPromise = nextMessage(anonymous, 'duel:error')
    anonymous.send(JSON.stringify({
      type: 'matchmaking:join',
      payload: { deck: createTestDeck('Anonymous'), mode: 'ranked' },
    }))
    const rankedError = await rankedErrorPromise
    assert.match(String(rankedError.message), /Sign in before joining ranked matchmaking/)

    const firstAccount = await registerAccount(port, 'RankedFirst')
    const secondAccount = await registerAccount(port, 'RankedSecond')
    const first = await connect(port, firstAccount.cookie)
    const second = await connect(port, secondAccount.cookie)
    sockets.push(first, second)

    const firstQueuedPromise = nextMessage(first, 'matchmaking:queued')
    first.send(JSON.stringify({
      type: 'matchmaking:join',
      payload: { deck: createTestDeck('Ranked First'), mode: 'ranked' },
    }))
    const firstQueued = await firstQueuedPromise
    assert.equal(firstQueued.mode, 'ranked')

    const firstJoinedPromise = nextMessage(first, 'room:joined')
    const secondJoinedPromise = nextMessage(second, 'room:joined')
    second.send(JSON.stringify({
      type: 'matchmaking:join',
      payload: { deck: createTestDeck('Ranked Second'), mode: 'ranked' },
    }))
    const [firstJoined, secondJoined] = await Promise.all([
      firstJoinedPromise,
      secondJoinedPromise,
    ])
    assert.equal(firstJoined.code, secondJoined.code)
  } finally {
    stopSockets(sockets)
    await app.close()
  }
})

test('cancelling matchmaking removes a player before the next pair is formed', async () => {
  const { app, port } = await openServer()
  const sockets: WebSocket[] = []
  try {
    const cancelled = await connect(port)
    sockets.push(cancelled)
    const cancelledQueuedPromise = nextMessage(cancelled, 'matchmaking:queued')
    cancelled.send(JSON.stringify({
      type: 'matchmaking:join',
      payload: { deck: createTestDeck('Cancelled') },
    }))
    await cancelledQueuedPromise
    const cancellationPromise = nextMessage(cancelled, 'matchmaking:cancelled')
    cancelled.send(JSON.stringify({ type: 'matchmaking:cancel', payload: {} }))
    await cancellationPromise

    const first = await connect(port)
    const second = await connect(port)
    sockets.push(first, second)
    const firstQueuedPromise = nextMessage(first, 'matchmaking:queued')
    first.send(JSON.stringify({
      type: 'matchmaking:join',
      payload: { deck: createTestDeck('First') },
    }))
    await firstQueuedPromise

    const firstJoinedPromise = nextMessage(first, 'room:joined')
    const secondJoinedPromise = nextMessage(second, 'room:joined')
    second.send(JSON.stringify({
      type: 'matchmaking:join',
      payload: { deck: createTestDeck('Second') },
    }))
    const [firstJoined, secondJoined] = await Promise.all([
      firstJoinedPromise,
      secondJoinedPromise,
    ])
    assert.equal(firstJoined.code, secondJoined.code)
    assert.equal(firstJoined.seat, 0)
    assert.equal(secondJoined.seat, 1)
  } finally {
    stopSockets(sockets)
    await app.close()
  }
})

test('private rooms start server-owned duels and redact hidden opponent cards', async () => {
  const { app, port } = await openServer()
  const sockets: WebSocket[] = []
  try {
    const first = await connect(port)
    sockets.push(first)
    const createdPromise = nextMessage(first, 'room:created')
    first.send(JSON.stringify({ type: 'room:create', payload: { deck: createTestDeck('First') } }))
    const created = await createdPromise
    const code = created.code as string
    assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/)
    assert.equal(typeof created.token, 'string')

    const second = await connect(port)
    sockets.push(second)
    const joinedPromise = nextMessage(second, 'room:joined')
    const firstStatePromise = nextMessage(first, 'duel:state')
    const secondStatePromise = nextMessage(second, 'duel:state')
    second.send(JSON.stringify({
      type: 'room:join',
      payload: { code, deck: createTestDeck('Second') },
    }))
    const joined = await joinedPromise
    const [firstState, secondState] = await Promise.all([firstStatePromise, secondStatePromise])
    assert.equal(typeof joined.token, 'string')

    const projectedSecond = secondState.state as DuelState
    assert.equal(projectedSecond.players[0].hand.length, 5)
    assert.equal(projectedSecond.players[0].hand[0].definition.name.startsWith('Second '), true)
    assert.equal(projectedSecond.players[1].hand[0].definition.name, 'Hidden card')
    assert.equal(JSON.stringify(projectedSecond).includes('First Private card'), false)

    let firstDuelState = firstState.state as DuelState
    const activeSeat = firstDuelState.currentPlayer
    const activeSocket = activeSeat === 0 ? first : second
    const inactiveSocket = activeSeat === 0 ? second : first
    let secondDuelState = projectedSecond
    for (let phaseIndex = 0; phaseIndex < 2; phaseIndex += 1) {
      const [updatedFirst, updatedSecond] = await applyOnlineAction(
        activeSocket,
        first,
        second,
        'phase',
      )
      firstDuelState = updatedFirst.state as DuelState
      secondDuelState = updatedSecond.state as DuelState
    }
    const activeState = activeSocket === first ? firstDuelState : secondDuelState
    const summonCard = activeState.players[0].hand[0]
    const firstAfterSummonPromise = nextMessage(first, 'duel:state')
    const secondAfterSummonPromise = nextMessage(second, 'duel:state')
    activeSocket.send(JSON.stringify({
      type: 'duel:action',
      payload: { action: 'summon', cardUid: summonCard.uid, tributeUids: [] },
    }))
    const [afterSummonFirst, afterSummonSecond] = await Promise.all([
      firstAfterSummonPromise,
      secondAfterSummonPromise,
    ])
    const opponentView = afterSummonSecond.state as DuelState
    const activeViewAfterSummon = activeSeat === 0
      ? afterSummonFirst.state as DuelState
      : opponentView
    const inactiveViewAfterSummon = activeSeat === 0
      ? opponentView
      : afterSummonFirst.state as DuelState
    assert.equal(activeViewAfterSummon.players[0].monsters.length, 1)
    assert.equal(
      inactiveViewAfterSummon.players[1].monsters[0].definition.name,
      summonCard.definition.name,
    )

    const rejectedAction = nextMessage(inactiveSocket, 'duel:error')
    inactiveSocket.send(JSON.stringify({ type: 'duel:action', payload: { action: 'phase' } }))
    assert.match(String((await rejectedAction).message), /not your turn/)

    firstDuelState = afterSummonFirst.state as DuelState
    secondDuelState = afterSummonSecond.state as DuelState
    let activeStateAfterSummon = activeSocket === first ? firstDuelState : secondDuelState
    while (activeStateAfterSummon.phase !== 'end') {
      const [updatedFirst, updatedSecond] = await applyOnlineAction(
        activeSocket,
        first,
        second,
        'phase',
      )
      firstDuelState = updatedFirst.state as DuelState
      secondDuelState = updatedSecond.state as DuelState
      activeStateAfterSummon = activeSocket === first ? firstDuelState : secondDuelState
    }
    const firstAfterEndPromise = nextMessage(first, 'duel:state')
    const secondAfterEndPromise = nextMessage(second, 'duel:state')
    activeSocket.send(JSON.stringify({ type: 'duel:action', payload: { action: 'end' } }))
    const [, stateForSecond] = await Promise.all([firstAfterEndPromise, secondAfterEndPromise])
    const stateAfterEnd = stateForSecond.state as DuelState
    assert.equal(stateAfterEnd.players[stateAfterEnd.currentPlayer].hand.length, 6)
  } finally {
    stopSockets(sockets)
    await app.close()
  }
})

test('a player may surrender from either seat, including during the opponent turn', async () => {
  const { app, port } = await openServer()
  const sockets: WebSocket[] = []
  try {
    const first = await connect(port)
    sockets.push(first)
    const createdPromise = nextMessage(first, 'room:created')
    first.send(JSON.stringify({ type: 'room:create', payload: { deck: createTestDeck('First') } }))
    const created = await createdPromise

    const second = await connect(port)
    sockets.push(second)
    const firstStatePromise = nextMessage(first, 'duel:state')
    const secondStatePromise = nextMessage(second, 'duel:state')
    const joinedPromise = nextMessage(second, 'room:joined')
    second.send(JSON.stringify({
      type: 'room:join',
      payload: { code: created.code, deck: createTestDeck('Second') },
    }))
    await joinedPromise
    const [firstInitial, secondInitial] = await Promise.all([
      firstStatePromise,
      secondStatePromise,
    ])
    const activeSeat = (firstInitial.state as DuelState).currentPlayer
    assert.equal((secondInitial.state as DuelState).currentPlayer, activeSeat === 0 ? 1 : 0)
    const surrenderingSeat = activeSeat === 0 ? 1 : 0
    const surrenderingSocket = surrenderingSeat === 0 ? first : second
    const surrenderingResultPromise = nextMessage(surrenderingSocket, 'duel:state')
    const opponentResultPromise = nextMessage(surrenderingSeat === 0 ? second : first, 'duel:state')
    surrenderingSocket.send(JSON.stringify({
      type: 'duel:action',
      payload: { action: 'surrender' },
    }))
    const [surrendered, opponentResult] = await Promise.all([
      surrenderingResultPromise,
      opponentResultPromise,
    ])
    const surrenderedState = surrendered.state as DuelState
    assert.equal(surrenderedState.gameOver, true)
    assert.equal(surrenderedState.phase, 'finished')
    assert.equal(surrenderedState.winner, 1)
    assert.match(surrenderedState.logs[0], /surrenders/)
    assert.equal((opponentResult.state as DuelState).winner, 0)
  } finally {
    stopSockets(sockets)
    await app.close()
  }
})

test('online duelists can change a monster position through the validated server action', async () => {
  const { app, port } = await openServer()
  const sockets: WebSocket[] = []
  try {
    const first = await connect(port)
    sockets.push(first)
    const createdPromise = nextMessage(first, 'room:created')
    first.send(JSON.stringify({ type: 'room:create', payload: { deck: createTestDeck('First') } }))
    const created = await createdPromise

    const second = await connect(port)
    sockets.push(second)
    const firstInitialPromise = nextMessage(first, 'duel:state')
    const secondInitialPromise = nextMessage(second, 'duel:state')
    const joinedPromise = nextMessage(second, 'room:joined')
    second.send(JSON.stringify({
      type: 'room:join',
      payload: { code: created.code, deck: createTestDeck('Second') },
    }))
    await joinedPromise
    const [firstInitial, secondInitial] = await Promise.all([
      firstInitialPromise,
      secondInitialPromise,
    ])
    let firstUpdate = firstInitial
    let secondUpdate = secondInitial
    let firstView = firstUpdate.state as DuelState
    const activeSocket = firstView.currentPlayer === 0 ? first : second
    const waitingSocket = activeSocket === first ? second : first
    let secondView = secondUpdate.state as DuelState
    for (let phaseIndex = 0; phaseIndex < 2; phaseIndex += 1) {
      const [updatedFirst, updatedSecond] = await applyOnlineAction(
        activeSocket,
        first,
        second,
        'phase',
      )
      firstUpdate = updatedFirst
      secondUpdate = updatedSecond
      firstView = firstUpdate.state as DuelState
      secondView = secondUpdate.state as DuelState
    }
    const activeInitialView = activeSocket === first ? firstView : secondView
    const cardUid = activeInitialView.players[0].hand[0].uid

    ;[firstUpdate, secondUpdate] = await applyOnlineAction(activeSocket, first, second, 'summon', {
      cardUid,
      tributeUids: [],
    })
    firstView = firstUpdate.state as DuelState
    secondView = secondUpdate.state as DuelState
    let activeState = activeSocket === first ? firstView : secondView
    while (activeState.phase !== 'end') {
      ;[firstUpdate, secondUpdate] = await applyOnlineAction(activeSocket, first, second, 'phase')
      firstView = firstUpdate.state as DuelState
      secondView = secondUpdate.state as DuelState
      activeState = activeSocket === first ? firstView : secondView
    }
    ;[firstUpdate, secondUpdate] = await applyOnlineAction(activeSocket, first, second, 'end')
    firstView = firstUpdate.state as DuelState
    secondView = secondUpdate.state as DuelState

    activeState = waitingSocket === first ? firstView : secondView
    while (activeState.phase !== 'end') {
      ;[firstUpdate, secondUpdate] = await applyOnlineAction(waitingSocket, first, second, 'phase')
      firstView = firstUpdate.state as DuelState
      secondView = secondUpdate.state as DuelState
      activeState = waitingSocket === first ? firstView : secondView
    }
    ;[firstUpdate, secondUpdate] = await applyOnlineAction(waitingSocket, first, second, 'end')
    firstView = firstUpdate.state as DuelState
    secondView = secondUpdate.state as DuelState

    activeState = activeSocket === first ? firstView : secondView
    while (activeState.phase !== 'main1') {
      ;[firstUpdate, secondUpdate] = await applyOnlineAction(activeSocket, first, second, 'phase')
      firstView = firstUpdate.state as DuelState
      secondView = secondUpdate.state as DuelState
      activeState = activeSocket === first ? firstView : secondView
    }
    ;[firstUpdate, secondUpdate] = await applyOnlineAction(activeSocket, first, second, 'position', {
      cardUid,
    })
    const activeAfterPosition = activeSocket === first ? firstUpdate : secondUpdate
    const waitingAfterPosition = waitingSocket === first ? firstUpdate : secondUpdate
    const activePositionState = activeAfterPosition.state as DuelState
    const waitingState = waitingAfterPosition.state as DuelState
    assert.equal(activePositionState.players[0].monsters[0].position, 'defense')
    assert.equal(waitingState.players[1].monsters[0].position, 'defense')
    assert.equal(activePositionState.players[0].monsters[0].positionChangedTurn, activePositionState.turn)
  } finally {
    stopSockets(sockets)
    await app.close()
  }
})

test('spectators receive live public states but cannot see hidden cards or send duel actions', async () => {
  const { app, port } = await openServer()
  const sockets: WebSocket[] = []
  try {
    const first = await connect(port)
    sockets.push(first)
    const createdPromise = nextMessage(first, 'room:created')
    first.send(JSON.stringify({ type: 'room:create', payload: { deck: createTestDeck('First') } }))
    const created = await createdPromise

    const second = await connect(port)
    sockets.push(second)
    const firstInitialPromise = nextMessage(first, 'duel:state')
    const secondInitialPromise = nextMessage(second, 'duel:state')
    const joinedPromise = nextMessage(second, 'room:joined')
    second.send(JSON.stringify({
      type: 'room:join',
      payload: { code: created.code, deck: createTestDeck('Second') },
    }))
    await joinedPromise
    const [firstInitial, secondInitial] = await Promise.all([
      firstInitialPromise,
      secondInitialPromise,
    ])
    const spectator = await connect(port)
    sockets.push(spectator)
    const spectatingPromise = nextMessage(spectator, 'room:spectating')
    const initialSpectatorStatePromise = nextMessage(spectator, 'duel:state')
    spectator.send(JSON.stringify({
      type: 'room:spectate',
      payload: { code: created.code },
    }))
    await spectatingPromise
    const initialSpectatorState = await initialSpectatorStatePromise
    const spectatorState = initialSpectatorState.state as DuelState
    assert.equal(spectatorState.players[0].hand[0].definition.name, 'Hidden card')
    assert.equal(spectatorState.players[1].hand[0].definition.name, 'Hidden card')
    assert.equal(spectatorState.players[0].deck[0].definition.name, 'Hidden card')
    assert.equal(spectatorState.players[1].deck[0].definition.name, 'Hidden card')

    let firstUpdate = firstInitial
    let secondUpdate = secondInitial
    let firstView = firstUpdate.state as DuelState
    const activeSocket = firstView.currentPlayer === 0 ? first : second
    let secondView = secondUpdate.state as DuelState
    for (let phaseIndex = 0; phaseIndex < 2; phaseIndex += 1) {
      const spectatorPhaseState = nextMessage(spectator, 'duel:state')
      ;[firstUpdate, secondUpdate] = await applyOnlineAction(activeSocket, first, second, 'phase')
      await spectatorPhaseState
      firstView = firstUpdate.state as DuelState
      secondView = secondUpdate.state as DuelState
    }
    const activeView = activeSocket === first ? firstView : secondView
    const cardUid = activeView.players[0].hand[0].uid
    const spectatorUpdatePromise = nextMessage(spectator, 'duel:state')
    activeSocket.send(JSON.stringify({
      type: 'duel:action',
      payload: { action: 'set', cardUid, tributeUids: [] },
    }))
    const updatedState = (await spectatorUpdatePromise).state as DuelState
    const faceDown = updatedState.players.flatMap((player) => player.monsters)
    assert.equal(faceDown.length, 1)
    assert.equal(faceDown[0].position, 'set')
    assert.equal(faceDown[0].definition.name, 'Hidden card')

    const rejectedAction = nextMessage(spectator, 'duel:error')
    spectator.send(JSON.stringify({
      type: 'duel:action',
      payload: { action: 'surrender' },
    }))
    assert.match(String((await rejectedAction).message), /Join or create/)
  } finally {
    stopSockets(sockets)
    await app.close()
  }
})

test('resume tokens restore a disconnected seat during the grace period', async () => {
  const { app, port } = await openServer()
  const sockets: WebSocket[] = []
  try {
    const first = await connect(port)
    sockets.push(first)
    const createdPromise = nextMessage(first, 'room:created')
    first.send(JSON.stringify({ type: 'room:create', payload: { deck: createTestDeck('First') } }))
    const created = await createdPromise

    const second = await connect(port)
    sockets.push(second)
    const joinedPromise = nextMessage(second, 'room:joined')
    const firstStatePromise = nextMessage(first, 'duel:state')
    const secondStatePromise = nextMessage(second, 'duel:state')
    second.send(JSON.stringify({
      type: 'room:join',
      payload: { code: created.code, deck: createTestDeck('Second') },
    }))
    const joined = await joinedPromise
    await Promise.all([firstStatePromise, secondStatePromise])

    const disconnectedPromise = nextMessage(first, 'room:opponent-disconnected')
    second.close()
    await disconnectedPromise

    const reconnected = await connect(port)
    sockets.push(reconnected)
    const resumedPromise = nextMessage(reconnected, 'room:resumed')
    const restoredStatePromise = nextMessage(reconnected, 'duel:state')
    const opponentBackPromise = nextMessage(first, 'room:opponent-reconnected')
    reconnected.send(JSON.stringify({
      type: 'room:resume',
      payload: { code: created.code, token: joined.token },
    }))
    const resumed = await resumedPromise
    assert.equal(resumed.seat, 1)
    assert.equal(resumed.opponentConnected, true)
    assert.ok((await restoredStatePromise).state)
    await opponentBackPromise
  } finally {
    stopSockets(sockets)
    await app.close()
  }
})

test('the public state projection hides opponent Set monsters without changing engine state', () => {
  const deck = createTestDeck('Secret')
  const state = createDuel(deck, deck, () => 0.5)
  state.players[0].monsters = [{
    uid: 'secret-set-card',
    definition: deck.main[0],
    position: 'set',
    summonedTurn: 1,
    attackedTurn: null,
    positionChangedTurn: null,
  }]
  const view = projectDuelState(state, 1)
  assert.equal(view.players[1].monsters[0].uid, 'secret-set-card')
  assert.equal(view.players[1].monsters[0].definition.name, 'Hidden card')
  assert.equal(state.players[0].monsters[0].definition.name, deck.main[0].name)
})

test("spectator projection redacts both players' hidden zones", () => {
  const deck = createTestDeck('Secret')
  const state = createDuel(deck, deck, () => 0.5)
  state.players[0].monsters = [{
    uid: 'secret-set-card',
    definition: deck.main[0],
    position: 'set',
    summonedTurn: 1,
    attackedTurn: null,
    positionChangedTurn: null,
  }]

  const view = projectSpectatorState(state)
  assert.equal(view.players[0].hand[0].definition.name, 'Hidden card')
  assert.equal(view.players[1].hand[0].definition.name, 'Hidden card')
  assert.equal(view.players[0].deck[0].definition.name, 'Hidden card')
  assert.equal(view.players[1].deck[0].definition.name, 'Hidden card')
  assert.equal(view.players[0].monsters[0].definition.name, 'Hidden card')
  assert.equal(view.players[0].graveyard.length, state.players[0].graveyard.length)
})
