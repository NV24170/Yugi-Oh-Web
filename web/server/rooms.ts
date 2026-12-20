import { randomBytes } from 'node:crypto'
import type { WebSocket } from 'ws'
import type { CardDefinition } from '../src/domain/cards.ts'
import {
  getDuelSupportIssues,
  isDeck,
  validateDeck,
  type Deck,
} from '../src/domain/decks.ts'
import { resolveTcgDeck } from './card-catalog.ts'
import {
  advancePhase,
  attack,
  changeBattlePosition,
  createDuel,
  endTurn,
  flipSummon,
  normalSummon,
  setMonster,
  surrender,
  type DuelCard,
  type DuelPlayer,
  type DuelState,
  type PlayerId,
} from '../src/domain/duel.ts'
import type { MatchRecord } from '../src/domain/matches.ts'

interface PlayerIdentity {
  id: string
  username: string
  rating?: number
}

interface Seat {
  token: string
  deck: Deck
  identity: PlayerIdentity | null
  socket: WebSocket | null
  disconnectTimer: NodeJS.Timeout | null
  /** Reconnect time left for the whole match, so repeated drops cannot stall the clock forever. */
  disconnectBudgetMs: number
  disconnectedAt: number | null
}

/** Timings that tests shorten; production uses the defaults. */
export interface OnlineRoomsTimings {
  reconnectGraceMs?: number
  matchmakingSweepMs?: number
}

/** How a room was made: only ranked rooms can change ratings. */
type RoomMode = 'private' | 'casual' | 'ranked'

interface Room {
  code: string
  mode: RoomMode
  matchId: string
  seats: [Seat, Seat | null]
  state: DuelState | null
  matchRecorded: [boolean, boolean]
  waitingTimer: NodeJS.Timeout | null
  cleanupTimer: NodeJS.Timeout | null
  turnTimer: NodeJS.Timeout | null
  turnDeadline: number | null
  turnRemainingMs: number
}

interface QueueEntry {
  deck: Deck
  mode: 'casual' | 'ranked'
  rating: number
  queuedAt: number
  timeout: NodeJS.Timeout
}

interface SocketBinding {
  code: string
  seat: PlayerId
}

interface IncomingMessage {
  type: string
  payload: Record<string, unknown>
}

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const RECONNECT_GRACE_MS = 2 * 60 * 1000
const WAITING_ROOM_TTL_MS = 10 * 60 * 1000
const FINISHED_ROOM_TTL_MS = 10 * 60 * 1000
const MAX_ACTIVE_ROOMS = 1000
const MAX_QUEUED_PLAYERS = 2000
/** Messages one connection may send per window; floods are refused, then disconnected. */
const MESSAGE_LIMIT = 30
const MESSAGE_WINDOW_MS = 10_000
const MAX_SPECTATORS_PER_ROOM = 50
const MAX_ACTIVE_SPECTATORS = 2000
const MATCHMAKING_QUEUE_TTL_MS = 2 * 60 * 1000
/** How often queued players are re-paired as their ranked rating windows widen. */
const MATCHMAKING_SWEEP_MS = 5_000
const DEFAULT_TURN_DURATION_MS = 5 * 60 * 1000

const hiddenDefinition: CardDefinition = {
  id: 0,
  name: 'Hidden card',
  type: 'Hidden',
  description: '',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function makeRoomCode(): string {
  const bytes = randomBytes(6)
  return [...bytes]
    .map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length])
    .join('')
}

function makeToken(): string {
  return randomBytes(32).toString('base64url')
}

function hiddenCards(cards: DuelCard[], prefix: string): DuelCard[] {
  return cards.map((_, index) => ({
    uid: `${prefix}-${index}`,
    definition: hiddenDefinition,
  }))
}

function publicPlayer(player: DuelPlayer, viewer: PlayerId, publicId: PlayerId): DuelPlayer {
  if (player.id === viewer) return { ...player, id: publicId }
  return {
    ...player,
    id: publicId,
    deck: hiddenCards(player.deck, `hidden-${publicId}-deck`),
    hand: hiddenCards(player.hand, `hidden-${publicId}-hand`),
    monsters: player.monsters.map((monster) =>
      monster.position === 'set'
        ? { ...monster, definition: hiddenDefinition }
        : monster,
    ),
    graveyard: hiddenCards(player.graveyard, `hidden-${publicId}-graveyard`),
  }
}

export function projectDuelState(state: DuelState, viewer: PlayerId): DuelState {
  const opponent: PlayerId = viewer === 0 ? 1 : 0
  const publicId = (id: PlayerId): PlayerId => id === viewer ? 0 : 1
  const players: [DuelPlayer, DuelPlayer] = [
    publicPlayer(state.players[viewer], viewer, 0),
    publicPlayer(state.players[opponent], viewer, 1),
  ]

  return {
    ...state,
    players,
    currentPlayer: publicId(state.currentPlayer),
    firstPlayer: publicId(state.firstPlayer),
    playerTurns: [state.playerTurns[viewer], state.playerTurns[opponent]],
    winner: state.winner === null ? null : publicId(state.winner),
    logs: [...state.logs],
  }
}

