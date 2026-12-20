import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowsClockwise,
  Broadcast,
  Check,
  CheckCircle,
  Copy,
  Eye,
  Hourglass,
  Shield,
  Sword,
  Trophy,
  Users,
  WarningCircle,
} from '@phosphor-icons/react'
import { DuelBoard } from './DuelBoard.tsx'
import type { Deck } from '../domain/decks.ts'
import type { DuelState } from '../domain/duel.ts'
import type { MatchRecord } from '../domain/matches.ts'
import { appendReplayState, type DuelReplay } from '../domain/replays.ts'
import summoningLoaderUrl from '../assets/svg/summoning-loader.svg'
import { multiplayerProtocols } from '../domain/protocol.ts'
import { getSupabaseSession, getSupabaseWsUrl } from '../domain/supabase.ts'

interface OnlineSession {
  code: string
  token: string
  seat: 0 | 1
  matchId?: string
}

interface Message {
  type: string
  payload: Record<string, unknown>
}

interface OnlineDuelProps {
  deck: Deck
  deckName: string
  deckIsPlayable: boolean
  onOpenDeckStudio: () => void
  onMatchComplete: (record: MatchRecord) => void
  onReplayComplete: (replay: DuelReplay) => void
}

const SESSION_KEY = 'aegis.online-session.v1'

function isOnlineSession(value: unknown): value is OnlineSession {
  if (!value || typeof value !== 'object') return false
  const session = value as Record<string, unknown>
  return typeof session.code === 'string' &&
    typeof session.token === 'string' &&
    (session.matchId === undefined || typeof session.matchId === 'string') &&
    (session.seat === 0 || session.seat === 1)
}

function readSavedSession(): OnlineSession | null {
  const stored = window.sessionStorage.getItem(SESSION_KEY)
  if (stored === null) return null
  try {
    const parsed: unknown = JSON.parse(stored)
    if (!isOnlineSession(parsed)) throw new Error('Saved online session has an invalid format.')
    return parsed
  } catch (error) {
    throw new Error('Could not restore the saved online session.', { cause: error })
  }
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The online connection failed.'
}

type ConnectionTone = 'ok' | 'busy' | 'warn'

/** Maps the socket status text to a tone and icon so the state never depends on colour alone. */
function connectionTone(connection: string): ConnectionTone {
  if (connection === 'Reconnecting' || connection === 'Opponent reconnecting') return 'warn'
  if (connection === 'Connecting' || connection === 'Waiting for opponent' || connection === 'Searching for opponent') return 'busy'
  return 'ok'
}

function ConnectionIcon({ tone }: { tone: ConnectionTone }) {
  if (tone === 'warn') return <ArrowsClockwise aria-hidden="true" size={16} weight="bold" className="spin-slow" />
  if (tone === 'busy') return <Hourglass aria-hidden="true" size={16} weight="bold" />
  return <CheckCircle aria-hidden="true" size={16} weight="fill" />
}

