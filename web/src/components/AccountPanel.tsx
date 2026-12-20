import { useEffect, useState, type FormEvent } from 'react'
import { ArrowsClockwise, CheckCircle, SignOut, Trophy, UserPlus, Users, WarningCircle } from '@phosphor-icons/react'
import {
  escapeLikePattern,
  isLeaderboardEntry,
  isValidUsername,
  pickProfileByUsername,
  toLeaderboardEntries,
  type LeaderboardEntry,
} from '../domain/profiles.ts'
import { getSupabaseApiBaseUrl, supabase } from '../domain/supabase.ts'

export interface AccountInfo {
  id: string
  username: string
  createdAt: number
}

interface TournamentEntry {
  id: string
  name: string
  format: string
  status: string
  startsAt: string | null
}

interface FriendRequest {
  requesterId: string
  addresseeId: string
  status: 'pending' | 'accepted' | 'blocked'
}

interface AccountPanelProps {
  account: AccountInfo | null
  localDeckCount: number
  localMatchCount: number
  localReplayCount: number
  onAccountChange: (account: AccountInfo | null) => void
  onSyncDecks: () => Promise<number>
  onSyncMatches: () => Promise<number>
  onSyncReplays: () => Promise<number>
}

function isAccount(value: unknown): value is AccountInfo {
  if (!value || typeof value !== 'object') return false
  const account = value as Record<string, unknown>
  return typeof account.id === 'string' &&
    typeof account.username === 'string' &&
    typeof account.createdAt === 'number' &&
    Number.isFinite(account.createdAt)
}