export function projectSpectatorState(state: DuelState): DuelState {
  function publicPlayer(player: DuelPlayer): DuelPlayer {
    return {
      ...player,
      deck: hiddenCards(player.deck, `spectator-${player.id}-deck`),
      hand: hiddenCards(player.hand, `spectator-${player.id}-hand`),
      monsters: player.monsters.map((monster) =>
        monster.position === 'set'
          ? { ...monster, definition: hiddenDefinition }
          : monster,
      ),
    }
  }
  const players: [DuelPlayer, DuelPlayer] = [
    publicPlayer(state.players[0]),
    publicPlayer(state.players[1]),
  ]
  return { ...state, players, logs: [...state.logs] }
}

function validatePracticeDeck(value: unknown): Deck {
  if (!isDeck(value)) throw new Error('Send a valid saved deck to create a room.')
  const issues = [...validateDeck(value), ...getDuelSupportIssues(value)]
  if (issues.length > 0) throw new Error(issues.join(' '))
  if (!value.main.every((card) => card.type === 'Normal Monster')) {
    throw new Error('Private online duels currently support Normal Monsters only.')
  }
  return structuredClone(value)
}

export interface MatchPersistenceContext {
  opponentAccountId: string | null
  /**
   * True only for a ranked game between two different signed-in accounts. Unrated results
   * are kept in the player's history but do not change statistics, rating or standings.
   */
  rated: boolean
}

/**
 * Saves one player's verified result. May return a promise; a rejection is reported to the
 * player, and the result is not submitted again by the room.
 */
export type PersistMatch = (
  accountId: string,
  match: MatchRecord,
  context: MatchPersistenceContext,
) => void | Promise<void>

const MATCH_SAVE_FAILED_MESSAGE = 'The duel ended, but your account match history could not be saved.'

function send(socket: WebSocket | null, type: string, payload: object = {}): void {
  if (!socket || socket.readyState !== 1) return
  socket.send(JSON.stringify({ type, payload }))
}

export class OnlineRooms {
  private readonly rooms = new Map<string, Room>()
  private readonly matchmakingQueue = new Map<WebSocket, QueueEntry>()
  private readonly bindings = new Map<WebSocket, SocketBinding>()
  private readonly spectators = new Map<WebSocket, string>()
  private readonly messageWindows = new WeakMap<WebSocket, { count: number; resetAt: number }>()
  private readonly pendingSockets = new Set<WebSocket>()
  private readonly identities = new Map<WebSocket, PlayerIdentity>()
  private readonly resolveCanonicalDeck: (deck: Deck) => Promise<Deck>
  private readonly turnDurationMs: number
  private readonly persistMatch: PersistMatch
  private readonly pendingSaves = new Set<Promise<void>>()
  private readonly reconnectGraceMs: number
  private readonly matchmakingSweep: NodeJS.Timeout

  constructor(
    resolveCanonicalDeck: (deck: Deck) => Promise<Deck> = resolveTcgDeck,
    turnDurationMs = DEFAULT_TURN_DURATION_MS,
    persistMatch: PersistMatch = () => {},
    { reconnectGraceMs = RECONNECT_GRACE_MS, matchmakingSweepMs = MATCHMAKING_SWEEP_MS }: OnlineRoomsTimings = {},
  ) {
    if (!Number.isSafeInteger(turnDurationMs) || turnDurationMs < 1) {
      throw new Error('Turn duration must be a positive safe integer.')
    }
    this.resolveCanonicalDeck = resolveCanonicalDeck
    this.turnDurationMs = turnDurationMs
    this.persistMatch = persistMatch
    this.reconnectGraceMs = reconnectGraceMs
    this.matchmakingSweep = setInterval(() => this.sweepMatchmaking(), matchmakingSweepMs)
    this.matchmakingSweep.unref()
  }

  setSocketIdentity(socket: WebSocket, identity: PlayerIdentity | null): void {
    if (identity) this.identities.set(socket, identity)
    else this.identities.delete(socket)
  }

