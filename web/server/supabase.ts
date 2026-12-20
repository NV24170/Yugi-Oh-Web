import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { MatchRecord } from '../src/domain/matches.ts'

export interface SupabaseIdentity {
  id: string
  username: string
  rating: number
}

export interface OnlineStanding {
  rank: number
  username: string
  matches: number
  wins: number
  losses: number
  draws: number
  rating: number
}

export interface RecordMatchOptions {
  /** The opponent's account, passed only for rated games; null records history only. */
  opponentId?: string | null
  /** Delays between attempts; the number of attempts is this length plus one. */
  retryDelaysMs?: readonly number[]
  /** Time limit for each attempt. */
  attemptTimeoutMs?: number
}

/** The Supabase service could not be reached or failed; distinct from an invalid token. */
export class SupabaseUnavailableError extends Error {
  readonly cause: unknown

  constructor(message: string, cause: unknown) {
    super(message)
    this.name = 'SupabaseUnavailableError'
    this.cause = cause
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DEFAULT_RETRY_DELAYS_MS = [500, 2_000, 5_000] as const
const DEFAULT_ATTEMPT_TIMEOUT_MS = 5_000
const STANDINGS_LIMIT = 50

function sleep(milliseconds: number): Promise<void> {
  return milliseconds > 0
    ? new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds))
    : Promise.resolve()
}

function isTransientAuthError(error: { status?: unknown; name?: unknown }): boolean {
  const status = typeof error.status === 'number' ? error.status : 0
  return error.name === 'AuthRetryableFetchError' || status === 0 || status >= 500
}

/** Network failures, timeouts, rate limits and server errors may succeed on a retry. */
function isTransientStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status >= 500
}

function toCount(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

/**
 * Server-side Supabase access with the secret (service-role) key. The key is read from
 * SUPABASE_SECRET_KEY on the server only and is never sent to browsers.
 */
export class SupabaseIntegration {
  private readonly client: SupabaseClient | null

  constructor(
    options: { url?: string; secretKey?: string; client?: SupabaseClient | null } = {},
  ) {
    if (options.client !== undefined) {
      this.client = options.client
      return
    }
    const url = options.url ?? process.env.SUPABASE_URL
    const secretKey = options.secretKey ?? process.env.SUPABASE_SECRET_KEY
    this.client = url && secretKey
      ? createClient(url, secretKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        })
      : null
  }

  get configured(): boolean {
    return this.client !== null
  }

  /**
   * Resolves a browser access token to an identity. Returns null for a missing, expired or
   * invalid token; throws SupabaseUnavailableError when Supabase cannot answer, so callers
   * do not silently treat a signed-in player as a guest.
   */
  async verifyAccessToken(accessToken: string | null): Promise<SupabaseIdentity | null> {
    if (!this.client || !accessToken) return null
    const { data, error } = await this.client.auth.getUser(accessToken)
    if (error) {
      if (isTransientAuthError(error)) {
        throw new SupabaseUnavailableError('Supabase Auth is unavailable.', error)
      }
      return null
    }
    if (!data.user) return null
    const user = data.user
    // The display name comes from the profiles table only: user_metadata is player-editable.
    const { data: profile, error: profileError } = await this.client
      .from('profiles')
      .select('username')
      .eq('id', user.id)
      .maybeSingle()
    if (profileError) throw new SupabaseUnavailableError('Could not load the player profile.', profileError)
    const { data: ranking, error: rankingError } = await this.client
      .from('rankings')
      .select('rating')
      .eq('player_id', user.id)
      .maybeSingle()
    if (rankingError) throw new SupabaseUnavailableError('Could not load the player rating.', rankingError)
    const username = typeof profile?.username === 'string' ? profile.username : ''
    return {
      id: user.id,
      username: username || `Duelist_${user.id.replaceAll('-', '').slice(0, 8)}`,
      rating: typeof ranking?.rating === 'number' ? ranking.rating : 1000,
    }
  }

  async listStandings(): Promise<OnlineStanding[]> {
    if (!this.client) return []
    const { data, error } = await this.client
      .from('online_standings')
      .select('username, matches, wins, losses, draws, rating')
      .order('rating', { ascending: false })
      .order('wins', { ascending: false })
      .order('username', { ascending: true })
      .limit(STANDINGS_LIMIT)
    if (error) throw new SupabaseUnavailableError('Could not load online standings.', error)
    return (data ?? [])
      .filter((row) => typeof row.username === 'string')
      .map((row, index) => ({
        rank: index + 1,
        username: row.username as string,
        matches: toCount(row.matches),
        wins: toCount(row.wins),
        losses: toCount(row.losses),
        draws: toCount(row.draws),
        rating: typeof row.rating === 'number' ? row.rating : 1000,
      }))
  }

  /**
   * Records a server-verified online result. The database function is idempotent, so
   * retrying after a timeout cannot double-count a result.
   */
  async recordVerifiedMatch(
    playerId: string,
    match: MatchRecord,
    options: RecordMatchOptions = {},
  ): Promise<void> {
    if (!this.client) return
    const retryDelays = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS
    const attemptTimeoutMs = options.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS
    const opponentId = options.opponentId && UUID_PATTERN.test(options.opponentId)
      ? options.opponentId
      : null
    const parameters = {
      p_match_id: match.id,
      p_player_id: playerId,
      p_opponent_id: opponentId,
      p_opponent_name: match.opponent,
      p_outcome: match.outcome,
      p_turns: match.turns,
      p_completed_at: new Date(match.completedAt).toISOString(),
    }
    let lastError: unknown
    for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
      if (attempt > 0) await sleep(retryDelays[attempt - 1])
      try {
        const { error, status } = await this.client
          .rpc('submit_verified_online_match', parameters)
          .abortSignal(AbortSignal.timeout(attemptTimeoutMs))
        if (!error) return
        lastError = error
        // A rejected result (invalid outcome, missing account, permission) never succeeds.
        if (!isTransientStatus(status)) break
      } catch (error) {
        lastError = error
      }
    }
    throw new SupabaseUnavailableError(
      `Could not record verified match ${match.id}.`,
      lastError,
    )
  }
}
