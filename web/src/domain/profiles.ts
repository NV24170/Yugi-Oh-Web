/** Account-profile helpers shared by the account screen and its tests. */

export interface LeaderboardEntry {
  rank: number
  username: string
  matches: number
  wins: number
  losses: number
  draws: number
  rating?: number
}

const USERNAME_PATTERN = /^[A-Za-z0-9_]{3,24}$/

/** The username rule enforced by the database: 3–24 letters, numbers or underscores. */
export function isValidUsername(value: string): boolean {
  return USERNAME_PATTERN.test(value)
}

/**
 * Escapes `%`, `_` and `\` so a value is matched literally by a SQL LIKE/ILIKE filter.
 * Usernames may contain `_`, which ILIKE would otherwise treat as "any character".
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`)
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function isLeaderboardEntry(value: unknown): value is LeaderboardEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Record<string, unknown>
  return typeof entry.rank === 'number' &&
    Number.isSafeInteger(entry.rank) &&
    entry.rank > 0 &&
    typeof entry.username === 'string' &&
    ['matches', 'wins', 'losses', 'draws'].every((key) => isCount(entry[key])) &&
    (entry.rating === undefined || (typeof entry.rating === 'number' && Number.isFinite(entry.rating)))
}

/**
 * Converts rows from the `online_standings` view (already ordered) into ranked entries,
 * skipping malformed rows instead of failing the whole list.
 */
export function toLeaderboardEntries(rows: readonly unknown[]): LeaderboardEntry[] {
  const entries: LeaderboardEntry[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const value = row as Record<string, unknown>
    if (typeof value.username !== 'string' || !isCount(value.matches) ||
      !isCount(value.wins) || !isCount(value.losses) || !isCount(value.draws)) continue
    entries.push({
      rank: entries.length + 1,
      username: value.username,
      matches: value.matches,
      wins: value.wins,
      losses: value.losses,
      draws: value.draws,
      ...(typeof value.rating === 'number' && Number.isFinite(value.rating) ? { rating: value.rating } : {}),
    })
  }
  return entries
}

/** Picks the profile whose username equals `name` ignoring case, from ILIKE matches. */
export function pickProfileByUsername<T extends { username: string }>(
  candidates: readonly T[],
  name: string,
): T | null {
  const wanted = name.toLowerCase()
  const matches = candidates.filter((candidate) => candidate.username.toLowerCase() === wanted)
  if (matches.length === 0) return null
  return matches.find((candidate) => candidate.username === name) ?? matches[0]
}