  async handleMessage(socket: WebSocket, raw: Buffer | ArrayBuffer | Buffer[]): Promise<void> {
    const now = Date.now()
    let window = this.messageWindows.get(socket)
    if (!window || window.resetAt <= now) {
      window = { count: 0, resetAt: now + MESSAGE_WINDOW_MS }
      this.messageWindows.set(socket, window)
    }
    window.count += 1
    if (window.count > MESSAGE_LIMIT * 2) {
      socket.close(1008, 'Too many messages.')
      return
    }
    if (window.count > MESSAGE_LIMIT) {
      send(socket, 'duel:error', { message: 'Too many requests. Wait a few seconds and try again.' })
      return
    }

    let message: IncomingMessage
    try {
      const text = Buffer.isBuffer(raw)
        ? raw.toString()
        : raw instanceof ArrayBuffer
          ? Buffer.from(raw).toString()
          : Buffer.concat(raw).toString()
      const parsed: unknown = JSON.parse(text)
      if (!isRecord(parsed) || typeof parsed.type !== 'string' || !isRecord(parsed.payload)) {
        throw new Error('Invalid message format.')
      }
      message = { type: parsed.type, payload: parsed.payload }
    } catch (error) {
      send(socket, 'duel:error', { message: error instanceof Error ? error.message : 'Invalid message.' })
      return
    }

    if (this.pendingSockets.has(socket)) {
      send(socket, 'duel:error', { message: 'Wait for the current room request to finish.' })
      return
    }

    this.pendingSockets.add(socket)
    try {
      switch (message.type) {
        case 'room:create':
          await this.createRoom(socket, message.payload.deck)
          break
        case 'room:join':
          await this.joinRoom(socket, message.payload.code, message.payload.deck)
          break
        case 'matchmaking:join':
          await this.joinMatchmaking(
            socket,
            message.payload.deck,
            message.payload.mode === 'ranked' ? 'ranked' : 'casual',
          )
          break
        case 'matchmaking:cancel':
          this.cancelMatchmaking(socket)
          break
        case 'room:resume':
          this.resumeRoom(socket, message.payload.code, message.payload.token)
          break
        case 'room:spectate':
          this.spectateRoom(socket, message.payload.code)
          break
        case 'room:leave':
          this.leaveRoom(socket)
          break
        case 'duel:action':
          this.applyAction(socket, message.payload)
          break
        default:
          throw new Error('Unknown online duel message.')
      }
    } catch (error) {
      send(socket, 'duel:error', {
        message: error instanceof Error ? error.message : 'Could not process that action.',
      })
    } finally {
      this.pendingSockets.delete(socket)
    }
  }

  handleDisconnect(socket: WebSocket): void {
    this.removeQueuedSocket(socket)
    this.identities.delete(socket)
    if (this.spectators.delete(socket)) return
    const binding = this.bindings.get(socket)
    if (!binding) return
    this.bindings.delete(socket)
    const room = this.rooms.get(binding.code)
    const seat = room?.seats[binding.seat]
    if (!room || !seat || seat.socket !== socket) return

    seat.socket = null
    seat.disconnectedAt = Date.now()
    this.pauseTurnClock(room)
    send(this.otherSeat(room, binding.seat)?.socket ?? null, 'room:opponent-disconnected', {
      reconnectGraceSeconds: Math.ceil(seat.disconnectBudgetMs / 1000),
    })
    this.broadcastState(room)
    seat.disconnectTimer = setTimeout(
      () => this.expireDisconnectedSeat(room, binding.seat),
      seat.disconnectBudgetMs,
    )
  }

