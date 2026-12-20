import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { chmodSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeck, type Deck } from '../src/domain/decks.ts'
import { isMatchRecord, type MatchRecord } from '../src/domain/matches.ts'
import {
  compactDuelReplay,
  expandDuelReplay,
  type DuelReplay,
} from '../src/domain/replays.ts'

const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000
const PASSWORD_HASH_BYTES = 64

export class AccountError extends Error {
  readonly statusCode: 400 | 401 | 409

  constructor(
    message: string,
    statusCode: 400 | 401 | 409,
  ) {
    super(message)
    this.statusCode = statusCode
  }
}

export interface Account {
  id: string
  username: string
  createdAt: number
}

export interface LeaderboardEntry {
  rank: number
  username: string
  matches: number
  wins: number
  losses: number
  draws: number
}

interface StoredAccount extends Account {
  passwordSalt: string
  passwordHash: string
}

function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

async function hashPassword(password: string, salt: string): Promise<string> {
  const hash = await new Promise<Buffer>((resolveHash, rejectHash) => {
    scryptCallback(password, salt, PASSWORD_HASH_BYTES, (error, derivedKey) => {
      if (error) rejectHash(error)
      else resolveHash(derivedKey)
    })
  })
  return hash.toString('hex')
}

function accountFromRow(row: Pick<Account, 'id' | 'username' | 'createdAt'> | undefined): Account | null {
  if (!row) return null
  return { id: row.id, username: row.username, createdAt: row.createdAt }
}

export class AccountStore {
  private readonly database: DatabaseSync

