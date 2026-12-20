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
import deckIconUrl from './assets/svg/icon-deck.svg'
import playIconUrl from './assets/svg/icon-play.svg'
import onlineIconUrl from './assets/svg/icon-online.svg'
import profileIconUrl from './assets/svg/icon-profile.svg'

type View = 'home' | 'decks' | 'duel' | 'online' | 'replay' | 'account'

function isPracticeDeck(deck: Deck): boolean {
  return validateDeck(deck).length === 0 && getDuelSupportIssues(deck).length === 0
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.'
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
  const [view, setView] = useState<View>('home')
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

  const activeDeck = useMemo(
    () => decks.find((deck) => deck.id === selectedDeckId) ?? decks[0],
    [decks, selectedDeckId],
  )

  function openReplay(replay: DuelReplay) {
    setActiveReplay(replay)
    setReplayIndex(0)
    setView('replay')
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

  function persistDeckChanges(nextDecks: Deck[], nextSelectedId?: string) {
    try {
      storeDecks(nextDecks)
      setDecks(nextDecks)
      if (nextSelectedId) setSelectedDeckId(nextSelectedId)
      setActionError('')
    } catch (error) {
      setActionError(`Could not save your deck: ${errorMessage(error)}`)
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
      setView('decks')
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
    setView('decks')
  }

  function deleteActiveDeck() {
    if (!activeDeck || decks.length < 2) return
    const nextDecks = decks.filter((deck) => deck.id !== activeDeck.id)
    persistDeckChanges(nextDecks, nextDecks[0].id)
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
      persistDeckChanges([...decks, imported], imported.id)
      setView('decks')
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
      setView('duel')
      setActionError('')
    } catch (error) {
      setActionError(errorMessage(error))
    }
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

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#" onClick={(event) => {
          event.preventDefault()
          setView('home')
        }}>
          <img className="brand-logo" src={aegisLogoUrl} alt="Aegis Arena" />
        </a>
        <nav className="main-nav" aria-label="Main navigation">
          <button type="button" className={view === 'home' ? 'nav-active' : ''} onClick={() => setView('home')}><span>Overview</span></button>
          <button type="button" className={view === 'decks' ? 'nav-active' : ''} onClick={() => setView('decks')}><img src={deckIconUrl} alt="" /> <span>Deck Studio</span></button>
          <button type="button" className={view === 'account' ? 'nav-active' : ''} onClick={() => setView('account')}>
            <img src={profileIconUrl} alt="" /> <span>{account?.username ?? 'Account'}</span>
          </button>
          <button
            type="button"
            className={view === 'duel' ? 'nav-active' : ''}
            onClick={() => duel ? setView('duel') : startDuel()}
          >
            <img src={playIconUrl} alt="" /> <span>Solo Duel</span>
          </button>
          <button type="button" className={view === 'online' ? 'nav-active' : ''} onClick={() => setView('online')}><img src={onlineIconUrl} alt="" /> <span>Online</span></button>
        </nav>
        <div className="profile-chip">
          <span className="profile-avatar" aria-hidden="true">
            <span>{account?.username.slice(0, 1).toUpperCase() ?? 'P'}</span>
            <img src={avatarFrameUrl} alt="" />
          </span>
          <span className="profile-dot" /> {account?.username ?? 'LOCAL PROFILE'}
        </div>
      </header>

      {actionError && (
        <div className="app-alert" role="alert">
          <span>{actionError}</span>
          <button type="button" aria-label="Dismiss error" onClick={() => setActionError('')}>×</button>
        </div>
      )}

      <main>
        {view === 'home' && (
          <section className="home-page">
            <div className="hero-panel">
              <div className="hero-content">
                <span className="status-label"><i /> EARLY ACCESS · LOCAL BUILD</span>
                <h1>Outplay.<br /><span>Outthink.</span></h1>
                <p className="hero-copy">
                  A new arena for thoughtful duels. Build a deck, learn the board,
                  and test your lines against a basic rules-driven opponent.
                </p>
                <div className="hero-actions">
                  <button type="button" className="button button-primary hero-cta" onClick={handleBuildPracticeDeck} disabled={searching}>
                    {searching ? 'Loading card data…' : 'Build a practice deck'}
                    <span aria-hidden="true">→</span>
                  </button>
                  <button type="button" className="button button-outline" onClick={() => setView('decks')}>
                    Open Deck Studio
                  </button>
                </div>
                <label className="difficulty-picker">
                  <span>PRACTICE OPPONENT</span>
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
                  <small>Difficulty applies to the Normal Monster practice rules only.</small>
                </label>
                <div className="hero-caption"><span>01</span> A focused playable slice — not a full simulator</div>
              </div>
              <div className="hero-graphic" aria-hidden="true">
                <div className="orbit orbit-one" />
                <div className="orbit orbit-two" />
                <div className="hero-emblem"><span>✦</span></div>
                <div className="floating-stat stat-top"><small>DUEL ENGINE</small><b>LOCAL · RULES-DRIVEN</b></div>
                <div className="floating-stat stat-bottom"><small>SUPPORTED CARDS</small><b>NORMAL MONSTERS</b></div>
                <div className="graphic-spark spark-one">✦</div>
                <div className="graphic-spark spark-two">✧</div>
              </div>
            </div>

            <div className="overview-strip">
              <div><span className="strip-number">01</span><strong>Deck Studio</strong><span>Search, build, save, import and export.</span></div>
              <div><span className="strip-number">02</span><strong>Solo Practice</strong><span>Summons, battle, LP and turn flow.</span></div>
              <div><span className="strip-number">03</span><strong>Private rooms</strong><span>Real-time, server-validated duels.</span></div>
            </div>

            <section className="match-history panel" aria-label="Recent match history">
              <div className="match-history-heading">
                <div>
                  <p className="eyebrow">LOCAL PROFILE</p>
                  <h2>Recent matches</h2>
                </div>
                <span>{matchHistory.length} saved</span>
              </div>
              {matchHistory.length === 0 ? (
                <p className="match-history-empty">Completed solo and online matches will appear here on this device.</p>
              ) : (
                <ol className="match-history-list">
                  {matchHistory.slice(0, 8).map((match) => (
                    <li key={match.id}>
                      <span className={`match-outcome ${match.outcome}`}>{match.outcome}</span>
                      <span className="match-opponent">
                        {match.opponent}
                        <small>
                          {match.mode} · Turn {match.turns} ·{' '}
                          <time dateTime={new Date(match.completedAt).toISOString()}>
                            {new Date(match.completedAt).toLocaleDateString()}
                          </time>
                        </small>
                      </span>
                      {replays.find((replay) => replay.id === match.id) ? (
                        <button
                          type="button"
                          className="button button-quiet replay-open-button"
                          onClick={() => {
                            const replay = replays.find((item) => item.id === match.id)
                            if (replay) openReplay(replay)
                          }}
                        >
                          Replay
                        </button>
                      ) : <span />}
                    </li>
                  ))}
                </ol>
              )}
            </section>

            <section className="roadmap-panel">
              <div>
                <p className="eyebrow">CURRENT BUILD</p>
                <h2>Start with the rules. Grow from there.</h2>
                <p>
                  This first milestone is an offline-capable deck editor and a constrained
                  Normal Monster duel mode with private server-hosted rooms. Card effects
                  remain unsupported. Accounts support deck/history sync, automatic
                  verified online results, casual standings, and ranked matchmaking.
                </p>
              </div>
              <div className="roadmap-list">
                <span><i className="roadmap-done" /> Deck building & local saves</span>
                <span><i className="roadmap-done" /> Normal Monster combat & AI</span>
                <span><i /> Full effect engine integration</span>
                <span><i className="roadmap-done" /> Private online rooms & reconnection</span>
                <span><i className="roadmap-done" /> Accounts & casual online standings</span>
                <span><i /> Full effect engine integration</span>
                <span><i className="roadmap-done" /> Ranked matchmaking queue</span>
              </div>
            </section>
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
            onExit={() => setView('decks')}
          />
        )}

        {view === 'online' && activeDeck && (
          <OnlineDuel
            deck={activeDeck}
            deckName={activeDeck.name}
            deckIsPlayable={isPracticeDeck(activeDeck)}
            onOpenDeckStudio={() => setView('decks')}
            onMatchComplete={handleMatchComplete}
            onReplayComplete={handleReplayComplete}
          />
        )}

        {view === 'replay' && activeReplay && activeReplay.states[replayIndex] && (
          <section className="replay-view">
            <div className="replay-controls panel">
              <div>
                <p className="eyebrow">SAVED DUEL · READ ONLY</p>
                <strong>{activeReplay.deckName} vs {activeReplay.opponent}</strong>
                <span>Step {replayIndex + 1} of {activeReplay.states.length}</span>
              </div>
              <div>
                <button
                  type="button"
                  className="button button-quiet"
                  disabled={replayIndex === 0}
                  onClick={() => setReplayIndex((index) => Math.max(index - 1, 0))}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="button button-primary"
                  disabled={replayIndex >= activeReplay.states.length - 1}
                  onClick={() => setReplayIndex((index) => Math.min(index + 1, activeReplay.states.length - 1))}
                >
                  Next
                </button>
              </div>
            </div>
            <DuelBoard
              state={activeReplay.states[replayIndex]}
              selectedDeckName={activeReplay.deckName}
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
              onExit={() => setView('home')}
            />
          </section>
        )}

        {view === 'duel' && !duel && (
          <section className="empty-duel panel">
            <span className="empty-symbol">✦</span>
            <h2>Prepare a legal practice deck first</h2>
            <p>The current duel mode requires 40–60 Normal Monsters and no Extra or Side Deck cards.</p>
            <button type="button" className="button button-primary" onClick={() => setView('decks')}>Open Deck Studio</button>
          </section>
        )}
      </main>

      <footer className="site-footer">
        <span>AEGIS/ARENA <i>INDEPENDENT COMMUNITY PROJECT</i></span>
        <span>Card data via YGOPRODeck · No card artwork distributed</span>
        <span>Rules support is limited to the modes shown in-game</span>
      </footer>
    </div>
  )
}

export default App