export function AccountPanel({
  account,
  localDeckCount,
  localMatchCount,
  localReplayCount,
  onAccountChange,
  onSyncDecks,
  onSyncMatches,
  onSyncReplays,
}: AccountPanelProps) {
  const [registering, setRegistering] = useState(false)
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [checking, setChecking] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [syncingMatches, setSyncingMatches] = useState(false)
  const [syncingReplays, setSyncingReplays] = useState(false)
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([])
  const [leaderboardLoading, setLeaderboardLoading] = useState(true)
  const [leaderboardError, setLeaderboardError] = useState('')
  const [tournaments, setTournaments] = useState<TournamentEntry[]>([])
  const [tournamentLoading, setTournamentLoading] = useState(true)
  const [tournamentError, setTournamentError] = useState('')
  const [friendName, setFriendName] = useState('')
  const [friends, setFriends] = useState<FriendRequest[]>([])
  const [friendLoading, setFriendLoading] = useState(true)
  const [friendError, setFriendError] = useState('')

  useEffect(() => {
    let active = true
    async function restoreSession() {
      try {
        if (supabase) {
          const { data: sessionData, error: sessionError } = await supabase.auth.getSession()
          if (sessionError) throw sessionError
          if (!sessionData.session) {
            if (active) onAccountChange(null)
            return
          }
          const user = sessionData.session.user
          const { data: profile } = await supabase
            .from('profiles')
            .select('username, created_at')
            .eq('id', user.id)
            .maybeSingle()
          if (active) onAccountChange({
            id: user.id,
            username: profile?.username ?? user.user_metadata.username ?? user.email?.split('@')[0] ?? 'Duelist',
            createdAt: new Date(profile?.created_at ?? user.created_at).getTime(),
          })
          return
        }
        const apiBaseUrl = getSupabaseApiBaseUrl()
        const response = await fetch(`${apiBaseUrl}/api/account/me`, { credentials: 'same-origin' })
        if (response.status === 401) {
          if (active) onAccountChange(null)
          return
        }
        const result: unknown = await response.json()
        if (!response.ok || !result || typeof result !== 'object' ||
          !('account' in result) || !isAccount(result.account)) {
          throw new Error('Could not restore the account session.')
        }
        if (active) onAccountChange(result.account)
      } catch (requestError) {
        if (active) setError(requestError instanceof Error
          ? requestError.message
          : 'Could not restore the account session.')
      } finally {
        if (active) setChecking(false)
      }
    }
    void restoreSession()
    return () => {
      active = false
    }
  }, [onAccountChange])

  useEffect(() => {
    let active = true
    async function loadLeaderboard() {
      try {
        if (supabase) {
          // Read the public standings view directly: no cross-origin call to the game server.
          const { data, error: standingsError } = await supabase
            .from('online_standings')
            .select('username, matches, wins, losses, draws, rating')
            .order('rating', { ascending: false })
            .order('wins', { ascending: false })
            .order('username', { ascending: true })
            .limit(50)
          if (standingsError) throw standingsError
          if (active) setLeaderboard(toLeaderboardEntries(data ?? []))
          return
        }
        const apiBaseUrl = getSupabaseApiBaseUrl()
        const response = await fetch(`${apiBaseUrl}/api/leaderboard`, { credentials: 'same-origin' })
        const result: unknown = await response.json()
        if (!response.ok || !result || typeof result !== 'object' ||
          !('entries' in result) || !Array.isArray(result.entries) ||
          !result.entries.every(isLeaderboardEntry)) {
          throw new Error('Could not load the online leaderboard.')
        }
        if (active) setLeaderboard(result.entries)
      } catch (requestError) {
        if (active) {
          setLeaderboardError(requestError instanceof Error
            ? requestError.message
            : 'Could not load the online leaderboard.')
        }
      } finally {
        if (active) setLeaderboardLoading(false)
      }
    }
    void loadLeaderboard()
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let active = true
    async function loadTournaments() {
      if (!supabase) {
        if (active) setTournamentLoading(false)
        return
      }
      try {
        const { data, error } = await supabase
          .from('tournaments')
          .select('id, name, format, status, starts_at')
          .in('status', ['open', 'active'])
          .order('starts_at', { ascending: true })
          .limit(20)
        if (error) throw error
        if (active) {
          setTournaments((data ?? []).map((row) => ({
            id: row.id,
            name: row.name,
            format: row.format,
            status: row.status,
            startsAt: row.starts_at,
          })))
        }
      } catch (requestError) {
        if (active) {
          setTournamentError(requestError instanceof Error
            ? requestError.message
            : 'Could not load tournaments.')
        }
      } finally {
        if (active) setTournamentLoading(false)
      }
    }
    void loadTournaments()
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let active = true
    async function loadFriends() {
      if (!supabase) {
        if (active) setFriendLoading(false)
        return
      }
      try {
        const { data: sessionData, error: sessionError } = await supabase.auth.getSession()
        if (sessionError) throw sessionError
        const session = sessionData.session
        if (!session) {
          if (active) setFriends([])
          return
        }
        const { data, error } = await supabase
          .from('friends')
          .select('requester_id, addressee_id, status')
          .or(`requester_id.eq.${session.user.id},addressee_id.eq.${session.user.id}`)
          .limit(50)
        if (error) throw error
        if (active) {
          setFriends((data ?? []).map((row) => ({
            requesterId: row.requester_id,
            addresseeId: row.addressee_id,
            status: row.status,
          })))
        }
      } catch (requestError) {
        if (active) {
          setFriendError(requestError instanceof Error
            ? requestError.message
            : 'Could not load friends.')
        }
      } finally {
        if (active) setFriendLoading(false)
      }
    }
    void loadFriends()
    return () => {
      active = false
    }
  }, [account])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (supabase) {
        if (registering) {
          const requestedName = username.trim()
          if (!isValidUsername(requestedName)) {
            throw new Error('Username must be 3–24 letters, numbers, or underscores.')
          }
          const { data: taken, error: lookupError } = await supabase
            .from('profiles')
            .select('id, username')
            .ilike('username', escapeLikePattern(requestedName))
            .limit(5)
          if (lookupError) throw lookupError
          if (pickProfileByUsername(taken ?? [], requestedName)) {
            throw new Error('That username is already registered.')
          }
          const { data, error } = await supabase.auth.signUp({
            email,
            password,
            options: { data: { username: requestedName } },
          })
          if (error) throw error
          if (!data.user) throw new Error('The server could not create the account.')
          if (!data.session) {
            // Email confirmation is enabled: the account exists but is not signed in yet.
            setPassword('')
            setRegistering(false)
            setNotice('Check your email to confirm your account, then sign in.')
            return
          }
          const { data: profile } = await supabase
            .from('profiles')
            .select('username, created_at')
            .eq('id', data.user.id)
            .maybeSingle()
          onAccountChange({
            id: data.user.id,
            username: profile?.username ?? username,
            createdAt: new Date(profile?.created_at ?? data.user.created_at).getTime(),
          })
          setPassword('')
          setNotice('Your account has been created.')
          return
        }
        const { data, error } = await supabase.auth.signInWithPassword({
          email,
          password,
        })
        if (error) throw error
        if (!data.user) throw new Error('The server could not restore the account.')
        const { data: profile } = await supabase
          .from('profiles')
          .select('username, created_at')
          .eq('id', data.user.id)
          .maybeSingle()
        onAccountChange({
          id: data.user.id,
          username: profile?.username ?? username,
          createdAt: new Date(profile?.created_at ?? data.user.created_at).getTime(),
        })
        setPassword('')
        setNotice('You are signed in.')
        return
      }
      const apiBaseUrl = getSupabaseApiBaseUrl()
      const response = await fetch(`${apiBaseUrl}/api/account/${registering ? 'register' : 'login'}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      })
      const result: unknown = await response.json()
      if (!response.ok) {
        const message = result && typeof result === 'object' &&
          'message' in result && typeof result.message === 'string'
          ? result.message
          : 'Account sign-in failed.'
        throw new Error(message)
      }
      if (!result || typeof result !== 'object' || !('account' in result) || !isAccount(result.account)) {
        throw new Error('The server returned an invalid account response.')
      }
      onAccountChange(result.account)
      setPassword('')
      setNotice(registering ? 'Your account has been created.' : 'You are signed in.')
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Account sign-in failed.')
    } finally {
      setBusy(false)
    }
  }

  async function signOut() {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (supabase) {
        const { error } = await supabase.auth.signOut()
        if (error) throw error
        onAccountChange(null)
        setNotice('You have signed out.')
        return
      }
      const apiBaseUrl = getSupabaseApiBaseUrl()
      const response = await fetch(`${apiBaseUrl}/api/account/logout`, {
        method: 'POST',
        credentials: 'same-origin',
      })
      if (!response.ok) throw new Error(`Sign-out failed (${response.status}).`)
      onAccountChange(null)
      setNotice('You have signed out.')
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Sign-out failed.')
    } finally {
      setBusy(false)
    }
  }

  async function resetPassword() {
    if (!supabase) {
      setError('Password recovery is available only when Supabase authentication is configured.')
      return
    }
    if (!email.trim()) {
      setError('Enter your email address before requesting password recovery.')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: window.location.origin,
      })
      if (error) throw error
      setNotice('Password recovery email sent. Check your inbox.')
    } catch (requestError) {
      setError(requestError instanceof Error
        ? requestError.message
        : 'Could not request password recovery.')
    } finally {
      setBusy(false)
    }
  }

  async function joinTournament(tournamentId: string) {
    if (!supabase) {
      setError('Tournament registration requires Supabase authentication.')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession()
      if (sessionError) throw sessionError
      const session = sessionData.session
      if (!session) throw new Error('Sign in before joining a tournament.')
      const { error } = await supabase
        .from('tournament_entries')
        .insert({
          tournament_id: tournamentId,
          player_id: session.user.id,
        })
      if (error) throw error
      setNotice('You have joined the tournament.')
    } catch (requestError) {
      setError(requestError instanceof Error
        ? requestError.message
        : 'Could not join the tournament.')
    } finally {
      setBusy(false)
    }
  }

  async function sendFriendRequest() {
    if (!supabase) {
      setError('Friend invitations require Supabase authentication.')
      return
    }
    const name = friendName.trim()
    if (!name) {
      setError('Enter a duelist username.')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession()
      if (sessionError) throw sessionError
      const session = sessionData.session
      if (!session) throw new Error('Sign in before inviting a friend.')
      const { data: candidates, error: profileError } = await supabase
        .from('profiles')
        .select('id, username')
        .ilike('username', escapeLikePattern(name))
        .limit(5)
      if (profileError) throw profileError
      const profile = pickProfileByUsername(candidates ?? [], name)
      if (!profile) throw new Error('No duelist has that username.')
      if (profile.id === session.user.id) throw new Error('You cannot add yourself.')
      const { error } = await supabase
        .from('friends')
        .insert({
          requester_id: session.user.id,
          addressee_id: profile.id,
          status: 'pending',
        })
      if (error) throw error
      setFriendName('')
      setNotice('Friend invitation sent.')
    } catch (requestError) {
      setError(requestError instanceof Error
        ? requestError.message
        : 'Could not send the friend invitation.')
    } finally {
      setBusy(false)
    }
  }

  async function syncDecks() {
    setSyncing(true)
    setError('')
    setNotice('')
    try {
      const count = await onSyncDecks()
      setNotice(`${count} deck${count === 1 ? '' : 's'} synchronized with this account.`)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Deck synchronization failed.')
    } finally {
      setSyncing(false)
    }
  }

  async function syncMatches() {
    setSyncingMatches(true)
    setError('')
    setNotice('')
    try {
      const count = await onSyncMatches()
      setNotice(`${count} match result${count === 1 ? '' : 's'} synchronized with this account.`)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Match history synchronization failed.')
    } finally {
      setSyncingMatches(false)
    }
  }

  async function syncReplays() {
    setSyncingReplays(true)
    setError('')
    setNotice('')
    try {
      const count = await onSyncReplays()
      setNotice(`${count} duel replay${count === 1 ? '' : 's'} synchronized with this account.`)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Replay synchronization failed.')
    } finally {
      setSyncingReplays(false)
    }
  }

  const syncBusy = busy || syncing || syncingMatches || syncingReplays

  return (
    <div className="account-page page">
      <section className="account-main panel" aria-labelledby="account-heading">
        <p className="eyebrow">Player profile</p>
        {checking && !account ? (
          <p className="loading-line" role="status"><span className="spinner" aria-hidden="true" /> Checking your account session…</p>
        ) : account ? (
          <div className="account-summary">
            <div className="account-identity">
              <span className="profile-avatar" aria-hidden="true">{account.username.slice(0, 2).toUpperCase()}</span>
              <div>
                <h1 id="account-heading">{account.username}</h1>
                <p className="muted">Member since {new Date(account.createdAt).toLocaleDateString()}</p>
              </div>
            </div>
            <div className="sync-group" role="group" aria-labelledby="sync-heading">
              <h2 id="sync-heading" className="field-label">Sync from this device</h2>
              <p className="account-note">Choose when to upload decks, match history and saved replays to your account.</p>
              <div className="sync-actions">
                <button
                  type="button"
                  className="button button-primary"
                  disabled={syncBusy}
                  onClick={() => void syncDecks()}
                >
                  <ArrowsClockwise aria-hidden="true" size={18} />
                  {syncing ? 'Synchronizing…' : `Sync ${localDeckCount} deck${localDeckCount === 1 ? '' : 's'}`}
                </button>
                <button
                  type="button"
                  className="button button-quiet"
                  disabled={syncBusy}
                  onClick={() => void syncMatches()}
                >
                  {syncingMatches ? 'Synchronizing…' : `Sync ${localMatchCount} match result${localMatchCount === 1 ? '' : 's'}`}
                </button>
                <button
                  type="button"
                  className="button button-quiet"
                  disabled={syncBusy}
                  onClick={() => void syncReplays()}
                >
                  {syncingReplays ? 'Synchronizing…' : `Sync ${localReplayCount} replay${localReplayCount === 1 ? '' : 's'}`}
                </button>
              </div>
            </div>
            {error && <p className="online-error" role="alert"><WarningCircle aria-hidden="true" size={18} weight="fill" /> {error}</p>}
            {notice && <p className="account-notice" role="status"><CheckCircle aria-hidden="true" size={18} weight="fill" /> {notice}</p>}
            <button
              type="button"
              className="button button-danger-quiet sign-out-button"
              disabled={syncBusy}
              onClick={signOut}
            >
              <SignOut aria-hidden="true" size={18} />
              {busy ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        ) : (
          <>
            <h1 id="account-heading">{registering ? 'Create your account' : 'Sign in'}</h1>
            <p className="account-note">
              {registering
                ? 'Pick a unique username and a password of at least 12 characters.'
                : 'Sign in to save decks, match history and replays, and to play ranked.'}
            </p>
            <form className="account-form" onSubmit={(event) => void submit(event)}>
              {supabase && (
                <label className="field" htmlFor="account-email">
                  <span className="field-label">Email</span>
                  <input
                    id="account-email"
                    type="email"
                    autoComplete="email"
                    inputMode="email"
                    maxLength={254}
                    required
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                  />
                </label>
              )}
              {(!supabase || registering) && (
                <label className="field" htmlFor="account-username">
                  <span className="field-label">Username</span>
                  <input
                    id="account-username"
                    autoComplete="username"
                    minLength={3}
                    maxLength={24}
                    pattern="[A-Za-z0-9_]{3,24}"
                    required
                    aria-describedby="account-username-hint"
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                  />
                  <span className="field-hint" id="account-username-hint">3–24 letters, numbers or underscores.</span>
                </label>
              )}
              <label className="field" htmlFor="account-password">
                <span className="field-label">Password</span>
                <input
                  id="account-password"
                  type="password"
                  autoComplete={registering ? 'new-password' : 'current-password'}
                  minLength={registering ? 12 : undefined}
                  maxLength={128}
                  required
                  aria-describedby={registering ? 'account-password-hint' : undefined}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
                {registering && <span className="field-hint" id="account-password-hint">At least 12 characters.</span>}
              </label>
              {error && <p className="online-error" role="alert"><WarningCircle aria-hidden="true" size={18} weight="fill" /> {error}</p>}
              {notice && <p className="account-notice" role="status"><CheckCircle aria-hidden="true" size={18} weight="fill" /> {notice}</p>}
              <button type="submit" className="button button-primary button-lg" disabled={busy}>
                {busy
                  ? <><span className="spinner" aria-hidden="true" /> Please wait…</>
                  : registering ? 'Create account' : 'Sign in'}
              </button>
            </form>
            <div className="account-links">
              <button
                type="button"
                className="text-button account-mode-toggle"
                disabled={busy}
                onClick={() => {
                  setRegistering((current) => !current)
                  setError('')
                  setNotice('')
                }}
              >
                {registering ? 'Already have an account? Sign in' : 'New here? Create an account'}
              </button>
              {supabase && !registering && email.trim() && (
                <button
                  type="button"
                  className="text-button account-mode-toggle"
                  disabled={busy}
                  onClick={() => void resetPassword()}
                >
                  Forgot your password?
                </button>
              )}
            </div>
          </>
        )}
      </section>

      <div className="account-side">
        <section className="leaderboard-section panel" aria-labelledby="leaderboard-heading">
          <div className="panel-heading">
            <h2 id="leaderboard-heading"><Trophy aria-hidden="true" size={20} /> Online standings</h2>
          </div>
          <p className="account-note">Server-recorded online duels only. Ratings change only in ranked games between two accounts.</p>
          {leaderboardLoading ? (
            <p className="loading-line" role="status"><span className="spinner" aria-hidden="true" /> Loading standings…</p>
          ) : leaderboardError ? (
            <p className="online-error" role="alert"><WarningCircle aria-hidden="true" size={18} weight="fill" /> {leaderboardError}</p>
          ) : leaderboard.length === 0 ? (
            <p className="empty-line">No completed online duels have been recorded yet.</p>
          ) : (
            <ol className="leaderboard-list">
              {leaderboard.map((entry) => (
                <li
                  key={entry.username}
                  className={[
                    entry.rank <= 3 ? `top-rank rank-${entry.rank}` : '',
                    account?.username === entry.username ? 'is-you' : '',
                  ].filter(Boolean).join(' ') || undefined}
                  aria-current={account?.username === entry.username ? 'true' : undefined}
                >
                  <span className="leaderboard-rank">{entry.rank}</span>
                  <strong>
                    {entry.username}
                    {account?.username === entry.username && <span className="badge badge-primary you-badge">You</span>}
                  </strong>
                  <span className="leaderboard-record">
                    {entry.wins}<small>W</small> {entry.losses}<small>L</small> {entry.draws}<small>D</small>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className="leaderboard-section panel" aria-labelledby="tournaments-heading">
          <div className="panel-heading">
            <h2 id="tournaments-heading"><Trophy aria-hidden="true" size={20} weight="fill" /> Tournaments</h2>
          </div>
          {tournamentLoading ? (
            <p className="loading-line" role="status"><span className="spinner" aria-hidden="true" /> Loading tournaments…</p>
          ) : tournamentError ? (
            <p className="online-error" role="alert"><WarningCircle aria-hidden="true" size={18} weight="fill" /> {tournamentError}</p>
          ) : !supabase ? (
            <p className="empty-line">Tournament registration becomes available with Supabase configured.</p>
          ) : tournaments.length === 0 ? (
            <p className="empty-line">No open tournaments are scheduled.</p>
          ) : (
            <ol className="leaderboard-list">
              {tournaments.map((tournament) => (
                <li key={tournament.id}>
                  <span className={`leaderboard-rank status-tag ${tournament.status === 'active' ? 'is-live' : ''}`}>
                    {tournament.status === 'active' ? 'Live' : 'Open'}
                  </span>
                  <strong>{tournament.name}</strong>
                  <button
                    type="button"
                    className="button button-quiet button-sm"
                    disabled={busy || !account}
                    title={account ? undefined : 'Sign in to join'}
                    onClick={() => void joinTournament(tournament.id)}
                  >
                    Join
                  </button>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className="leaderboard-section panel" aria-labelledby="friends-heading">
          <div className="panel-heading">
            <h2 id="friends-heading"><Users aria-hidden="true" size={20} /> Friends</h2>
          </div>
          {friendLoading ? (
            <p className="loading-line" role="status"><span className="spinner" aria-hidden="true" /> Loading friends…</p>
          ) : friendError ? (
            <p className="online-error" role="alert"><WarningCircle aria-hidden="true" size={18} weight="fill" /> {friendError}</p>
          ) : !supabase ? (
            <p className="empty-line">Friend invitations require Supabase authentication.</p>
          ) : (
            <>
              {account && (
                <form
                  className="code-form"
                  onSubmit={(event) => {
                    event.preventDefault()
                    if (!busy && friendName.trim()) void sendFriendRequest()
                  }}
                >
                  <label className="field" htmlFor="friend-username">
                    <span className="field-label">Invite by username</span>
                    <input
                      id="friend-username"
                      maxLength={24}
                      autoComplete="off"
                      value={friendName}
                      onChange={(event) => setFriendName(event.target.value)}
                      placeholder="Duelist username"
                    />
                  </label>
                  <button type="submit" className="button button-quiet" disabled={busy || !friendName.trim()}>
                    <UserPlus aria-hidden="true" size={18} /> Invite
                  </button>
                </form>
              )}
              {friends.length === 0 ? (
                <p className="empty-line">No friend invitations or connections yet.</p>
              ) : (
                <ol className="leaderboard-list">
                  {friends.map((friend) => (
                    <li key={`${friend.requesterId}:${friend.addresseeId}`}>
                      <span className="leaderboard-rank status-tag">{friend.status}</span>
                      <strong>{friend.requesterId === account?.id ? friend.addresseeId : friend.requesterId}</strong>
                      <span />
                    </li>
                  ))}
                </ol>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  )
}