  constructor(databasePath: string) {
    if (databasePath !== ':memory:') {
      mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 })
    }
    this.database = new DatabaseSync(databasePath)
    if (databasePath !== ':memory:') chmodSync(databasePath, 0o600)
    this.database.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        normalized_username TEXT NOT NULL UNIQUE,
        password_salt TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS account_sessions (
        token_hash TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS account_sessions_expiry
        ON account_sessions(expires_at);
      CREATE TABLE IF NOT EXISTS account_decks (
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        deck_id TEXT NOT NULL,
        deck_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, deck_id)
      );
      CREATE TABLE IF NOT EXISTS account_matches (
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        match_id TEXT NOT NULL,
        match_json TEXT NOT NULL,
        completed_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, match_id)
      );
      CREATE TABLE IF NOT EXISTS verified_online_matches (
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        match_id TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('win', 'loss', 'draw')),
        completed_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, match_id)
      );
      CREATE TABLE IF NOT EXISTS account_replays (
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        replay_id TEXT NOT NULL,
        replay_json TEXT NOT NULL,
        completed_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, replay_id)
      );
    `)
  }

  async register(usernameValue: unknown, passwordValue: unknown): Promise<{ account: Account; token: string }> {
    const username = typeof usernameValue === 'string' ? usernameValue.trim() : ''
    const password = typeof passwordValue === 'string' ? passwordValue : ''
    if (!/^[A-Za-z0-9_]{3,24}$/.test(username)) {
      throw new AccountError('Username must be 3–24 letters, numbers, or underscores.', 400)
    }
    if (password.length < 12 || password.length > 128) {
      throw new AccountError('Password must be 12–128 characters long.', 400)
    }

    const normalizedUsername = username.toLowerCase()
    const passwordSalt = randomBytes(16).toString('hex')
    const passwordHash = await hashPassword(password, passwordSalt)
    const account: Account = {
      id: randomBytes(16).toString('hex'),
      username,
      createdAt: Date.now(),
    }
    try {
      this.database.prepare(`
        INSERT INTO accounts (id, username, normalized_username, password_salt, password_hash, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(account.id, account.username, normalizedUsername, passwordSalt, passwordHash, account.createdAt)
    } catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE constraint failed')) {
        throw new AccountError('That username is already registered.', 409)
      }
      throw error
    }
    return { account, token: this.createSession(account.id) }
  }

  async login(usernameValue: unknown, passwordValue: unknown): Promise<{ account: Account; token: string }> {
    const username = typeof usernameValue === 'string' ? usernameValue.trim() : ''
    const password = typeof passwordValue === 'string' ? passwordValue : ''
    const row = this.database.prepare(`
      SELECT id, username, created_at AS createdAt,
        password_salt AS passwordSalt, password_hash AS passwordHash
      FROM accounts WHERE normalized_username = ?
    `).get(username.toLowerCase()) as StoredAccount | undefined
    const salt = row?.passwordSalt ?? randomBytes(16).toString('hex')
    if (password.length > 128) {
      throw new AccountError('Username or password is incorrect.', 401)
    }
    const candidateHash = Buffer.from(await hashPassword(password, salt), 'hex')
    const storedHash = row ? Buffer.from(row.passwordHash, 'hex') : Buffer.alloc(PASSWORD_HASH_BYTES)
    if (!row || candidateHash.length !== storedHash.length || !timingSafeEqual(candidateHash, storedHash)) {
      throw new AccountError('Username or password is incorrect.', 401)
    }

    const account = accountFromRow(row)
    if (!account) throw new Error('The account could not be loaded.')
    return { account, token: this.createSession(account.id) }
  }

  getAccount(tokenValue: string | null): Account | null {
    if (!tokenValue || !/^[A-Za-z0-9_-]{43}$/.test(tokenValue)) return null
    const tokenHash = hashSessionToken(tokenValue)
    const row = this.database.prepare(`
      SELECT accounts.id, accounts.username, accounts.created_at AS createdAt
      FROM account_sessions
      JOIN accounts ON accounts.id = account_sessions.account_id
      WHERE account_sessions.token_hash = ? AND account_sessions.expires_at > ?
    `).get(tokenHash, Date.now()) as Account | undefined
    this.database.prepare('DELETE FROM account_sessions WHERE expires_at <= ?').run(Date.now())
    return accountFromRow(row)
  }

  logout(tokenValue: string | null): void {
    if (!tokenValue || !/^[A-Za-z0-9_-]{43}$/.test(tokenValue)) return
    this.database.prepare('DELETE FROM account_sessions WHERE token_hash = ?')
      .run(hashSessionToken(tokenValue))
  }

  listDecks(accountId: string): Deck[] {
    const rows = this.database.prepare(`
      SELECT deck_json AS deckJson FROM account_decks
      WHERE account_id = ? ORDER BY updated_at DESC
    `).all(accountId) as { deckJson: string }[]
    return rows.map(({ deckJson }) => {
      const value: unknown = JSON.parse(deckJson)
      if (!isDeck(value)) throw new Error('A saved account deck contains invalid data.')
      return value
    })
  }

  saveDecks(accountId: string, value: unknown): Deck[] {
    if (!Array.isArray(value) || value.length > 50 || !value.every(isDeck)) {
      throw new AccountError('Provide at most 50 valid decks to synchronize.', 400)
    }
    const decks = value as Deck[]
    for (const deck of decks) {
      if (
        deck.name.trim().length === 0 ||
        deck.name.length > 80 ||
        deck.main.length > 60 ||
        deck.extra.length > 15 ||
        deck.side.length > 15 ||
        !Number.isFinite(deck.updatedAt)
      ) {
        throw new AccountError('A deck has an invalid name, size, or timestamp.', 400)
      }
    }
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const save = this.database.prepare(`
        INSERT INTO account_decks (account_id, deck_id, deck_json, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(account_id, deck_id) DO UPDATE SET
          deck_json = excluded.deck_json,
          updated_at = excluded.updated_at
      `)
      for (const deck of decks) {
        save.run(accountId, deck.id, JSON.stringify(deck), deck.updatedAt)
      }
      this.database.exec('COMMIT')
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
    return this.listDecks(accountId)
  }

  listMatches(accountId: string): MatchRecord[] {
    const rows = this.database.prepare(`
      SELECT match_json AS matchJson FROM account_matches
      WHERE account_id = ? ORDER BY completed_at DESC LIMIT 50
    `).all(accountId) as { matchJson: string }[]
    return rows.map(({ matchJson }) => {
      const value: unknown = JSON.parse(matchJson)
      if (!isMatchRecord(value)) throw new Error('Saved account match history contains invalid data.')
      return value
    })
  }

  saveMatches(accountId: string, value: unknown): MatchRecord[] {
    if (!Array.isArray(value) || value.length > 50 || !value.every(isMatchRecord)) {
      throw new AccountError('Provide at most 50 valid match records to synchronize.', 400)
    }
    this.database.exec('BEGIN IMMEDIATE')
    try {
      const save = this.database.prepare(`
        INSERT INTO account_matches (account_id, match_id, match_json, completed_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(account_id, match_id) DO UPDATE SET
          match_json = excluded.match_json,
          completed_at = excluded.completed_at
      `)
      for (const match of value) {
        save.run(accountId, match.id, JSON.stringify(match), match.completedAt)
      }
      this.database.exec('COMMIT')
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
    return this.listMatches(accountId)
  }

  /** Saves a verified online result; only rated results count toward the leaderboard. */
  recordOnlineMatch(accountId: string, match: MatchRecord, rated = true): void {
    if (!isMatchRecord(match) || match.mode !== 'online') {
      throw new Error('Only valid online matches can be recorded as verified results.')
    }
    this.database.exec('BEGIN IMMEDIATE')
    try {
      this.database.prepare(`
        INSERT INTO account_matches (account_id, match_id, match_json, completed_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(account_id, match_id) DO UPDATE SET
          match_json = excluded.match_json,
          completed_at = excluded.completed_at
      `).run(accountId, match.id, JSON.stringify(match), match.completedAt)
      if (rated) this.database.prepare(`
        INSERT INTO verified_online_matches (account_id, match_id, outcome, completed_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(account_id, match_id) DO UPDATE SET
          outcome = excluded.outcome,
          completed_at = excluded.completed_at
      `).run(accountId, match.id, match.outcome, match.completedAt)
      this.database.exec('COMMIT')
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
  }

  listLeaderboard(): LeaderboardEntry[] {
    const rows = this.database.prepare(`
      SELECT accounts.username,
        COUNT(*) AS matches,
        SUM(CASE WHEN verified_online_matches.outcome = 'win' THEN 1 ELSE 0 END) AS wins,
        SUM(CASE WHEN verified_online_matches.outcome = 'loss' THEN 1 ELSE 0 END) AS losses,
        SUM(CASE WHEN verified_online_matches.outcome = 'draw' THEN 1 ELSE 0 END) AS draws
      FROM verified_online_matches
      JOIN accounts ON accounts.id = verified_online_matches.account_id
      GROUP BY verified_online_matches.account_id
      ORDER BY wins DESC, losses ASC, lower(accounts.username) ASC
      LIMIT 50
    `).all() as Omit<LeaderboardEntry, 'rank'>[]
    return rows.map((row, index) => ({ ...row, rank: index + 1 }))
  }

  listReplays(accountId: string): DuelReplay[] {
    const rows = this.database.prepare(`
      SELECT replay_json AS replayJson FROM account_replays
      WHERE account_id = ? ORDER BY completed_at DESC LIMIT 5
    `).all(accountId) as { replayJson: string }[]
    return rows.map(({ replayJson }) => expandDuelReplay(JSON.parse(replayJson)))
  }

  saveReplays(accountId: string, value: unknown): DuelReplay[] {
    if (!Array.isArray(value) || value.length > 5) {
      throw new AccountError('Provide at most five valid duel replays.', 400)
    }

    let replays: DuelReplay[]
    try {
      replays = value.map(expandDuelReplay)
    } catch (error) {
      throw new AccountError(
        error instanceof Error ? error.message : 'A replay has an invalid format.',
        400,
      )
    }
    if (replays.some((replay) =>
      replay.id.length === 0 ||
      replay.deckName.length > 80 ||
      replay.opponent.length > 80 ||
      replay.states.length > 100,
    )) {
      throw new AccountError('A replay has an invalid ID, label, or state count.', 400)
    }

    this.database.exec('BEGIN IMMEDIATE')
    try {
      const save = this.database.prepare(`
        INSERT INTO account_replays (account_id, replay_id, replay_json, completed_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(account_id, replay_id) DO UPDATE SET
          replay_json = excluded.replay_json,
          completed_at = excluded.completed_at
      `)
      for (const replay of replays) {
        save.run(
          accountId,
          replay.id,
          JSON.stringify(compactDuelReplay(replay)),
          replay.completedAt,
        )
      }
      this.database.prepare(`
        DELETE FROM account_replays
        WHERE account_id = ? AND replay_id NOT IN (
          SELECT replay_id FROM account_replays
          WHERE account_id = ?
          ORDER BY completed_at DESC LIMIT 5
        )
      `).run(accountId, accountId)
      this.database.exec('COMMIT')
    } catch (error) {
      this.database.exec('ROLLBACK')
      throw error
    }
    return this.listReplays(accountId)
  }

  close(): void {
    this.database.close()
  }

  private createSession(accountId: string): string {
    const token = randomBytes(32).toString('base64url')
    this.database.prepare(`
      INSERT INTO account_sessions (token_hash, account_id, expires_at)
      VALUES (?, ?, ?)
    `).run(hashSessionToken(token), accountId, Date.now() + SESSION_LIFETIME_MS)
    return token
  }
}
