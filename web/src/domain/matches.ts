export type MatchMode = 'solo' | 'online'
export type MatchOutcome = 'win' | 'loss' | 'draw'

export interface MatchRecord {
  id: string
  mode: MatchMode
  opponent: string
  outcome: MatchOutcome
  turns: number
  completedAt: number
}

const STORAGE_KEY = 'aegis.match-history.v1'
const MAX_MATCH_RECORDS = 50

export function isMatchRecord(value: unknown): value is MatchRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.id === 'string' &&
    record.id.length > 0 &&
    (record.mode === 'solo' || record.mode === 'online') &&
    typeof record.opponent === 'string' &&
    (record.outcome === 'win' || record.outcome === 'loss' || record.outcome === 'draw') &&
    Number.isSafeInteger(record.turns) &&
    typeof record.turns === 'number' &&
    record.turns >= 1 &&
    Number.isSafeInteger(record.completedAt) &&
    typeof record.completedAt === 'number' &&
    record.completedAt >= 0
}

export function loadMatchHistory(): MatchRecord[] {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    if (stored === null) return []
    const parsed: unknown = JSON.parse(stored)
    if (!Array.isArray(parsed) || !parsed.every(isMatchRecord)) {
      throw new Error('Saved match history has an invalid format.')
    }
    return parsed
  } catch (error) {
    throw new Error('Could not load match history from this browser.', { cause: error })
  }
}

export function addMatchRecord(
  records: MatchRecord[],
  record: MatchRecord,
): MatchRecord[] {
  if (!isMatchRecord(record)) throw new Error('Cannot save an invalid match result.')
  return [
    record,
    ...records.filter((existing) => existing.id !== record.id),
  ]
    .sort((a, b) => b.completedAt - a.completedAt)
    .slice(0, MAX_MATCH_RECORDS)
}

export function storeMatchHistory(records: MatchRecord[]): MatchRecord[] {
  if (!Array.isArray(records) || !records.every(isMatchRecord)) {
    throw new Error('Cannot save invalid match history.')
  }
  const sorted = [...records]
    .sort((a, b) => b.completedAt - a.completedAt)
    .slice(0, MAX_MATCH_RECORDS)
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sorted))
  return sorted
}

export function saveMatchRecord(record: MatchRecord): MatchRecord[] {
  try {
    const records = addMatchRecord(loadMatchHistory(), record)
    return storeMatchHistory(records)
  } catch (error) {
    throw new Error('Could not save match history in this browser.', { cause: error })
  }
}