export function OnlineDuel({
  deck,
  deckName,
  deckIsPlayable,
  onOpenDeckStudio,
  onMatchComplete,
  onReplayComplete,
}: OnlineDuelProps) {
  const [connection, setConnection] = useState('Connecting')
  const [session, setSession] = useState<OnlineSession | null>(null)
  const [spectatingCode, setSpectatingCode] = useState<string | null>(null)
  const [state, setState] = useState<DuelState | null>(null)
  const [turnDeadline, setTurnDeadline] = useState<number | null>(null)
  const [roomCodeInput, setRoomCodeInput] = useState('')
  const [spectatorCodeInput, setSpectatorCodeInput] = useState('')
  const [opponentConnected, setOpponentConnected] = useState(false)
  const [matching, setMatching] = useState(false)
  const [matchmakingMode, setMatchmakingMode] = useState<'casual' | 'ranked'>('casual')
  const [pending, setPending] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const socketRef = useRef<WebSocket | null>(null)
  const ignoreRoomMessages = useRef(false)
  const sessionRef = useRef<OnlineSession | null>(null)
  const spectatingCodeRef = useRef<string | null>(null)
  const completedMatchId = useRef<string | null>(null)
  const replayStates = useRef<DuelState[]>([])
  const replayStateSignature = useRef<string | null>(null)

  function recordReplayState(nextState: DuelState) {
    const signature = JSON.stringify([
      nextState.turn,
      nextState.phase,
      nextState.currentPlayer,
      nextState.gameOver,
      nextState.logs.slice(0, 2),
      nextState.players.map((player) => [
        player.lifePoints,
        player.deck.length,
        player.hand.map((card) => card.uid),
        player.monsters.map((monster) => [monster.uid, monster.position]),
        player.graveyard.map((card) => card.uid),
      ]),
    ])
    if (signature === replayStateSignature.current) return
    replayStateSignature.current = signature
    replayStates.current = appendReplayState(replayStates.current, nextState)
  }

  useEffect(() => {
    if (!state?.gameOver || !session) return
    const matchId = session.matchId ?? `online:${session.token}`
    if (completedMatchId.current === matchId) return
    completedMatchId.current = matchId
    const completedAt = Date.now()
    onMatchComplete({
      id: matchId,
      mode: 'online',
      opponent: state.players[1].name,
      outcome: state.winner === null ? 'draw' : state.winner === 0 ? 'win' : 'loss',
      turns: state.turn,
      completedAt,
    })
    onReplayComplete({
      id: matchId,
      mode: 'online',
      deckName,
      opponent: state.players[1].name,
      completedAt,
      states: appendReplayState(replayStates.current, state),
    })
  }, [deckName, onMatchComplete, onReplayComplete, state, session])

  useEffect(() => {
    let disposed = false
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let reconnectAttempts = 0

    function connect() {
      if (disposed) return
      void (async () => {
        const supabaseSession = await getSupabaseSession()
        if (disposed) return
        const socket = new WebSocket(
          getSupabaseWsUrl(),
          multiplayerProtocols(supabaseSession?.access_token),
        )
        socketRef.current = socket

      socket.addEventListener('open', () => {
        if (disposed) return
        reconnectAttempts = 0
        setConnection('Connected')
        try {
          const saved = readSavedSession() ?? sessionRef.current
          if (saved) {
            sessionRef.current = saved
            setSession(saved)
            socket.send(JSON.stringify({
              type: 'room:resume',
              payload: { code: saved.code, token: saved.token },
            }))
          } else if (spectatingCodeRef.current) {
            socket.send(JSON.stringify({
              type: 'room:spectate',
              payload: { code: spectatingCodeRef.current },
            }))
          }
        } catch (sessionError) {
          setError(getErrorMessage(sessionError))
        }
      })

      socket.addEventListener('message', (event) => {
        let message: Message
        try {
          const parsed: unknown = JSON.parse(String(event.data))
          if (!parsed || typeof parsed !== 'object') throw new Error('Invalid server message.')
          const envelope = parsed as Record<string, unknown>
          if (typeof envelope.type !== 'string' || !envelope.payload || typeof envelope.payload !== 'object') {
            throw new Error('Invalid server message.')
          }
          message = { type: envelope.type, payload: envelope.payload as Record<string, unknown> }
        } catch (messageError) {
          setError(getErrorMessage(messageError))
          return
        }

        if (message.type === 'duel:error') {
          setPending(false)
          const messageText = typeof message.payload.message === 'string'
            ? message.payload.message
            : 'The server rejected that request.'
          setError(messageText)
          if (messageText.includes('saved room session is invalid or has expired')) {
            window.sessionStorage.removeItem(SESSION_KEY)
            sessionRef.current = null
            setSession(null)
            setState(null)
            setTurnDeadline(null)
          }
          return
        }
        if (message.type === 'account:error') {
          // Shown even after leaving a room: a save failure can arrive after the duel ends.
          setError(
            typeof message.payload.message === 'string'
              ? message.payload.message
              : 'The duel result could not be saved to your account.',
          )
          return
        }
        if (ignoreRoomMessages.current) return

        switch (message.type) {
          case 'room:created':
          case 'room:joined': {
            setPending(false)
            if (
              typeof message.payload.code !== 'string' ||
              typeof message.payload.token !== 'string' ||
              (message.payload.matchId !== undefined &&
                typeof message.payload.matchId !== 'string') ||
              (message.payload.seat !== 0 && message.payload.seat !== 1)
            ) {
              setError('The server returned an invalid room session.')
              return
            }
            const nextSession: OnlineSession = {
              code: message.payload.code,
              token: message.payload.token,
              seat: message.payload.seat,
              ...(typeof message.payload.matchId === 'string'
                ? { matchId: message.payload.matchId }
                : {}),
            }
            if (sessionRef.current?.token !== nextSession.token) {
              replayStates.current = []
              replayStateSignature.current = null
              completedMatchId.current = null
            }
            let storageWarning = ''
            try {
              window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(nextSession))
            } catch (storageError) {
              storageWarning = `Room created, but reconnection data could not be saved: ${getErrorMessage(storageError)}`
            }
            sessionRef.current = nextSession
            setSession(nextSession)
            setMatching(false)
            setError(storageWarning)
            setOpponentConnected(message.type === 'room:joined')
            break
          }
          case 'room:spectating':
            setPending(false)
            if (typeof message.payload.code !== 'string') {
              setError('The server returned an invalid spectator room.')
              return
            }
            spectatingCodeRef.current = message.payload.code
            setSpectatingCode(message.payload.code)
            setConnection('Spectating')
            setError('')
            break
          case 'room:left':
            spectatingCodeRef.current = null
            setSpectatingCode(null)
            setState(null)
            setConnection('Connected')
            break
          case 'room:waiting':
            setPending(false)
            setConnection('Waiting for opponent')
            break
          case 'room:ready':
            setPending(false)
            setConnection('In room')
            setOpponentConnected(true)
            setError('')
            break
          case 'matchmaking:queued':
            setPending(false)
            setMatching(true)
            setMatchmakingMode(
              message.payload.mode === 'ranked' ? 'ranked' : 'casual',
            )
            setConnection('Searching for opponent')
            setError('')
            break
          case 'matchmaking:cancelled':
            setMatching(false)
            setConnection('Connected')
            setError('Casual matchmaking search cancelled.')
            break
          case 'matchmaking:expired':
            setMatching(false)
            setConnection('Connected')
            setError('No opponent was found before the matchmaking search expired.')
            break
          case 'room:resumed': {
            const isOpponentConnected = message.payload.opponentConnected === true
            setPending(false)
            setConnection(isOpponentConnected ? 'In room' : 'Opponent reconnecting')
            setOpponentConnected(isOpponentConnected)
            setError('')
            break
          }
          case 'duel:state':
            setPending(false)
            if (!message.payload.state || typeof message.payload.state !== 'object') {
              setError('The server returned an invalid duel state.')
              return
            }
            const remainingValue = message.payload.turnRemainingMs
            if (
              remainingValue !== null &&
              (typeof remainingValue !== 'number' ||
                !Number.isFinite(remainingValue) ||
                remainingValue < 0)
            ) {
              setError('The server returned an invalid turn-clock value.')
              return
            }
            const nextState = message.payload.state as DuelState
            if (sessionRef.current) recordReplayState(nextState)
            setState(nextState)
            setTurnDeadline(remainingValue === null ? null : Date.now() + remainingValue)
            setConnection((current) =>
              current === 'Opponent reconnecting' || current === 'Spectating'
                ? current
                : 'In room',
            )
            setError('')
            break
          case 'room:opponent-disconnected':
            setOpponentConnected(false)
            setConnection('Opponent reconnecting')
            break
          case 'room:opponent-reconnected':
            setOpponentConnected(true)
            setConnection('In room')
            break
          case 'room:closed':
            setPending(false)
            setMatching(false)
            window.sessionStorage.removeItem(SESSION_KEY)
            sessionRef.current = null
            setSession(null)
            spectatingCodeRef.current = null
            setSpectatingCode(null)
            setState(null)
            setTurnDeadline(null)
            setOpponentConnected(false)
            setCopied(false)
            setConnection('Connected')
            setError(typeof message.payload.reason === 'string' ? message.payload.reason : 'The room was closed.')
            break
        }
      })

      socket.addEventListener('error', () => {
        if (!disposed) setError('Could not connect to the duel server. Check that the server is running.')
      })

      socket.addEventListener('close', () => {
        if (disposed) return
        setPending(false)
        setMatching(false)
        setConnection('Reconnecting')
        setOpponentConnected(false)
        // Back off (1.2 s doubling to 15 s, with jitter) so an outage is not hammered.
        const delay = Math.min(15_000, 1_200 * 2 ** reconnectAttempts) * (0.75 + Math.random() * 0.5)
        reconnectAttempts += 1
        reconnectTimer = setTimeout(connect, delay)
      })
      })()
    }

    connect()
    return () => {
      disposed = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      socketRef.current?.close()
      socketRef.current = null
    }
  }, [])

  function sendMessage(type: string, payload: Record<string, unknown>): boolean {
    const socket = socketRef.current
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      setError('The duel server is reconnecting. Please wait before sending an action.')
      return false
    }
    socket.send(JSON.stringify({ type, payload }))
    setError('')
    return true
  }

  function createRoom() {
    ignoreRoomMessages.current = false
    setPending(true)
    if (!sendMessage('room:create', { deck })) setPending(false)
  }

  function joinRoom() {
    ignoreRoomMessages.current = false
    setPending(true)
    if (!sendMessage('room:join', { code: roomCodeInput, deck })) setPending(false)
  }

  function joinMatchmaking(mode: 'casual' | 'ranked' = 'casual') {
    ignoreRoomMessages.current = false
    setPending(true)
    setMatchmakingMode(mode)
    if (!sendMessage('matchmaking:join', { deck, mode })) setPending(false)
  }

  function cancelMatchmaking() {
    sendMessage('matchmaking:cancel', {})
  }

  function spectateRoom() {
    ignoreRoomMessages.current = false
    setPending(true)
    if (!sendMessage('room:spectate', { code: spectatorCodeInput })) setPending(false)
  }

  function sendAction(action: string, extra: Record<string, unknown> = {}) {
    sendMessage('duel:action', { action, ...extra })
  }

  async function copyRoomCode() {
    if (!session) return
    try {
      await navigator.clipboard.writeText(session.code)
      setError('')
      setCopied(true)
    } catch (copyError) {
      setError(`Could not copy the room code: ${getErrorMessage(copyError)}`)
    }
  }

  function leaveRoom() {
    ignoreRoomMessages.current = true
    if (session) sendMessage('room:leave', {})
    else if (matching) sendMessage('matchmaking:cancel', {})
    try {
      window.sessionStorage.removeItem(SESSION_KEY)
    } catch (storageError) {
      setError(`Could not clear the saved room session: ${getErrorMessage(storageError)}`)
    }
    sessionRef.current = null
    setSession(null)
    setState(null)
    setTurnDeadline(null)
    setOpponentConnected(false)
    setMatching(false)
    setPending(false)
    setCopied(false)
    setConnection('Connected')
  }

  function leaveSpectating() {
    ignoreRoomMessages.current = false
    sendMessage('room:leave', {})
    spectatingCodeRef.current = null
    setSpectatingCode(null)
    setState(null)
    setTurnDeadline(null)
    setConnection('Connected')
  }

  if (state && (session || spectatingCode)) {
    const spectatorView = spectatingCode !== null
    return (
      <div className="online-page page page-wide">
        <div className="online-statusbar" role="status">
          <span className={`connection-pill tone-${connectionTone(connection)}`}>
            <ConnectionIcon tone={connectionTone(connection)} /> {connection}
          </span>
          <span className="status-room">
            {spectatorView
              ? <><Eye aria-hidden="true" size={16} /> Spectating</>
              : <><Broadcast aria-hidden="true" size={16} /> Match</>}
            <b>{spectatingCode ?? session?.code}</b>
          </span>
        </div>
        {error && (
          <p className="online-error" role="alert">
            <WarningCircle aria-hidden="true" size={18} weight="fill" /> {error}
          </p>
        )}
        <DuelBoard
          state={state}
          selectedDeckName={spectatorView
            ? `Live match · ${spectatingCode}`
            : `${deckName} · ${session?.code ?? ''}`}
          mode={spectatorView ? 'spectator' : 'online'}
          actionsEnabled={!spectatorView && opponentConnected && connection !== 'Reconnecting'}
          turnDeadline={turnDeadline}
          onSummon={(cardUid, tributeUids) => sendAction('summon', { cardUid, tributeUids })}
          onSet={(cardUid, tributeUids) => sendAction('set', { cardUid, tributeUids })}
          onFlip={(cardUid) => sendAction('flip', { cardUid })}
          onChangePosition={(cardUid) => sendAction('position', { cardUid })}
          onAttack={(cardUid, targetUid) => sendAction('attack', { cardUid, targetUid })}
          onAdvancePhase={() => sendAction('phase')}
          onEndTurn={() => sendAction('end')}
          onSurrender={() => sendAction('surrender')}
          onExit={() => {
            if (spectatorView) {
              leaveSpectating()
            } else {
              leaveRoom()
              onOpenDeckStudio()
            }
          }}
        />
      </div>
    )
  }

  const lobbyReady = connection === 'Connected' && !pending
  const canQueue = deckIsPlayable && lobbyReady
  const canJoin = canQueue && roomCodeInput.length === 6
  const canSpectate = lobbyReady && spectatorCodeInput.length === 6 && !session

  return (
    <div className="online-lobby page">
      <header className="page-header online-lobby-heading">
        <div>
          <p className="eyebrow">Online play · server-authoritative</p>
          <h1>Challenge a duelist</h1>
          <p className="page-lede">Find a match or invite a friend to a private room. The server checks every move.</p>
        </div>
        <span className={`connection-pill tone-${connectionTone(connection)}`} role="status">
          <ConnectionIcon tone={connectionTone(connection)} />
          {connection}
        </span>
      </header>

      {error && (
        <p className="online-error" role="alert">
          <WarningCircle aria-hidden="true" size={18} weight="fill" /> {error}
        </p>
      )}
      {!deckIsPlayable && !session && !matching && (
        <div className="online-warning" role="status">
          <WarningCircle aria-hidden="true" size={20} weight="fill" />
          <span>Matchmaking and private rooms need a valid 40–60 card Normal Monster deck. You can still spectate.</span>
          <button type="button" className="button button-quiet button-sm" onClick={onOpenDeckStudio}>
            Open Deck Studio
          </button>
        </div>
      )}

      {session && !state ? (
        <section className="room-waiting panel" aria-labelledby="room-waiting-heading">
          <p className="eyebrow" id="room-waiting-heading">Private room ready</p>
          <div className="room-code" aria-label={`Room code ${session.code.split('').join(' ')}`}>{session.code}</div>
          <p>Share this code with your opponent. The room expires if nobody joins within ten minutes.</p>
          <div className="online-buttons">
            <button type="button" className="button button-primary" onClick={copyRoomCode}>
              {copied
                ? <><Check aria-hidden="true" size={18} weight="bold" /> Copied</>
                : <><Copy aria-hidden="true" size={18} /> Copy room code</>}
            </button>
            <button type="button" className="button button-quiet" onClick={leaveRoom}>Cancel room</button>
          </div>
        </section>
      ) : matching ? (
        <section className="room-waiting panel" aria-labelledby="matchmaking-search-heading" aria-live="polite">
          <p className="eyebrow">{matchmakingMode === 'ranked' ? 'Ranked matchmaking' : 'Casual matchmaking'}</p>
          <img className="matchmaking-loader" src={summoningLoaderUrl} alt="" />
          <h2 id="matchmaking-search-heading" className="room-searching">Searching for an opponent…</h2>
          <p>Your Normal Monster deck is verified. The search stops after two minutes.</p>
          <div className="online-buttons">
            <button type="button" className="button button-quiet" onClick={cancelMatchmaking}>
              Cancel search
            </button>
          </div>
        </section>
      ) : (
        <div className="online-lobby-grid">
          <section className="online-option option-featured" aria-labelledby="matchmaking-heading">
            <span className="option-icon" aria-hidden="true"><Sword size={24} weight="duotone" /></span>
            <h2 id="matchmaking-heading">Matchmaking</h2>
            <p>Pair with another connected duelist. Ranked matches need a signed-in account and change your rating.</p>
            <div className="option-actions">
              <button
                type="button"
                className="button button-primary"
                disabled={!canQueue}
                onClick={() => joinMatchmaking('casual')}
              >
                {pending ? 'Searching…' : 'Find casual match'} <ArrowRight aria-hidden="true" size={18} weight="bold" />
              </button>
              <button
                type="button"
                className="button button-outline"
                disabled={!canQueue}
                onClick={() => joinMatchmaking('ranked')}
              >
                <Trophy aria-hidden="true" size={18} /> Ranked match
              </button>
            </div>
          </section>

          <section className="online-option" aria-labelledby="private-room-heading">
            <span className="option-icon" aria-hidden="true"><Users size={24} weight="duotone" /></span>
            <h2 id="private-room-heading">Private room</h2>
            <p>Create a room and share its six-character code, or join a friend’s room.</p>
            <button type="button" className="button button-outline" disabled={!canQueue} onClick={createRoom}>
              {pending ? 'Creating room…' : 'Create room'}
            </button>
            <form
              className="code-form"
              onSubmit={(event) => {
                event.preventDefault()
                if (canJoin) joinRoom()
              }}
            >
              <label className="field" htmlFor="room-code-entry">
                <span className="field-label">Join with a code</span>
                <input
                  id="room-code-entry"
                  className="room-code-input"
                  value={roomCodeInput}
                  onChange={(event) => setRoomCodeInput(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
                  placeholder="ABC123"
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <button type="submit" className="button button-quiet" disabled={!canJoin}>
                {pending ? 'Joining…' : 'Join'}
              </button>
            </form>
          </section>

          <section className="online-option" aria-labelledby="spectate-heading">
            <span className="option-icon" aria-hidden="true"><Eye size={24} weight="duotone" /></span>
            <h2 id="spectate-heading">Spectate</h2>
            <p>Watch a live private-room match. Both hands and decks stay hidden.</p>
            <form
              className="code-form"
              onSubmit={(event) => {
                event.preventDefault()
                if (canSpectate) spectateRoom()
              }}
            >
              <label className="field" htmlFor="spectator-room-code">
                <span className="field-label">Room code</span>
                <input
                  id="spectator-room-code"
                  className="room-code-input"
                  value={spectatorCodeInput}
                  onChange={(event) => setSpectatorCodeInput(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
                  placeholder="ABC123"
                  autoCapitalize="characters"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <button type="submit" className="button button-quiet" disabled={!canSpectate}>
                {pending ? 'Connecting…' : 'Watch'}
              </button>
            </form>
          </section>
        </div>
      )}

      <footer className="online-footnote">
        <span><Shield aria-hidden="true" size={16} /> All moves are checked by the server before they are applied.</span>
        <span>Normal Monster rules · signed-in results are saved</span>
      </footer>
    </div>
  )
}
