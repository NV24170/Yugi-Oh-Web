import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DeckBuilder } from './components/DeckBuilder.tsx'
import { AccountPanel, type AccountInfo } from './components/AccountPanel.tsx'
import { DuelBoard } from './components/DuelBoard.tsx'
import { OnlineDuel } from './components/OnlineDuel.tsx'
import {
  fetchCardsByIds,
  searchCards,
  type CardDefinition,
  type CardSearch,
} from './domain/cards.ts'
import {
  buildStarterDeck,
  createDeckFromYdkIds,
  createEmptyDeck,
  getDuelSupportIssues,
  isDeck,
  loadDecks,
  parseDeckFile,
  parseYdkDeckFile,
  storeDecks,
  type Deck,
  validateDeck,
} from './domain/decks.ts'
import {
  isMatchRecord,
  loadMatchHistory,
  saveMatchRecord,
  storeMatchHistory,
  type MatchRecord,
} from './domain/matches.ts'
import {
  appendReplayState,
  compactDuelReplay,
  expandDuelReplay,
  loadDuelReplays,
  saveDuelReplay,
  storeDuelReplays,
  type DuelReplay,
} from './domain/replays.ts'
import {
  advancePhase,
  attack,
  changeBattlePosition,
  createDuel,
  endTurn,
  flipSummon,
  normalSummon,
  playAiTurn,
  setMonster,
  surrender,
  type AiDifficulty,
  type DuelState,
} from './domain/duel.ts'
import './App.css'
import aegisLogoUrl from './assets/svg/aegis-logo.svg'
import avatarFrameUrl from './assets/svg/avatar-frame-aegis.svg'
import { getSupabaseApiBaseUrl } from './domain/supabase.ts'
import { supabase } from './domain/supabase.ts'
import { formatRelativeTime, recentDecks, summarizeMatches } from './domain/presentation.ts'
import {
  ArrowRight,
  Cards,
  CaretLeft,
  CaretRight,
  ChartBar,
  CheckCircle,
  Circle,
  ClockCounterClockwise,
  Globe,
  House,
  Info,
  Pause,
  PencilSimple,
  Play,
  Robot,
  Sword,
  UserCircle,
  WarningCircle,
  X,
  type Icon,
} from '@phosphor-icons/react'

interface Toast {
  id: number
  tone: 'success' | 'info'
  message: string
}

const TOAST_DURATION_MS = 4000
const REPLAY_STEP_MS = 900

type View = 'home' | 'decks' | 'duel' | 'online' | 'replay' | 'account'