  /** Waits for results that are still being saved, for at most `timeoutMs`. */
  async flushPendingSaves(timeoutMs = 10_000): Promise<void> {
    if (this.pendingSaves.size === 0) return
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      Promise.allSettled([...this.pendingSaves]),
      new Promise<void>((resolveWait) => { timer = setTimeout(resolveWait, timeoutMs) }),
    ])
    clearTimeout(timer)
  }

  dispose(): void {
    clearInterval(this.matchmakingSweep)
    for (const room of this.rooms.values()) {
      clearTimeout(room.waitingTimer ?? undefined)
      clearTimeout(room.cleanupTimer ?? undefined)
      clearTimeout(room.turnTimer ?? undefined)
      for (const seat of room.seats) {
        if (seat) clearTimeout(seat.disconnectTimer ?? undefined)
      }
    }
    this.rooms.clear()
    for (const entry of this.matchmakingQueue.values()) clearTimeout(entry.timeout)
    this.matchmakingQueue.clear()
    this.bindings.clear()
    this.spectators.clear()
    this.identities.clear()
    this.pendingSockets.clear()
  }

  private async createRoom(socket: WebSocket, deckValue: unknown): Promise<void> {
    if (this.isSocketOccupied(socket)) throw new Error('This connection is already in a room.')
    this.assertAccountAvailable(socket)
    if (this.rooms.size >= MAX_ACTIVE_ROOMS) throw new Error('The private room service is full. Try again later.')
    const deck = validatePracticeDeck(deckValue)
    const verifiedDeck = await this.resolveCanonicalDeck(deck)
    if (socket.readyState !== 1) throw new Error('The connection closed before the room was created.')
    this.assertAccountAvailable(socket)
    if (this.rooms.size >= MAX_ACTIVE_ROOMS) throw new Error('The private room service is full. Try again later.')

    let code = makeRoomCode()
    while (this.rooms.has(code)) code = makeRoomCode()
    const firstSeat: Seat = {
      token: makeToken(),
      deck: verifiedDeck,
      identity: this.identities.get(socket) ?? null,
      socket,
      disconnectTimer: null,
      disconnectBudgetMs: this.reconnectGraceMs,
      disconnectedAt: null,
    }
    const room: Room = {
      code,
      mode: 'private',
      matchId: `online:${code}:${randomBytes(8).toString('hex')}`,
      seats: [firstSeat, null],
      state: null,
      matchRecorded: [false, false],
      waitingTimer: setTimeout(() => this.expireWaitingRoom(code), WAITING_ROOM_TTL_MS),
      cleanupTimer: null,
      turnTimer: null,
      turnDeadline: null,
      turnRemainingMs: this.turnDurationMs,
    }
    this.rooms.set(code, room)
    this.bindings.set(socket, { code, seat: 0 })
    send(socket, 'room:created', {
      code,
      token: firstSeat.token,
      seat: 0,
      matchId: room.matchId,
    })
    send(socket, 'room:waiting', { code })
  }

  private async joinRoom(socket: WebSocket, codeValue: unknown, deckValue: unknown): Promise<void> {
    if (this.isSocketOccupied(socket)) throw new Error('This connection is already in a room.')
    this.assertAccountAvailable(socket)
    const code = typeof codeValue === 'string' ? codeValue.toUpperCase().trim() : ''
    if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) throw new Error('Enter a valid six-character room code.')
    const room = this.rooms.get(code)
    if (!room) throw new Error('That private room does not exist or has expired.')
    if (room.seats[1] !== null || room.state !== null) throw new Error('That room already has two players.')
    const deck = validatePracticeDeck(deckValue)
    const verifiedDeck = await this.resolveCanonicalDeck(deck)
    if (socket.readyState !== 1) throw new Error('The connection closed before joining the room.')
    this.assertAccountAvailable(socket)
    if (this.rooms.get(code) !== room || room.seats[1] !== null || room.state !== null) {
      throw new Error('That room already has two players or has expired.')
    }
    const secondSeat: Seat = {
      token: makeToken(),
      deck: verifiedDeck,
      identity: this.identities.get(socket) ?? null,
      socket,
      disconnectTimer: null,
      disconnectBudgetMs: this.reconnectGraceMs,
      disconnectedAt: null,
    }
    room.seats[1] = secondSeat
    clearTimeout(room.waitingTimer ?? undefined)
    room.waitingTimer = null
    room.state = createDuel(room.seats[0].deck, secondSeat.deck)
    room.state.players[0].name = room.seats[0].identity?.username ?? 'Duelist 1'
    room.state.players[1].name = secondSeat.identity?.username ?? 'Duelist 2'
    this.startTurnClock(room)
    this.bindings.set(socket, { code, seat: 1 })
    send(socket, 'room:joined', {
      code,
      token: secondSeat.token,
      seat: 1,
      matchId: room.matchId,
    })
    send(room.seats[0].socket, 'room:ready', { code })
    this.broadcastState(room)
  }

  private async joinMatchmaking(
    socket: WebSocket,
    deckValue: unknown,
    mode: 'casual' | 'ranked',
  ): Promise<void> {
    if (this.isSocketOccupied(socket) || this.matchmakingQueue.has(socket)) {
      throw new Error('This connection is already in a room or matchmaking queue.')
    }
    this.assertAccountAvailable(socket)
    const deck = validatePracticeDeck(deckValue)
    const verifiedDeck = await this.resolveCanonicalDeck(deck)
    if (socket.readyState !== 1) throw new Error('The connection closed before matchmaking completed.')
    this.assertAccountAvailable(socket)
    if (this.rooms.size >= MAX_ACTIVE_ROOMS) {
      throw new Error('The private room service is full. Try again later.')
    }

    const identity = this.identities.get(socket) ?? null
    if (mode === 'ranked' && !identity) {
      throw new Error('Sign in before joining ranked matchmaking.')
    }
    const rating = mode === 'ranked' ? identity?.rating ?? 1000 : 1000
    const opponent = this.findQueuedOpponent(socket, mode, rating)
    if (opponent) {
      const [opponentSocket, opponentEntry] = opponent
      this.removeQueuedSocket(opponentSocket)
      this.createMatchedRoom(opponentSocket, opponentEntry.deck, socket, verifiedDeck, mode)
      return
    }
    if (this.matchmakingQueue.size >= MAX_QUEUED_PLAYERS) {
      throw new Error('The casual matchmaking queue is full. Try again later.')
    }

    const timeout = setTimeout(
      () => this.expireMatchmakingEntry(socket),
      MATCHMAKING_QUEUE_TTL_MS,
    )
    this.matchmakingQueue.set(socket, {
      deck: verifiedDeck,
      mode,
      rating,
      queuedAt: Date.now(),
      timeout,
    })
    send(socket, 'matchmaking:queued', {
      expiresInSeconds: MATCHMAKING_QUEUE_TTL_MS / 1000,
      mode,
    })
  }

  /** A queued opponent for this mode whose ranked rating window, widening while it waits, fits. */
  private findQueuedOpponent(
    socket: WebSocket,
    mode: 'casual' | 'ranked',
    rating: number,
  ): [WebSocket, QueueEntry] | undefined {
    return [...this.matchmakingQueue.entries()].find(([candidate, entry]) => {
      if (candidate === socket || candidate.readyState !== 1 || entry.mode !== mode) return false
      if (mode === 'casual') return true
      const elapsedSeconds = (Date.now() - entry.queuedAt) / 1000
      const searchWindow = Math.min(1000, 250 + Math.floor(elapsedSeconds / 15) * 125)
      return Math.abs(entry.rating - rating) <= searchWindow
    })
  }

  /** Pairs players who were already queued once their widening windows overlap. */
  private sweepMatchmaking(): void {
    const queued = [...this.matchmakingQueue.entries()].sort(([, a], [, b]) => a.queuedAt - b.queuedAt)
    for (const [socket, entry] of queued) {
      if (!this.matchmakingQueue.has(socket) || this.rooms.size >= MAX_ACTIVE_ROOMS) continue
      const opponent = this.findQueuedOpponent(socket, entry.mode, entry.rating)
      if (!opponent) continue
      const [opponentSocket, opponentEntry] = opponent
      try {
        this.removeQueuedSocket(socket)
        this.removeQueuedSocket(opponentSocket)
        this.createMatchedRoom(socket, entry.deck, opponentSocket, opponentEntry.deck, entry.mode)
      } catch (error) {
        console.error('Could not start a matched duel:', error)
      }
    }
  }

  private createMatchedRoom(
    firstSocket: WebSocket,
    firstDeck: Deck,
    secondSocket: WebSocket,
    secondDeck: Deck,
    mode: 'casual' | 'ranked',
  ): void {
    if (this.rooms.size >= MAX_ACTIVE_ROOMS) {
      send(firstSocket, 'duel:error', { message: 'The casual duel service is full. Try again later.' })
      send(secondSocket, 'duel:error', { message: 'The casual duel service is full. Try again later.' })
      return
    }

    let code = makeRoomCode()
    while (this.rooms.has(code)) code = makeRoomCode()
    const firstSeat: Seat = {
      token: makeToken(),
      deck: firstDeck,
      identity: this.identities.get(firstSocket) ?? null,
      socket: firstSocket,
      disconnectTimer: null,
      disconnectBudgetMs: this.reconnectGraceMs,
      disconnectedAt: null,
    }
    const secondSeat: Seat = {
      token: makeToken(),
      deck: secondDeck,
      identity: this.identities.get(secondSocket) ?? null,
      socket: secondSocket,
      disconnectTimer: null,
      disconnectBudgetMs: this.reconnectGraceMs,
      disconnectedAt: null,
    }
    const state = createDuel(firstDeck, secondDeck)
    state.players[0].name = firstSeat.identity?.username ?? 'Duelist 1'
    state.players[1].name = secondSeat.identity?.username ?? 'Duelist 2'
    const room: Room = {
      code,
      mode,
      matchId: `online:${code}:${randomBytes(8).toString('hex')}`,
      seats: [firstSeat, secondSeat],
      state,
      matchRecorded: [false, false],
      waitingTimer: null,
      cleanupTimer: null,
      turnTimer: null,
      turnDeadline: null,
      turnRemainingMs: this.turnDurationMs,
    }
    this.rooms.set(code, room)
    this.bindings.set(firstSocket, { code, seat: 0 })
    this.bindings.set(secondSocket, { code, seat: 1 })
    this.startTurnClock(room)
    send(firstSocket, 'room:joined', {
      code,
      token: firstSeat.token,
      seat: 0,
      matchId: room.matchId,
    })
    send(secondSocket, 'room:joined', {
      code,
      token: secondSeat.token,
      seat: 1,
      matchId: room.matchId,
    })
    this.broadcastState(room)
  }

  private cancelMatchmaking(socket: WebSocket): void {
    const entry = this.matchmakingQueue.get(socket)
    if (!entry) throw new Error('You are not in the matchmaking queue.')
    this.removeQueuedSocket(socket)
    send(socket, 'matchmaking:cancelled')
  }

  private expireMatchmakingEntry(socket: WebSocket): void {
    const entry = this.matchmakingQueue.get(socket)
    if (!entry) return
    this.matchmakingQueue.delete(socket)
    clearTimeout(entry.timeout)
    send(socket, 'matchmaking:expired')
  }

  private removeQueuedSocket(socket: WebSocket): void {
    const entry = this.matchmakingQueue.get(socket)
    if (!entry) return
    clearTimeout(entry.timeout)
    this.matchmakingQueue.delete(socket)
  }

  private resumeRoom(socket: WebSocket, codeValue: unknown, tokenValue: unknown): void {
    if (this.isSocketOccupied(socket)) throw new Error('This connection is already in a room.')
    const code = typeof codeValue === 'string' ? codeValue.toUpperCase().trim() : ''
    const token = typeof tokenValue === 'string' ? tokenValue : ''
    const room = this.rooms.get(code)
    if (!room || token.length < 32) throw new Error('The saved room session is invalid or has expired.')
    const seatId = room.seats.findIndex((seat) => seat?.token === token)
    if (seatId < 0 || seatId > 1) throw new Error('The saved room session is invalid or has expired.')
    const playerId = seatId as PlayerId
    const seat = room.seats[playerId]
    if (!seat || seat.socket) throw new Error('This room seat is already connected.')
    const identity = this.identities.get(socket) ?? null
    if (seat.identity && identity && seat.identity.id !== identity.id) {
      throw new Error('Sign in with the account that created this room session.')
    }
    if (!seat.identity && identity) seat.identity = identity
    clearTimeout(seat.disconnectTimer ?? undefined)
    seat.disconnectTimer = null
    if (seat.disconnectedAt !== null) {
      seat.disconnectBudgetMs = Math.max(0, seat.disconnectBudgetMs - (Date.now() - seat.disconnectedAt))
      seat.disconnectedAt = null
    }
    seat.socket = socket
    this.bindings.set(socket, { code, seat: playerId })
    send(socket, 'room:resumed', {
      code,
      seat: playerId,
      matchId: room.matchId,
      opponentConnected: Boolean(this.otherSeat(room, playerId)?.socket),
    })
    send(this.otherSeat(room, playerId)?.socket ?? null, 'room:opponent-reconnected', { code })
    if (room.state) {
      this.startTurnClock(room, room.turnRemainingMs)
      this.broadcastState(room)
    }
    else send(socket, 'room:waiting', { code })
  }

  private spectateRoom(socket: WebSocket, codeValue: unknown): void {
    if (this.isSocketOccupied(socket)) {
      throw new Error('Leave your current room or queue before spectating.')
    }
    if (this.spectators.size >= MAX_ACTIVE_SPECTATORS) {
      throw new Error('The spectator service is full. Try again later.')
    }
    const code = typeof codeValue === 'string' ? codeValue.toUpperCase().trim() : ''
    if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) {
      throw new Error('Enter a valid six-character room code.')
    }
    const room = this.rooms.get(code)
    if (!room?.state || !room.seats[1]) {
      throw new Error('That active duel does not exist or is not ready to spectate.')
    }
    const spectatorCount = [...this.spectators.values()].filter((roomCode) => roomCode === code).length
    if (spectatorCount >= MAX_SPECTATORS_PER_ROOM) {
      throw new Error('That duel has reached its spectator limit.')
    }
    this.spectators.set(socket, code)
    send(socket, 'room:spectating', { code })
    this.sendSpectatorState(room, socket)
  }

  private applyAction(socket: WebSocket, payload: Record<string, unknown>): void {
    const binding = this.bindings.get(socket)
    if (!binding) throw new Error('Join or create a private room before sending duel actions.')
    const room = this.rooms.get(binding.code)
    if (!room?.state || !room.seats[1]) throw new Error('Waiting for another player to join.')
    if (!room.seats[0].socket || !room.seats[1].socket) {
      throw new Error('Waiting for the disconnected player to reconnect.')
    }
    if (room.turnDeadline !== null && Date.now() >= room.turnDeadline) {
      this.expireTurn(room, room.turnDeadline)
      return
    }
    const playerId = binding.seat
    if (payload.action !== 'surrender' && room.state.currentPlayer !== playerId) {
      throw new Error('It is not your turn.')
    }
    const state = room.state
    const activePlayerBeforeAction = state.currentPlayer
    const cardUid = typeof payload.cardUid === 'string' ? payload.cardUid : ''
    const tributeUids = Array.isArray(payload.tributeUids) &&
      payload.tributeUids.every((uid) => typeof uid === 'string')
      ? payload.tributeUids as string[]
      : []
    const targetUid = typeof payload.targetUid === 'string' ? payload.targetUid : undefined

    switch (payload.action) {
      case 'summon':
        room.state = normalSummon(state, playerId, cardUid, tributeUids)
        break
      case 'set':
        room.state = setMonster(state, playerId, cardUid, tributeUids)
        break
      case 'flip':
        room.state = flipSummon(state, playerId, cardUid)
        break
      case 'position':
        room.state = changeBattlePosition(state, playerId, cardUid)
        break
      case 'attack':
        room.state = attack(state, playerId, cardUid, targetUid)
        break
      case 'phase':
        room.state = advancePhase(state)
        break
      case 'end':
        room.state = endTurn(state)
        break
      case 'surrender':
        room.state = surrender(state, playerId)
        break
      default:
        throw new Error('That duel action is not supported.')
    }

    if (room.state.gameOver) {
      this.recordMatch(room)
      this.clearTurnClock(room)
      this.scheduleRoomCleanup(room)
    } else if (room.state.currentPlayer !== activePlayerBeforeAction) {
      this.startTurnClock(room)
    }
    this.broadcastState(room)
  }

  private leaveRoom(socket: WebSocket): void {
    const spectatorCode = this.spectators.get(socket)
    if (spectatorCode) {
      this.spectators.delete(socket)
      send(socket, 'room:left', { code: spectatorCode })
      return
    }
    const binding = this.bindings.get(socket)
    if (!binding) return
    const room = this.rooms.get(binding.code)
    if (room?.state && !room.state.gameOver) {
      room.state = {
        ...room.state,
        gameOver: true,
        phase: 'finished',
        winner: binding.seat === 0 ? 1 : 0,
        logs: [`${room.state.players[binding.seat].name} leaves the duel.`, ...room.state.logs].slice(0, 60),
      }
      this.recordMatch(room)
      this.clearTurnClock(room)
      this.broadcastState(room)
      this.scheduleRoomCleanup(room)
    }
    this.handleDisconnect(socket)
  }

  private broadcastState(room: Room): void {
    if (!room.state) return
    this.sendState(room, 0)
    if (room.seats[1]) this.sendState(room, 1)
    for (const [socket, code] of this.spectators) {
      if (code === room.code) this.sendSpectatorState(room, socket)
    }
  }

  private sendSpectatorState(room: Room, socket: WebSocket): void {
    if (!room.state) return
    send(socket, 'duel:state', {
      code: room.code,
      state: projectSpectatorState(room.state),
      turnRemainingMs: room.turnDeadline === null
        ? null
        : Math.max(0, room.turnDeadline - Date.now()),
    })
  }

  private sendState(room: Room, playerId: PlayerId): void {
    const seat = room.seats[playerId]
    if (!seat?.socket || !room.state) return
    send(seat.socket, 'duel:state', {
      code: room.code,
      state: projectDuelState(room.state, playerId),
      turnRemainingMs: room.turnDeadline === null
        ? null
        : Math.max(0, room.turnDeadline - Date.now()),
    })
  }

  private otherSeat(room: Room, playerId: PlayerId): Seat | null {
    return room.seats[playerId === 0 ? 1 : 0]
  }

  private isSocketOccupied(socket: WebSocket): boolean {
    return this.bindings.has(socket) ||
      this.spectators.has(socket) ||
      this.matchmakingQueue.has(socket)
  }

  private assertAccountAvailable(socket: WebSocket): void {
    const identity = this.identities.get(socket)
    if (!identity) return
    const alreadyInMatch = [...this.rooms.values()].some((room) =>
      !room.state?.gameOver &&
      room.seats.some((seat) => seat?.identity?.id === identity.id),
    )
    const alreadyQueued = [...this.matchmakingQueue.keys()].some((queuedSocket) =>
      this.identities.get(queuedSocket)?.id === identity.id,
    )
    if (alreadyInMatch || alreadyQueued) {
      throw new Error('This account is already in a room or matchmaking queue.')
    }
  }

  private recordMatch(room: Room): void {
    if (!room.state?.gameOver || !room.seats[1]) return
    const completedAt = Date.now()
    const accountIds = room.seats.map((seat) => seat?.identity?.id ?? null)
    const rated = room.mode === 'ranked' &&
      accountIds[0] !== null && accountIds[1] !== null && accountIds[0] !== accountIds[1]
    for (const playerId of [0, 1] as const) {
      const seat = room.seats[playerId]
      if (!seat?.identity || room.matchRecorded[playerId]) continue
      const opponentId: PlayerId = playerId === 0 ? 1 : 0
      const match: MatchRecord = {
        id: room.matchId,
        mode: 'online',
        opponent: room.state.players[opponentId].name,
        outcome: room.state.winner === null
          ? 'draw'
          : room.state.winner === playerId ? 'win' : 'loss',
        turns: room.state.turn,
        completedAt,
      }
      try {
        const pending = this.persistMatch(seat.identity.id, match, {
          opponentAccountId: rated ? accountIds[opponentId] : null,
          rated,
        })
        room.matchRecorded[playerId] = true
        if (pending instanceof Promise) {
          const tracked = pending.catch((error: unknown) => {
            console.error('Could not persist an authenticated duel result:', error)
            // Report to the player's current socket, which may have changed after a reconnect.
            send(room.seats[playerId]?.socket ?? null, 'account:error', {
              message: MATCH_SAVE_FAILED_MESSAGE,
            })
          }).finally(() => this.pendingSaves.delete(tracked))
          this.pendingSaves.add(tracked)
        }
      } catch (error) {
        console.error('Could not persist an authenticated duel result:', error)
        send(seat.socket, 'account:error', { message: MATCH_SAVE_FAILED_MESSAGE })
      }
    }
  }

  private expireDisconnectedSeat(room: Room, playerId: PlayerId): void {
    const seat = room.seats[playerId]
    if (!seat || seat.socket) return
    const opponent = this.otherSeat(room, playerId)
    if (room.state && !room.state.gameOver && opponent) {
      room.state.gameOver = true
      room.state.phase = 'finished'
      room.state.winner = playerId === 0 ? 1 : 0
      room.state.logs = [`${room.state.players[playerId].name} did not reconnect in time.`, ...room.state.logs].slice(0, 60)
      this.recordMatch(room)
      this.clearTurnClock(room)
      this.broadcastState(room)
      send(opponent.socket, 'room:closed', { reason: 'The disconnected player did not reconnect in time.' })
      this.scheduleRoomCleanup(room)
    } else {
      this.removeRoom(room.code)
      send(opponent?.socket ?? null, 'room:closed', { reason: 'The room expired.' })
    }
  }

  private expireWaitingRoom(code: string): void {
    const room = this.rooms.get(code)
    if (!room || room.state) return
    send(room.seats[0].socket, 'room:closed', { reason: 'No opponent joined before the room expired.' })
    this.removeRoom(code)
  }

  private scheduleRoomCleanup(room: Room): void {
    if (room.cleanupTimer) return
    this.clearTurnClock(room)
    room.cleanupTimer = setTimeout(() => this.removeRoom(room.code), FINISHED_ROOM_TTL_MS)
  }

  private removeRoom(code: string): void {
    const room = this.rooms.get(code)
    if (!room) return
    clearTimeout(room.waitingTimer ?? undefined)
    clearTimeout(room.cleanupTimer ?? undefined)
    this.clearTurnClock(room)
    for (const seat of room.seats) {
      if (seat) {
        clearTimeout(seat.disconnectTimer ?? undefined)
        if (seat.socket) this.bindings.delete(seat.socket)
      }
    }
    for (const [socket, roomCode] of this.spectators) {
      if (roomCode === code) {
        this.spectators.delete(socket)
        send(socket, 'room:closed', { reason: 'The duel room was closed.' })
      }
    }
    this.rooms.delete(code)
  }

  private startTurnClock(room: Room, remainingMs = this.turnDurationMs): void {
    this.clearTurnClock(room)
    if (
      !room.state ||
      room.state.gameOver ||
      !room.seats[0].socket ||
      !room.seats[1]?.socket
    ) {
      return
    }

    room.turnRemainingMs = Math.max(0, remainingMs)
    const deadline = Date.now() + room.turnRemainingMs
    room.turnDeadline = deadline
    room.turnTimer = setTimeout(() => this.expireTurn(room, deadline), room.turnRemainingMs)
  }

  private pauseTurnClock(room: Room): void {
    if (room.turnDeadline !== null) {
      room.turnRemainingMs = Math.max(0, room.turnDeadline - Date.now())
    }
    this.clearTurnClock(room)
  }

  private clearTurnClock(room: Room): void {
    clearTimeout(room.turnTimer ?? undefined)
    room.turnTimer = null
    room.turnDeadline = null
  }

  private expireTurn(room: Room, deadline: number): void {
    if (
      this.rooms.get(room.code) !== room ||
      !room.state ||
      room.state.gameOver ||
      room.turnDeadline !== deadline
    ) {
      return
    }

    const timedOutPlayer = room.state.currentPlayer
    const winner: PlayerId = timedOutPlayer === 0 ? 1 : 0
    room.state = {
      ...room.state,
      gameOver: true,
      phase: 'finished',
      winner,
      logs: [`${room.state.players[timedOutPlayer].name} ran out of time.`, ...room.state.logs].slice(0, 60),
    }
    this.recordMatch(room)
    room.turnRemainingMs = 0
    this.clearTurnClock(room)
    this.broadcastState(room)
    this.scheduleRoomCleanup(room)
  }
}