/** Views that can be opened from a URL such as #/decks. Replays need in-memory state, so they are not linkable. */
function viewFromHash(hash: string): View {
  const name = hash.replace(/^#\/?/, '')
  return name === 'decks' || name === 'duel' || name === 'online' || name === 'account' ? name : 'home'
}

function isPracticeDeck(deck: Deck): boolean {
  return validateDeck(deck).length === 0 && getDuelSupportIssues(deck).length === 0
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.'
}

const OUTCOME_PLURALS = { win: 'wins', loss: 'losses', draw: 'draws' } as const

function outcomeLabel(outcome: MatchRecord['outcome'], count: number): string {
  return count === 1 ? outcome : OUTCOME_PLURALS[outcome]
}

function isAiDifficulty(value: string): value is AiDifficulty {
  return value === 'beginner' || value === 'intermediate' || value === 'advanced'
}

function App() {
  const [initialStorage] = useState(() => {
    let decks: Deck[]
    let matchHistory: MatchRecord[] = []
    let replays: DuelReplay[] = []
    const errors: string[] = []
    try {
      const saved = loadDecks()
      decks = saved.length > 0 ? saved : [createEmptyDeck()]
    } catch (error) {
      decks = [createEmptyDeck()]
      errors.push(errorMessage(error))
    }
    try {
      matchHistory = loadMatchHistory()
    } catch (error) {
      errors.push(errorMessage(error))
    }
    try {
      replays = loadDuelReplays()
    } catch (error) {
      errors.push(errorMessage(error))
    }
    return { decks, matchHistory, replays, error: errors.join(' ') }
  })
  const [view, setViewState] = useState<View>(() => viewFromHash(window.location.hash))
  const [account, setAccount] = useState<AccountInfo | null>(null)
  const [aiDifficulty, setAiDifficulty] = useState<AiDifficulty>('intermediate')
  const [decks, setDecks] = useState<Deck[]>(initialStorage.decks)
  const [matchHistory, setMatchHistory] = useState(initialStorage.matchHistory)
  const [replays, setReplays] = useState(initialStorage.replays)
  const [activeReplay, setActiveReplay] = useState<DuelReplay | null>(null)
  const [replayIndex, setReplayIndex] = useState(0)
  const [selectedDeckId, setSelectedDeckId] = useState<string>(initialStorage.decks[0].id)
  const [searchResults, setSearchResults] = useState<CardDefinition[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [actionError, setActionError] = useState(initialStorage.error)
  const [duel, setDuel] = useState<DuelState | null>(null)
  const soloMatch = useRef<{
    id: string
    difficulty: AiDifficulty
    deckName: string
  } | null>(null)
  const soloReplayStates = useRef<DuelState[]>([])
  const [replayPlaying, setReplayPlaying] = useState(false)
  const [toasts, setToasts] = useState<Toast[]>([])
  const nextToastId = useRef(0)

  const mainRef = useRef<HTMLElement>(null)

  /** Brief, polite confirmation that never takes focus. Errors keep using the persistent alert. */
  const showToast = useCallback((message: string, tone: Toast['tone'] = 'success') => {
    nextToastId.current += 1
    const id = nextToastId.current
    setToasts((current) => [...current.slice(-2), { id, tone, message }])
    window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id))
    }, TOAST_DURATION_MS)
  }, [])

  const replayLastIndex = activeReplay ? activeReplay.states.length - 1 : 0
  const replayAtEnd = replayIndex >= replayLastIndex
  const replayIsPlaying = replayPlaying && !replayAtEnd

  // Replay autoplay advances one recorded state at a time and stops on the last one.
  useEffect(() => {
    if (!replayIsPlaying) return
    const timer = window.setTimeout(() => {
      setReplayIndex((index) => Math.min(index + 1, replayLastIndex))
    }, REPLAY_STEP_MS)
    return () => window.clearTimeout(timer)
  }, [replayIsPlaying, replayIndex, replayLastIndex])
  const lastView = useRef(view)

  /** Changes the screen and records it in browser history so Back and links work. */
  const navigate = useCallback((next: View) => {
    setViewState(next)
    const hash = next === 'home' ? '#/' : `#/${next}`
    if (window.location.hash !== hash) window.history.pushState(null, '', hash)
  }, [])

  useEffect(() => {
    function handlePopState() {
      setViewState(viewFromHash(window.location.hash))
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  useEffect(() => {
    if (lastView.current === view) return
    lastView.current = view
    window.scrollTo({ top: 0 })
    mainRef.current?.focus({ preventScroll: true })
  }, [view])

  const activeDeck = useMemo(
    () => decks.find((deck) => deck.id === selectedDeckId) ?? decks[0],
    [decks, selectedDeckId],
  )

  function openReplay(replay: DuelReplay) {
    setActiveReplay(replay)
    setReplayIndex(0)
    setReplayPlaying(false)
    navigate('replay')
    setActionError('')
  }

  function rejectReplayAction() {
    setActionError('Replay playback is read-only.')
  }

  const handleMatchComplete = useCallback((record: MatchRecord) => {
    try {
      setMatchHistory(saveMatchRecord(record))
      setActionError('')
    } catch (error) {
      setActionError(errorMessage(error))
    }
  }, [])

  const handleReplayComplete = useCallback((replay: DuelReplay) => {
    try {
      setReplays(saveDuelReplay(replay))
      setActionError('')
    } catch (error) {
      setActionError(errorMessage(error))
    }
  }, [])

  useEffect(() => {
    const match = soloMatch.current
    if (!duel?.gameOver || !match) return
    const completedAt = Date.now()
    handleMatchComplete({
      id: match.id,
      mode: 'solo',
      opponent: `${match.difficulty[0].toUpperCase()}${match.difficulty.slice(1)} AI`,
      outcome: duel.winner === null ? 'draw' : duel.winner === 0 ? 'win' : 'loss',
      turns: duel.turn,
      completedAt,
    })
    handleReplayComplete({
      id: match.id,
      mode: 'solo',
      deckName: match.deckName,
      opponent: `${match.difficulty[0].toUpperCase()}${match.difficulty.slice(1)} AI`,
      completedAt,
      states: appendReplayState(soloReplayStates.current, duel),
    })
  }, [duel, handleMatchComplete, handleReplayComplete])

  /** Saves decks to this device. Returns false, leaving the previous decks in place, when storage fails. */
  function persistDeckChanges(nextDecks: Deck[], nextSelectedId?: string): boolean {
    try {
      storeDecks(nextDecks)
      setDecks(nextDecks)
      if (nextSelectedId) setSelectedDeckId(nextSelectedId)
      setActionError('')
      return true
    } catch (error) {
      setActionError(`Could not save your deck: ${errorMessage(error)}`)
      return false
    }
  }

  const synchronizeDecks = useCallback(async () => {
    if (supabase) {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession()
      if (sessionError) throw sessionError
      if (!sessionData.session) throw new Error('Sign in before syncing decks.')
      const ownerId = sessionData.session.user.id
      const { data: remoteRows, error: loadError } = await supabase
        .from('saved_decks')
        .select('deck_key, deck_json')
        .eq('owner_id', ownerId)
      if (loadError) throw loadError
      const merged = new Map<string, Deck>()
      for (const row of remoteRows ?? []) {
        if (isDeck(row.deck_json)) merged.set(row.deck_key, row.deck_json)
      }
      for (const deck of decks) {
        const remote = merged.get(deck.id)
        if (!remote || deck.updatedAt > remote.updatedAt) merged.set(deck.id, deck)
      }
      const mergedDecks = [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt)
      const rows = mergedDecks.map((deck) => ({
        owner_id: ownerId,
        deck_key: deck.id,
        // The database requires 1-80 characters; one bad name must not block the whole sync.
        name: deck.name.trim().slice(0, 80) || 'Untitled deck',
        main_cards: deck.main,
        extra_cards: deck.extra,
        side_cards: deck.side,
        deck_json: deck,
        updated_at: new Date(deck.updatedAt).toISOString(),
      }))
      if (rows.length > 0) {
        const { error: saveError } = await supabase
          .from('saved_decks')
          .upsert(rows, { onConflict: 'owner_id,deck_key' })
        if (saveError) throw saveError
      }
      storeDecks(mergedDecks)
      setDecks(mergedDecks)
      return mergedDecks.length
    }
    const apiBaseUrl = getSupabaseApiBaseUrl()
    const remoteResponse = await fetch(`${apiBaseUrl}/api/account/decks`, { credentials: 'same-origin' })
    const remoteResult: unknown = await remoteResponse.json()
    if (!remoteResponse.ok) {
      const message = remoteResult && typeof remoteResult === 'object' &&
        'message' in remoteResult && typeof remoteResult.message === 'string'
        ? remoteResult.message
        : 'Could not load decks from the account.'
      throw new Error(message)
    }
    if (!remoteResult || typeof remoteResult !== 'object' ||
      !('decks' in remoteResult) || !Array.isArray(remoteResult.decks) ||
      !remoteResult.decks.every(isDeck)) {
      throw new Error('The server returned an invalid account deck list.')
    }

    const merged = new Map<string, Deck>()
    for (const deck of remoteResult.decks) merged.set(deck.id, deck)
    for (const deck of decks) {
      const remote = merged.get(deck.id)
      if (!remote || deck.updatedAt > remote.updatedAt) merged.set(deck.id, deck)
    }
    const mergedDecks = [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt)
    const saveResponse = await fetch(`${apiBaseUrl}/api/account/decks`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decks: mergedDecks }),
    })
    const savedResult: unknown = await saveResponse.json()
    if (!saveResponse.ok) {
      const message = savedResult && typeof savedResult === 'object' &&
        'message' in savedResult && typeof savedResult.message === 'string'
        ? savedResult.message
        : 'Could not save decks to the account.'
      throw new Error(message)
    }
    if (!savedResult || typeof savedResult !== 'object' ||
      !('decks' in savedResult) || !Array.isArray(savedResult.decks) ||
      !savedResult.decks.every(isDeck)) {
      throw new Error('The server returned an invalid synchronized deck list.')
    }

    const savedDecks: Deck[] = savedResult.decks
    storeDecks(savedDecks)
    setDecks(savedDecks)
    return savedDecks.length
  }, [decks])

  const synchronizeMatches = useCallback(async () => {
    if (supabase) {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession()
      if (sessionError) throw sessionError
      if (!sessionData.session) throw new Error('Sign in before syncing match history.')
      const playerId = sessionData.session.user.id
      const { data: remoteRows, error: loadError } = await supabase
        .from('match_history')
        .select('match_id, match_json')
        .eq('player_id', playerId)
      if (loadError) throw loadError
      const merged = new Map<string, MatchRecord>()
      for (const row of remoteRows ?? []) {
        if (isMatchRecord(row.match_json)) merged.set(row.match_id, row.match_json)
      }
      for (const match of matchHistory) {
        const remote = merged.get(match.id)
        if (!remote || match.completedAt > remote.completedAt) merged.set(match.id, match)
      }
      const mergedMatches = [...merged.values()]
        .sort((a, b) => b.completedAt - a.completedAt)
        .slice(0, 50)
      const rows = mergedMatches
        .filter((match) => match.mode === 'solo')
        .map((match) => ({
          match_id: match.id,
          player_id: playerId,
          opponent_name: match.opponent,
          mode: match.mode,
          outcome: match.outcome,
          turns: match.turns,
          completed_at: new Date(match.completedAt).toISOString(),
          match_json: match,
          server_verified: match.mode === 'solo' ? false : true,
        }))
      if (rows.length > 0) {
        const { error: saveError } = await supabase
          .from('match_history')
          .upsert(rows, { onConflict: 'player_id,match_id' })
        if (saveError) throw saveError
      }
      storeMatchHistory(mergedMatches)
      setMatchHistory(mergedMatches)
      return mergedMatches.length
    }
    const apiBaseUrl = getSupabaseApiBaseUrl()
    const remoteResponse = await fetch(`${apiBaseUrl}/api/account/matches`, { credentials: 'same-origin' })
    const remoteResult: unknown = await remoteResponse.json()
    if (!remoteResponse.ok) {
      const message = remoteResult && typeof remoteResult === 'object' &&
        'message' in remoteResult && typeof remoteResult.message === 'string'
        ? remoteResult.message
        : 'Could not load match history from the account.'
      throw new Error(message)
    }
    if (!remoteResult || typeof remoteResult !== 'object' ||
      !('matches' in remoteResult) || !Array.isArray(remoteResult.matches) ||
      !remoteResult.matches.every(isMatchRecord)) {
      throw new Error('The server returned an invalid account match history.')
    }

    const merged = new Map<string, MatchRecord>()
    for (const match of remoteResult.matches) merged.set(match.id, match)
    for (const match of matchHistory) {
      const remote = merged.get(match.id)
      if (!remote || match.completedAt > remote.completedAt) merged.set(match.id, match)
    }
    const mergedMatches = [...merged.values()]
      .sort((a, b) => b.completedAt - a.completedAt)
      .slice(0, 50)
    const saveResponse = await fetch(`${apiBaseUrl}/api/account/matches`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ matches: mergedMatches }),
    })
    const savedResult: unknown = await saveResponse.json()
    if (!saveResponse.ok) {
      const message = savedResult && typeof savedResult === 'object' &&
        'message' in savedResult && typeof savedResult.message === 'string'
        ? savedResult.message
        : 'Could not save match history to the account.'
      throw new Error(message)
    }
    if (!savedResult || typeof savedResult !== 'object' ||
      !('matches' in savedResult) || !Array.isArray(savedResult.matches) ||
      !savedResult.matches.every(isMatchRecord)) {
      throw new Error('The server returned an invalid synchronized match history.')
    }

    const savedMatches: MatchRecord[] = savedResult.matches
    storeMatchHistory(savedMatches)
    setMatchHistory(savedMatches)
    return savedMatches.length
  }, [matchHistory])

  const synchronizeReplays = useCallback(async () => {
    if (supabase) {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession()
      if (sessionError) throw sessionError
      if (!sessionData.session) throw new Error('Sign in before syncing replays.')
      const ownerId = sessionData.session.user.id
      const { data: remoteRows, error: loadError } = await supabase
        .from('saved_replays')
        .select('replay_id, replay_json')
        .eq('owner_id', ownerId)
        .order('completed_at', { ascending: false })
        .limit(5)
      if (loadError) throw loadError
      const merged = new Map<string, DuelReplay>()
      for (const row of remoteRows ?? []) {
        try {
          merged.set(row.replay_id, expandDuelReplay(row.replay_json))
        } catch {
          // Ignore malformed remote replays rather than blocking valid local data.
        }
      }
      for (const replay of replays) {
        const remote = merged.get(replay.id)
        if (!remote || replay.completedAt > remote.completedAt) merged.set(replay.id, replay)
      }
      const mergedReplays = [...merged.values()]
        .sort((a, b) => b.completedAt - a.completedAt)
        .slice(0, 5)
      const rows = mergedReplays.map((replay) => ({
        owner_id: ownerId,
        replay_id: replay.id,
        replay_json: compactDuelReplay(replay),
        completed_at: new Date(replay.completedAt).toISOString(),
      }))
      if (rows.length > 0) {
        const { error: saveError } = await supabase
          .from('saved_replays')
          .upsert(rows, { onConflict: 'owner_id,replay_id'})
        if (saveError) throw saveError
      }
      if (mergedReplays.length === 5) {
        // Accounts keep their newest 5 replays, as server-stored accounts do. Only rows older
        // than every kept replay are removed, so a newer upload from another device survives.
        const { error: pruneError } = await supabase
          .from('saved_replays')
          .delete()
          .eq('owner_id', ownerId)
          .lt('completed_at', new Date(mergedReplays[4].completedAt).toISOString())
        if (pruneError) throw pruneError
      }
      const localReplays = storeDuelReplays(mergedReplays)
      setReplays(localReplays)
      return localReplays.length
    }
    const apiBaseUrl = getSupabaseApiBaseUrl()
    const remoteResponse = await fetch(`${apiBaseUrl}/api/account/replays`, { credentials: 'same-origin' })
    const remoteResult: unknown = await remoteResponse.json()
    if (!remoteResponse.ok || !remoteResult || typeof remoteResult !== 'object' ||
      !('replays' in remoteResult) || !Array.isArray(remoteResult.replays)) {
      const message = remoteResult && typeof remoteResult === 'object' &&
        'message' in remoteResult && typeof remoteResult.message === 'string'
        ? remoteResult.message
        : 'Could not load replays from the account.'
      throw new Error(message)
    }

    const remoteReplays = remoteResult.replays.map(expandDuelReplay)
    const merged = new Map<string, DuelReplay>()
    for (const replay of remoteReplays) merged.set(replay.id, replay)
    for (const replay of replays) {
      const remote = merged.get(replay.id)
      if (!remote || replay.completedAt > remote.completedAt) merged.set(replay.id, replay)
    }
    const mergedReplays = [...merged.values()]
      .sort((a, b) => b.completedAt - a.completedAt)
      .slice(0, 5)
      .map(compactDuelReplay)
    const saveResponse = await fetch(`${apiBaseUrl}/api/account/replays`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ replays: mergedReplays }),
    })
    const savedResult: unknown = await saveResponse.json()
    if (!saveResponse.ok || !savedResult || typeof savedResult !== 'object' ||
      !('replays' in savedResult) || !Array.isArray(savedResult.replays)) {
      const message = savedResult && typeof savedResult === 'object' &&
        'message' in savedResult && typeof savedResult.message === 'string'
        ? savedResult.message
        : 'Could not save replays to the account.'
      throw new Error(message)
    }

    const savedReplays = savedResult.replays.map(expandDuelReplay)
    const localReplays = storeDuelReplays(savedReplays)
    setReplays(localReplays)
    return localReplays.length
  }, [replays])

  async function handleSearch(query: CardSearch) {
    setSearching(true)
    setSearchError('')
    setSearchResults([])
    try {
      setSearchResults(await searchCards(query))
    } catch (error) {
      setSearchError(errorMessage(error))
    } finally {
      setSearching(false)
    }
  }

  async function handleBuildPracticeDeck() {
    setSearching(true)
    setActionError('')
    try {
      const cards = await searchCards({ name: '', type: 'Normal Monster' })
      const practiceDeck = buildStarterDeck(cards)
      const nextDecks = [...decks, practiceDeck]
      storeDecks(nextDecks)
      setDecks(nextDecks)
      setSelectedDeckId(practiceDeck.id)
      setSearchResults(cards)
      navigate('decks')
      showToast(`Built “${practiceDeck.name}” with ${practiceDeck.main.length} cards.`)
    } catch (error) {
      setActionError(`Could not build a practice deck: ${errorMessage(error)}`)
    } finally {
      setSearching(false)
    }
  }

  function updateActiveDeck(updated: Deck) {
    if (!activeDeck) return
    const nextDecks = decks.map((deck) => deck.id === updated.id ? updated : deck)
    persistDeckChanges(nextDecks)
  }

  function createDeck() {
    const deck = createEmptyDeck()
    persistDeckChanges([...decks, deck], deck.id)
    navigate('decks')
  }

  function deleteActiveDeck() {
    if (!activeDeck || decks.length < 2) return
    const nextDecks = decks.filter((deck) => deck.id !== activeDeck.id)
    if (persistDeckChanges(nextDecks, nextDecks[0].id)) showToast(`Deleted “${activeDeck.name}”.`, 'info')
  }

  async function importDeck(file: File) {
    try {
      if (file.size > 256 * 1024) throw new Error('Deck files must be smaller than 256 KB.')
      const contents = await file.text()
      let imported: Deck
      if (file.name.toLowerCase().endsWith('.ydk')) {
        const ids = parseYdkDeckFile(contents)
        const cardIds = [...new Set([...ids.main, ...ids.extra, ...ids.side])]
        const cards = await fetchCardsByIds(cardIds)
        imported = createDeckFromYdkIds(
          ids,
          cards,
          file.name.replace(/\.ydk$/i, '').trim() || 'Imported YDK deck',
        )
      } else {
        imported = parseDeckFile(contents)
      }
      if (persistDeckChanges([...decks, imported], imported.id)) {
        const total = imported.main.length + imported.extra.length + imported.side.length
        showToast(`Imported “${imported.name}” with ${total} card${total === 1 ? '' : 's'}.`)
      }
      navigate('decks')
    } catch (error) {
      setActionError(errorMessage(error))
    }
  }

  function startDuel() {
    if (!activeDeck) return
    try {
      soloMatch.current = {
        id: crypto.randomUUID(),
        difficulty: aiDifficulty,
        deckName: activeDeck.name,
      }
      const initialDuel = createDuel(activeDeck, activeDeck)
      let nextDuel = initialDuel
      soloReplayStates.current = [initialDuel]
      if (nextDuel.currentPlayer === 1) {
        nextDuel = playAiTurn(nextDuel, aiDifficulty)
        soloReplayStates.current = appendReplayState(soloReplayStates.current, nextDuel)
      }
      setDuel(nextDuel)
      navigate('duel')
      setActionError('')
    } catch (error) {
      setActionError(errorMessage(error))
    }
  }

  function openSoloDuel() {
    if (!duel && activeDeck && isPracticeDeck(activeDeck)) startDuel()
    else navigate('duel')
  }

  function updateDuel(action: (current: DuelState) => DuelState) {
    if (!duel) return
    try {
      const next = action(duel)
      soloReplayStates.current = appendReplayState(soloReplayStates.current, next)
      setDuel(next)
      setActionError('')
    } catch (error) {
      setActionError(errorMessage(error))
    }
  }

  function finishUserTurn() {
    updateDuel((current) => {
      let next = endTurn(current)
      if (!next.gameOver && next.currentPlayer === 1) next = playAiTurn(next, aiDifficulty)
      return next
    })
  }

  const deckReady = activeDeck ? isPracticeDeck(activeDeck) : false
  const duelInProgress = duel !== null && !duel.gameOver
  const matchSummary = summarizeMatches(matchHistory)
  const latestDecks = recentDecks(decks, 4)
  const navItems: { view: Exclude<View, 'replay'>; label: string; Icon: Icon }[] = [
    { view: 'home', label: 'Overview', Icon: House },
    { view: 'decks', label: 'Deck Studio', Icon: Cards },
    { view: 'duel', label: 'Solo Duel', Icon: Sword },
    { view: 'online', label: 'Online', Icon: Globe },
    { view: 'account', label: 'Account', Icon: UserCircle },
  ]

  return (
    <div className="app-shell">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault()
          mainRef.current?.focus()
        }}
      >
        Skip to main content
      </a>
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="#/" onClick={(event) => {
            event.preventDefault()
            navigate('home')
          }}>
            <img className="brand-logo" src={aegisLogoUrl} alt="Aegis Arena home" width={168} height={44} />
          </a>
          <nav className="main-nav" aria-label="Main navigation">
            {navItems.map(({ view: itemView, label, Icon: ItemIcon }) => (
              <button
                key={itemView}
                type="button"
                className={view === itemView ? 'nav-active' : ''}
                aria-current={view === itemView ? 'page' : undefined}
                onClick={() => {
                  if (itemView === 'duel') openSoloDuel()
                  else navigate(itemView)
                }}
              >
                <ItemIcon aria-hidden="true" size={22} weight={view === itemView ? 'fill' : 'regular'} />
                <span>{label}</span>
              </button>
            ))}
          </nav>
          <button
            type="button"
            className={`profile-chip ${view === 'account' ? 'is-current' : ''}`}
            onClick={() => navigate('account')}
          >
            <span className="profile-avatar" aria-hidden="true">
              <span>{account?.username.slice(0, 1).toUpperCase() ?? 'G'}</span>
              <img src={avatarFrameUrl} alt="" />
            </span>
            <span className="profile-name">
              <strong>{account?.username ?? 'Guest'}</strong>
              <small>
                <span className={`profile-dot ${account ? 'is-online' : ''}`} aria-hidden="true" />
                {account ? 'Signed in' : 'Local profile'}
              </small>
            </span>
          </button>
        </div>
      </header>

      {actionError && (
        <div className="app-alert" role="alert">
          <WarningCircle aria-hidden="true" size={22} weight="fill" />
          <span>{actionError}</span>
          <button type="button" className="icon-button" aria-label="Dismiss error" onClick={() => setActionError('')}>
            <X aria-hidden="true" size={18} weight="bold" />
          </button>
        </div>
      )}

      <main id="main-content" ref={mainRef} tabIndex={-1}>
        {view === 'home' && (
          <section className="home-page page" aria-labelledby="home-heading">
            <header className="home-header">
              <div>
                <p className="eyebrow">{account ? `Welcome back, ${account.username}` : 'Welcome, duelist'}</p>
                <h1 id="home-heading">Choose your next duel</h1>
              </div>
              <p className="page-lede">
                Practise against a rules-driven AI or take your deck online. Both modes use Normal Monster rules.
              </p>
            </header>

            <div className="play-grid">
              <article className="play-card play-card-solo" aria-labelledby="play-solo-heading">
                <div className="play-card-head">
                  <span className="play-icon" aria-hidden="true"><Robot size={28} weight="duotone" /></span>
                  <div>
                    <p className="eyebrow">Practice</p>
                    <h2 id="play-solo-heading">Solo Duel</h2>
                  </div>
                </div>
                <p className="play-copy">Summons, battle, Life Points and turn flow against the AI, on this device.</p>
                <div className="play-deck">
                  <Cards aria-hidden="true" size={20} />
                  <span className="play-deck-name">
                    <small>Selected deck</small>
                    <strong>{activeDeck?.name ?? 'No deck selected'}</strong>
                  </span>
                  <span className={`status-chip ${deckReady ? 'is-ready' : 'is-blocked'}`}>
                    {deckReady
                      ? <><CheckCircle aria-hidden="true" size={16} weight="fill" /> Duel-ready</>
                      : <><Info aria-hidden="true" size={16} weight="fill" /> Not duel-ready</>}
                  </span>
                </div>
                <label className="field difficulty-picker">
                  <span className="field-label">AI opponent</span>
                  <select
                    value={aiDifficulty}
                    onChange={(event) => {
                      if (isAiDifficulty(event.target.value)) setAiDifficulty(event.target.value)
                    }}
                  >
                    <option value="beginner">Beginner · simple plays</option>
                    <option value="intermediate">Intermediate · tactical</option>
                    <option value="advanced">Advanced · cautious</option>
                  </select>
                </label>
                <div className="play-actions">
                  {duelInProgress ? (
                    <button type="button" className="button button-primary button-lg" onClick={() => navigate('duel')}>
                      <Play aria-hidden="true" size={18} weight="fill" /> Resume duel · Turn {duel.turn}
                    </button>
                  ) : deckReady ? (
                    <button type="button" className="button button-primary button-lg" onClick={startDuel}>
                      <Sword aria-hidden="true" size={18} weight="bold" /> Start solo duel
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="button button-primary button-lg"
                      onClick={handleBuildPracticeDeck}
                      disabled={searching}
                    >
                      {searching
                        ? <><span className="spinner" aria-hidden="true" /> Loading card data…</>
                        : <>Build a practice deck <ArrowRight aria-hidden="true" size={18} weight="bold" /></>}
                    </button>
                  )}
                  <button type="button" className="button button-outline button-lg" onClick={() => navigate('decks')}>
                    Open Deck Studio
                  </button>
                </div>
                {!deckReady && !duelInProgress && (
                  <p className="field-hint">
                    Solo duels need 40–60 Normal Monsters and no Extra or Side Deck cards.
                  </p>
                )}
              </article>

              <article className="play-card play-card-online" aria-labelledby="play-online-heading">
                <div className="play-card-head">
                  <span className="play-icon" aria-hidden="true"><Globe size={28} weight="duotone" /></span>
                  <div>
                    <p className="eyebrow">Multiplayer</p>
                    <h2 id="play-online-heading">Online Play</h2>
                  </div>
                </div>
                <p className="play-copy">Duel other players. The server validates every move and records verified results.</p>
                <ul className="play-features">
                  <li><CheckCircle aria-hidden="true" size={18} weight="fill" /> Casual and ranked matchmaking</li>
                  <li><CheckCircle aria-hidden="true" size={18} weight="fill" /> Private rooms with a shareable code</li>
                  <li><CheckCircle aria-hidden="true" size={18} weight="fill" /> Spectate live rooms</li>
                </ul>
                <div className="play-actions">
                  <button type="button" className="button button-gold button-lg" onClick={() => navigate('online')}>
                    Go online <ArrowRight aria-hidden="true" size={18} weight="bold" />
                  </button>
                </div>
              </article>
            </div>

            <div className="home-grid">
              <div className="home-column">
                <section className="record-panel panel" aria-labelledby="record-heading">
                  <div className="panel-heading">
                    <div>
                      <p className="eyebrow">On this device</p>
                      <h2 id="record-heading">Your record</h2>
                    </div>
                    <ChartBar aria-hidden="true" size={22} />
                  </div>
                  {matchSummary.played === 0 ? (
                    <div className="empty-state compact">
                      <p>No matches recorded yet. Finish a solo or online duel to start your record.</p>
                    </div>
                  ) : (
                    <>
                      <dl className="record-stats">
                        <div><dt>Played</dt><dd>{matchSummary.played}</dd></div>
                        <div className="is-win"><dt>Wins</dt><dd>{matchSummary.wins}</dd></div>
                        <div className="is-loss"><dt>Losses</dt><dd>{matchSummary.losses}</dd></div>
                        <div><dt>Draws</dt><dd>{matchSummary.draws}</dd></div>
                      </dl>
                      <div
                        className="record-bar"
                        role="img"
                        aria-label={`${matchSummary.wins} wins, ${matchSummary.losses} losses and ${matchSummary.draws} draws`}
                      >
                        {matchSummary.wins > 0 && <i className="is-win" style={{ flexGrow: matchSummary.wins }} />}
                        {matchSummary.losses > 0 && <i className="is-loss" style={{ flexGrow: matchSummary.losses }} />}
                        {matchSummary.draws > 0 && <i className="is-draw" style={{ flexGrow: matchSummary.draws }} />}
                      </div>
                      <p className="record-foot">
                        Win rate <b>{matchSummary.winRate}%</b>
                        {matchSummary.streak && (
                          <> · Current streak <b>{matchSummary.streak.length} {outcomeLabel(matchSummary.streak.outcome, matchSummary.streak.length)}</b></>
                        )}
                      </p>
                    </>
                  )}
                </section>

                <section className="decks-panel panel" aria-labelledby="decks-heading">
                  <div className="panel-heading">
                    <div>
                      <p className="eyebrow">Recently edited</p>
                      <h2 id="decks-heading">Your decks</h2>
                    </div>
                    <span className="count-badge">{decks.length} saved</span>
                  </div>
                  <ul className="deck-shortcuts">
                    {latestDecks.map((deck) => {
                      const ready = isPracticeDeck(deck)
                      const selected = deck.id === activeDeck?.id
                      return (
                        <li key={deck.id} className={selected ? 'is-selected' : ''}>
                          <span className="deck-shortcut-name">
                            <strong>{deck.name}</strong>
                            <small>
                              {deck.main.length} main · {deck.extra.length} extra · edited {formatRelativeTime(deck.updatedAt)}
                            </small>
                          </span>
                          <span className="deck-shortcut-tags">
                            {selected && <span className="badge badge-primary">Selected</span>}
                            <span className={`status-chip ${ready ? 'is-ready' : 'is-blocked'}`}>
                              {ready ? 'Duel-ready' : 'Not duel-ready'}
                            </span>
                          </span>
                          <button
                            type="button"
                            className="button button-quiet button-sm"
                            aria-label={`Edit ${deck.name}`}
                            onClick={() => {
                              setSelectedDeckId(deck.id)
                              navigate('decks')
                            }}
                          >
                            <PencilSimple aria-hidden="true" size={16} /> Edit
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                  <button type="button" className="button button-quiet button-sm" onClick={createDeck}>
                    New deck
                  </button>
                </section>
              </div>

              <div className="home-column">
                <section className="match-history panel" aria-labelledby="recent-matches-heading">
                  <div className="panel-heading">
                    <div>
                      <p className="eyebrow">On this device</p>
                      <h2 id="recent-matches-heading">Recent matches</h2>
                    </div>
                    <span className="count-badge">{matchHistory.length} saved</span>
                  </div>
                  {matchHistory.length === 0 ? (
                    <div className="empty-state compact">
                      <span className="empty-icon" aria-hidden="true"><ClockCounterClockwise size={28} /></span>
                      <p>Completed solo and online matches will appear here, with replays where they were recorded.</p>
                    </div>
                  ) : (
                    <ol className="match-history-list">
                      {matchHistory.slice(0, 6).map((match) => {
                        const replay = replays.find((item) => item.id === match.id)
                        return (
                          <li key={match.id}>
                            <span className={`match-outcome ${match.outcome}`}>{match.outcome}</span>
                            <span className="match-opponent">
                              {match.opponent}
                              <small>
                                {match.mode === 'online' ? 'Online' : 'Solo'} · Turn {match.turns} ·{' '}
                                <time
                                  dateTime={new Date(match.completedAt).toISOString()}
                                  title={new Date(match.completedAt).toLocaleString()}
                                >
                                  {formatRelativeTime(match.completedAt)}
                                </time>
                              </small>
                            </span>
                            {replay ? (
                              <button
                                type="button"
                                className="button button-quiet button-sm"
                                aria-label={`Watch replay against ${match.opponent}`}
                                onClick={() => openReplay(replay)}
                              >
                                <Play aria-hidden="true" size={16} weight="fill" /> Replay
                              </button>
                            ) : <span className="match-no-replay">No replay</span>}
                          </li>
                        )
                      })}
                    </ol>
                  )}
                </section>

                <section className="profile-panel panel" aria-labelledby="profile-heading">
                  <div className="profile-panel-body">
                    <span className="profile-avatar profile-avatar-lg" aria-hidden="true">
                      <span>{account?.username.slice(0, 1).toUpperCase() ?? 'G'}</span>
                      <img src={avatarFrameUrl} alt="" />
                    </span>
                    <div>
                      <h2 id="profile-heading">{account?.username ?? 'Guest duelist'}</h2>
                      <p>
                        {account
                          ? 'Signed in. Sync decks, matches and replays from your account.'
                          : 'Decks and results are saved on this device. Sign in to sync them to your account.'}
                      </p>
                    </div>
                  </div>
                  <button type="button" className="button button-outline button-sm" onClick={() => navigate('account')}>
                    <UserCircle aria-hidden="true" size={18} /> {account ? 'Open account' : 'Sign in or register'}
                  </button>
                </section>

                <section className="roadmap-panel panel" aria-labelledby="roadmap-heading">
                  <p className="eyebrow">Current build</p>
                  <h2 id="roadmap-heading">What’s supported</h2>
                  <ul className="roadmap-list">
                    {[
                      ['Deck building, .ydk import and local saves', true],
                      ['Normal Monster combat and AI', true],
                      ['Private online rooms and reconnection', true],
                      ['Accounts and casual online standings', true],
                      ['Ranked matchmaking queue', true],
                      ['Card effects, Spells and Traps', false],
                    ].map(([label, done]) => (
                      <li key={String(label)} className={done ? 'roadmap-done' : ''}>
                        {done
                          ? <CheckCircle aria-hidden="true" size={18} weight="fill" />
                          : <Circle aria-hidden="true" size={18} />}
                        <span>{label}<span className="sr-only">{done ? ' (available)' : ' (not yet supported)'}</span></span>
                      </li>
                    ))}
                  </ul>
                </section>
              </div>
            </div>
          </section>
        )}

        {view === 'decks' && activeDeck && (
          <DeckBuilder
            decks={decks}
            deck={activeDeck}
            results={searchResults}
            searching={searching}
            searchError={searchError}
            onSelectDeck={setSelectedDeckId}
            onUpdateDeck={updateActiveDeck}
            onCreateDeck={createDeck}
            onDeleteDeck={deleteActiveDeck}
            onSearch={handleSearch}
            onBuildPracticeDeck={handleBuildPracticeDeck}
            onImport={importDeck}
            onStartDuel={startDuel}
          />
        )}

        {view === 'account' && (
          <AccountPanel
            account={account}
            localDeckCount={decks.length}
            localMatchCount={matchHistory.length}
            localReplayCount={replays.length}
            onAccountChange={setAccount}
            onSyncDecks={synchronizeDecks}
            onSyncMatches={synchronizeMatches}
            onSyncReplays={synchronizeReplays}
          />
        )}

        {view === 'duel' && duel && (
          <DuelBoard
            state={duel}
            selectedDeckName={activeDeck?.name ?? 'Practice Duel'}
            aiDifficulty={aiDifficulty}
            onSummon={(uid, tributes) => updateDuel((current) => normalSummon(current, 0, uid, tributes))}
            onSet={(uid, tributes) => updateDuel((current) => setMonster(current, 0, uid, tributes))}
            onFlip={(uid) => updateDuel((current) => flipSummon(current, 0, uid))}
            onChangePosition={(uid) => updateDuel((current) => changeBattlePosition(current, 0, uid))}
            onAttack={(attackerUid, targetUid) => updateDuel((current) => attack(current, 0, attackerUid, targetUid))}
            onAdvancePhase={() => updateDuel(advancePhase)}
            onEndTurn={finishUserTurn}
            onSurrender={() => updateDuel((current) => surrender(current, 0))}
            onRestart={deckReady ? startDuel : undefined}
            onExit={() => navigate('decks')}
          />
        )}

        {view === 'online' && activeDeck && (
          <OnlineDuel
            deck={activeDeck}
            deckName={activeDeck.name}
            deckIsPlayable={deckReady}
            onOpenDeckStudio={() => navigate('decks')}
            onMatchComplete={handleMatchComplete}
            onReplayComplete={handleReplayComplete}
          />
        )}

        {view === 'replay' && activeReplay && activeReplay.states[replayIndex] && (
          <section className="replay-view">
            <DuelBoard
              toolbar={
                <div className="replay-controls panel" role="group" aria-label="Replay playback">
                  <button
                    type="button"
                    className="button button-primary button-sm replay-play"
                    aria-pressed={replayIsPlaying}
                    onClick={() => {
                      if (replayIsPlaying) {
                        setReplayPlaying(false)
                        return
                      }
                      if (replayAtEnd) setReplayIndex(0)
                      setReplayPlaying(true)
                    }}
                  >
                    {replayIsPlaying
                      ? <><Pause aria-hidden="true" size={16} weight="fill" /> Pause</>
                      : <><Play aria-hidden="true" size={16} weight="fill" /> {replayAtEnd ? 'Play from start' : 'Play'}</>}
                  </button>
                  <div className="replay-scrubber">
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Previous step"
                      disabled={replayIndex === 0}
                      onClick={() => setReplayIndex((index) => Math.max(index - 1, 0))}
                    >
                      <CaretLeft aria-hidden="true" size={20} weight="bold" />
                    </button>
                    <label className="sr-only" htmlFor="replay-step">Replay step</label>
                    <input
                      id="replay-step"
                      type="range"
                      min={0}
                      max={replayLastIndex}
                      value={replayIndex}
                      aria-valuetext={`Step ${replayIndex + 1} of ${replayLastIndex + 1}`}
                      onChange={(event) => setReplayIndex(Number(event.target.value))}
                    />
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Next step"
                      disabled={replayAtEnd}
                      onClick={() => setReplayIndex((index) => Math.min(index + 1, replayLastIndex))}
                    >
                      <CaretRight aria-hidden="true" size={20} weight="bold" />
                    </button>
                    <span className="replay-step-label">
                      Step {replayIndex + 1} / {replayLastIndex + 1} · Turn {activeReplay.states[replayIndex].turn}
                    </span>
                  </div>
                </div>
              }
              state={activeReplay.states[replayIndex]}
              selectedDeckName={`${activeReplay.deckName} vs ${activeReplay.opponent}`}
              mode="replay"
              replayMode={activeReplay.mode}
              actionsEnabled={false}
              onSummon={rejectReplayAction}
              onSet={rejectReplayAction}
              onFlip={rejectReplayAction}
              onChangePosition={rejectReplayAction}
              onAttack={rejectReplayAction}
              onAdvancePhase={rejectReplayAction}
              onEndTurn={rejectReplayAction}
              onSurrender={rejectReplayAction}
              onExit={() => navigate('home')}
            />
          </section>
        )}

        {view === 'duel' && !duel && (
          <section className="empty-duel panel">
            <span className="empty-icon" aria-hidden="true"><Sword size={32} /></span>
            <h1>{deckReady ? 'Ready for a practice duel' : 'Prepare a legal practice deck first'}</h1>
            <p>
              {deckReady
                ? `Duel the ${aiDifficulty} AI with “${activeDeck?.name ?? 'your deck'}”.`
                : 'Solo duels need a deck of 40–60 Normal Monsters with no Extra or Side Deck cards.'}
            </p>
            <div className="empty-actions">
              {deckReady && (
                <button type="button" className="button button-primary" onClick={startDuel}>
                  Start duel <ArrowRight aria-hidden="true" size={18} weight="bold" />
                </button>
              )}
              <button
                type="button"
                className={`button ${deckReady ? 'button-quiet' : 'button-primary'}`}
                onClick={() => navigate('decks')}
              >
                Open Deck Studio
              </button>
            </div>
          </section>
        )}
      </main>

      <div className="toast-region" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast is-${toast.tone}`}>
            {toast.tone === 'success'
              ? <CheckCircle aria-hidden="true" size={18} weight="fill" />
              : <Info aria-hidden="true" size={18} weight="fill" />}
            <span>{toast.message}</span>
          </div>
        ))}
      </div>

      <footer className="site-footer">
        <span className="footer-brand">Aegis/Arena <i>Independent community project</i></span>
        <span>Card data via YGOPRODeck · No card artwork distributed</span>
        <span>Rules support is limited to the modes shown in-game</span>
      </footer>
    </div>
  )
}

export default App
