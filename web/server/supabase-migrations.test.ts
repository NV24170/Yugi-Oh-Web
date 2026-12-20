import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import { isMatchRecord } from '../src/domain/matches.ts'

// These tests run the real Supabase migrations in an in-process Postgres (PGlite) with a
// minimal stand-in for Supabase's `auth` schema and API roles. They verify row-level
// security, grants, triggers and RPCs as Postgres enforces them. They do not exercise
// Supabase Auth, PostgREST or the hosted platform itself.

const MIGRATIONS_DIRECTORY = fileURLToPath(new URL('../../supabase/migrations/', import.meta.url))
const MIGRATION_FILES = readdirSync(MIGRATIONS_DIRECTORY)
  .filter((file) => file.endsWith('.sql'))
  .sort()

const SUPABASE_STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text,
    raw_user_meta_data jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
  );
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  create function auth.role() returns text language sql stable as $$
    select nullif(current_setting('request.jwt.claim.role', true), '')
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on all functions in schema auth to anon, authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`

type Database = PGlite

async function createDatabase(options: { through?: string } = {}): Promise<Database> {
  const database = new PGlite({ extensions: { pgcrypto } })
  await database.exec(SUPABASE_STUB)
  for (const file of MIGRATION_FILES) {
    await database.exec(readFileSync(`${MIGRATIONS_DIRECTORY}${file}`, 'utf8'))
    if (options.through && file.startsWith(options.through)) break
  }
  return database
}

async function applyMigrationsAfter(database: Database, prefix: string): Promise<void> {
  for (const file of MIGRATION_FILES.filter((name) => name > prefix && !name.startsWith(prefix))) {
    await database.exec(readFileSync(`${MIGRATIONS_DIRECTORY}${file}`, 'utf8'))
  }
}

async function signUp(database: Database, username?: string): Promise<string> {
  const metadata = username === undefined ? {} : { username }
  const result = await database.query<{ id: string }>(
    'insert into auth.users (raw_user_meta_data) values ($1) returning id',
    [JSON.stringify(metadata)],
  )
  return result.rows[0].id
}

async function as<T>(
  database: Database,
  role: 'anon' | 'authenticated' | 'service_role',
  userId: string | null,
  action: () => Promise<T>,
): Promise<T> {
  await database.exec(`set role ${role}`)
  await database.query("select set_config('request.jwt.claim.role', $1, false)", [role])
  await database.query("select set_config('request.jwt.claim.sub', $1, false)", [userId ?? ''])
  try {
    return await action()
  } finally {
    await database.exec('reset role')
    await database.query("select set_config('request.jwt.claim.role', '', false)")
    await database.query("select set_config('request.jwt.claim.sub', '', false)")
  }
}

async function usernameOf(database: Database, userId: string): Promise<string> {
  const result = await database.query<{ username: string }>(
    'select username from public.profiles where id = $1',
    [userId],
  )
  return result.rows[0].username
}

async function submitVerifiedMatch(
  database: Database,
  playerId: string,
  matchId: string,
  outcome: 'win' | 'loss' | 'draw',
  opponentId: string | null,
  turns = 7,
): Promise<void> {
  await database.query(
    `select public.submit_verified_online_match($1, $2, $3, 'Rival', $4, $5, $6)`,
    [matchId, playerId, opponentId, outcome, turns, '2026-12-19T10:00:00.000Z'],
  )
}

async function ratingOf(database: Database, playerId: string): Promise<{ online_matches: number; rating: number }> {
  const result = await database.query<{ online_matches: number; rating: number }>(
    'select online_matches, rating from public.player_statistics where player_id = $1',
    [playerId],
  )
  return result.rows[0]
}

test('signup creates a profile, statistics and ranking row for a valid username', async () => {
  const database = await createDatabase()
  try {
    const userId = await signUp(database, 'Kaiba_Fan')
    assert.equal(await usernameOf(database, userId), 'Kaiba_Fan')
    const stats = await database.query('select * from public.player_statistics where player_id = $1', [userId])
    const ranking = await database.query('select * from public.rankings where player_id = $1', [userId])
    assert.equal(stats.rows.length, 1)
    assert.equal(ranking.rows.length, 1)
  } finally {
    await database.close()
  }
})

test('signup never fails on a taken, case-variant or invalid username and falls back to a generated name', async () => {
  const database = await createDatabase()
  try {
    await signUp(database, 'Duelist')
    const caseVariant = await signUp(database, 'duelist')
    const tooShort = await signUp(database, 'ab')
    const badCharacters = await signUp(database, 'has spaces!')
    const missing = await signUp(database)
    for (const userId of [caseVariant, tooShort, badCharacters, missing]) {
      assert.match(await usernameOf(database, userId), /^Duelist_[0-9a-f]{8,16}$/)
    }
  } finally {
    await database.close()
  }
})

test('usernames are unique regardless of letter case', async () => {
  const database = await createDatabase()
  try {
    const first = await signUp(database, 'Yugi_Muto')
    const second = await signUp(database, 'Joey_W')
    assert.equal(await usernameOf(database, first), 'Yugi_Muto')
    await assert.rejects(
      as(database, 'authenticated', second, () =>
        database.query("update public.profiles set username = 'yugi_muto' where id = $1", [second])),
    )
  } finally {
    await database.close()
  }
})

test('profiles can only be renamed by their owner to a valid username', async () => {
  const database = await createDatabase()
  try {
    const owner = await signUp(database, 'OwnerName')
    const other = await signUp(database, 'OtherName')
    await as(database, 'authenticated', other, () =>
      database.query("update public.profiles set username = 'Hijacked' where id = $1", [owner]))
    assert.equal(await usernameOf(database, owner), 'OwnerName')
    await assert.rejects(
      as(database, 'authenticated', owner, () =>
        database.query("update public.profiles set username = 'bad name!' where id = $1", [owner])),
    )
    await as(database, 'authenticated', owner, () =>
      database.query("update public.profiles set username = 'Renamed_1' where id = $1", [owner]))
    assert.equal(await usernameOf(database, owner), 'Renamed_1')
  } finally {
    await database.close()
  }
})

test('friend requests start pending and only the addressee can accept them', async () => {
  const database = await createDatabase()
  try {
    const requester = await signUp(database, 'Requester')
    const addressee = await signUp(database, 'Addressee')
    const outsider = await signUp(database, 'Outsider')

    await assert.rejects(
      as(database, 'authenticated', requester, () =>
        database.query(
          "insert into public.friends (requester_id, addressee_id, status) values ($1, $2, 'accepted')",
          [requester, addressee],
        )),
      /row-level security/,
    )
    await as(database, 'authenticated', requester, () =>
      database.query(
        "insert into public.friends (requester_id, addressee_id, status) values ($1, $2, 'pending')",
        [requester, addressee],
      ))

    const selfAccept = await as(database, 'authenticated', requester, () =>
      database.query(
        "update public.friends set status = 'accepted' where requester_id = $1 and addressee_id = $2",
        [requester, addressee],
      ))
    assert.equal(selfAccept.affectedRows, 0)

    const outsiderView = await as(database, 'authenticated', outsider, () =>
      database.query('select * from public.friends'))
    assert.equal(outsiderView.rows.length, 0)

    await assert.rejects(
      as(database, 'authenticated', addressee, () =>
        database.query(
          'update public.friends set requester_id = $1 where requester_id = $2 and addressee_id = $3',
          [outsider, requester, addressee],
        )),
      /permission denied/,
    )

    const accepted = await as(database, 'authenticated', addressee, () =>
      database.query(
        "update public.friends set status = 'accepted' where requester_id = $1 and addressee_id = $2",
        [requester, addressee],
      ))
    assert.equal(accepted.affectedRows, 1)

    const removed = await as(database, 'authenticated', requester, () =>
      database.query(
        'delete from public.friends where requester_id = $1 and addressee_id = $2',
        [requester, addressee],
      ))
    assert.equal(removed.affectedRows, 1)

    // A block set by the addressee cannot be removed by the requester to send a new request.
    await as(database, 'authenticated', requester, () =>
      database.query(
        "insert into public.friends (requester_id, addressee_id, status) values ($1, $2, 'pending')",
        [requester, addressee],
      ))
    await as(database, 'authenticated', addressee, () =>
      database.query(
        "update public.friends set status = 'blocked' where requester_id = $1 and addressee_id = $2",
        [requester, addressee],
      ))
    const unblock = await as(database, 'authenticated', requester, () =>
      database.query(
        'DELETE FROM public.friends WHERE requester_id = $1 AND addressee_id = $2',
        [requester, addressee],
      ))
    assert.equal(unblock.affectedRows, 0)
  } finally {
    await database.close()
  }
})

test('saved decks and replays are isolated per owner and reject oversized payloads', async () => {
  const database = await createDatabase()
  try {
    const owner = await signUp(database, 'DeckOwner')
    const intruder = await signUp(database, 'Intruder')
    await as(database, 'authenticated', owner, () =>
      database.query(
        `insert into public.saved_decks (owner_id, deck_key, name, deck_json)
         values ($1, 'deck-1', 'Owner deck', '{"id":"deck-1"}')`,
        [owner],
      ))

    const intruderRead = await as(database, 'authenticated', intruder, () =>
      database.query('select * from public.saved_decks'))
    assert.equal(intruderRead.rows.length, 0)
    const intruderUpdate = await as(database, 'authenticated', intruder, () =>
      database.query("update public.saved_decks set name = 'stolen'"))
    assert.equal(intruderUpdate.affectedRows, 0)
    await assert.rejects(
      as(database, 'authenticated', intruder, () =>
        database.query(
          `insert into public.saved_decks (owner_id, deck_key, name, deck_json)
           values ($1, 'deck-2', 'Planted deck', '{}')`,
          [owner],
        )),
      /row-level security/,
    )
    const anonymousRead = await as(database, 'anon', null, () =>
      database.query('select * from public.saved_decks'))
    assert.equal(anonymousRead.rows.length, 0)

    const oversizedDeck = JSON.stringify({ padding: 'x'.repeat(300_000) })
    await assert.rejects(
      as(database, 'authenticated', owner, () =>
        database.query(
          `insert into public.saved_decks (owner_id, deck_key, name, deck_json)
           values ($1, 'deck-big', 'Big deck', $2)`,
          [owner, oversizedDeck],
        )),
      /saved_decks_size_check/,
    )
    const oversizedReplay = JSON.stringify({ padding: 'x'.repeat(1_100_000) })
    await assert.rejects(
      as(database, 'authenticated', owner, () =>
        database.query(
          `insert into public.saved_replays (owner_id, replay_id, replay_json, completed_at)
           values ($1, 'replay-big', $2, now())`,
          [owner, oversizedReplay],
        )),
      /saved_replays_size_check/,
    )
  } finally {
    await database.close()
  }
})

test('players can save solo history but cannot write online or verified results', async () => {
  const database = await createDatabase()
  try {
    const player = await signUp(database, 'SoloPlayer')
    await as(database, 'authenticated', player, () =>
      database.query(
        `insert into public.match_history (match_id, player_id, mode, outcome, turns, completed_at)
         values ('solo:1', $1, 'solo', 'win', 5, now())`,
        [player],
      ))
    await assert.rejects(
      as(database, 'authenticated', player, () =>
        database.query(
          `insert into public.match_history (match_id, player_id, mode, outcome, turns, completed_at)
           values ('online:1', $1, 'online', 'win', 5, now())`,
          [player],
        )),
      /row-level security/,
    )
    await assert.rejects(
      as(database, 'authenticated', player, () =>
        database.query(
          `insert into public.match_history (match_id, player_id, mode, outcome, turns, completed_at, server_verified)
           values ('solo:2', $1, 'solo', 'win', 5, now(), true)`,
          [player],
        )),
      /row-level security/,
    )
  } finally {
    await database.close()
  }
})

test('only the service role can record verified online results', async () => {
  const database = await createDatabase()
  try {
    const player = await signUp(database, 'Cheater')
    await assert.rejects(
      as(database, 'authenticated', player, () =>
        submitVerifiedMatch(database, player, 'online:cheat', 'win', null)),
      /permission denied|server verification required/,
    )
    await assert.rejects(
      as(database, 'anon', null, () =>
        submitVerifiedMatch(database, player, 'online:cheat', 'win', null)),
      /permission denied|server verification required/,
    )
  } finally {
    await database.close()
  }
})

test('verified results are idempotent and store a match record the client can sync', async () => {
  const database = await createDatabase()
  try {
    const player = await signUp(database, 'Verified')
    const rival = await signUp(database, 'Rival')
    await as(database, 'service_role', null, async () => {
      await submitVerifiedMatch(database, player, 'online:abc', 'win', rival)
      await submitVerifiedMatch(database, player, 'online:abc', 'win', rival)
    })

    const stats = await database.query<{ online_matches: number; wins: number; rating: number }>(
      'select online_matches, wins, rating from public.player_statistics where player_id = $1',
      [player],
    )
    assert.deepEqual(stats.rows[0], { online_matches: 1, wins: 1, rating: 1016 })
    const ranking = await database.query<{ rating: number; wins: number }>(
      'select rating, wins from public.rankings where player_id = $1',
      [player],
    )
    assert.deepEqual(ranking.rows[0], { rating: 1016, wins: 1 })

    const history = await as(database, 'authenticated', player, () =>
      database.query<{ match_json: unknown; server_verified: boolean }>(
        'select match_json, server_verified from public.match_history where player_id = $1',
        [player],
      ))
    assert.equal(history.rows.length, 1)
    assert.equal(history.rows[0].server_verified, true)
    assert.ok(isMatchRecord(history.rows[0].match_json), 'match_json must be a valid MatchRecord')
    assert.deepEqual(history.rows[0].match_json, {
      id: 'online:abc',
      mode: 'online',
      opponent: 'Rival',
      outcome: 'win',
      turns: 7,
      completedAt: Date.parse('2026-12-19T10:00:00.000Z'),
    })
  } finally {
    await database.close()
  }
})

test('a pre-planted unverified row cannot block a verified result from counting', async () => {
  const database = await createDatabase()
  try {
    const player = await signUp(database, 'Planter')
    const rival = await signUp(database, 'Rival')
    await as(database, 'authenticated', player, () =>
      database.query(
        `insert into public.match_history (match_id, player_id, mode, outcome, turns, completed_at)
         values ('online:planted', $1, 'solo', 'win', 1, now())`,
        [player],
      ))
    await as(database, 'service_role', null, () =>
      submitVerifiedMatch(database, player, 'online:planted', 'loss', rival))

    const row = await database.query<{ mode: string; outcome: string; server_verified: boolean }>(
      'select mode, outcome, server_verified from public.match_history where player_id = $1',
      [player],
    )
    assert.deepEqual(row.rows[0], { mode: 'online', outcome: 'loss', server_verified: true })
    const stats = await database.query<{ losses: number }>(
      'select losses from public.player_statistics where player_id = $1',
      [player],
    )
    assert.equal(stats.rows[0].losses, 1)
  } finally {
    await database.close()
  }
})

test('unrated results are kept in history but cannot farm rating', async () => {
  const database = await createDatabase()
  try {
    const player = await signUp(database, 'Farmer')
    const alt = await signUp(database, 'Alt')
    await as(database, 'service_role', null, async () => {
      await submitVerifiedMatch(database, player, 'online:guest', 'win', null)
      await submitVerifiedMatch(database, player, 'online:self', 'win', player)
      await submitVerifiedMatch(database, player, 'online:short', 'win', alt, 2)
      for (let index = 0; index < 7; index += 1) {
        await submitVerifiedMatch(database, player, `online:pair-${index}`, 'win', alt)
      }
    })
    // The short game still counts as a pairing, so 4 of the 7 full games are rated.
    assert.deepEqual(await ratingOf(database, player), { online_matches: 4, rating: 1064 })
    const history = await database.query<{ total: number }>(
      'select count(*)::int as total from public.match_history where player_id = $1 and server_verified',
      [player],
    )
    assert.equal(history.rows[0].total, 10)
  } finally {
    await database.close()
  }
})

test('removing an account keeps its opponents\' history and clears the link', async () => {
  const database = await createDatabase()
  try {
    const player = await signUp(database, 'Stayer')
    const leaver = await signUp(database, 'Leaver')
    await as(database, 'service_role', null, () =>
      submitVerifiedMatch(database, player, 'online:gone', 'win', leaver))
    await database.query('DELETE FROM auth.users WHERE id = $1', [leaver])
    const row = await database.query<{ opponent_id: string | null; opponent_name: string }>(
      'select opponent_id, opponent_name from public.match_history where player_id = $1',
      [player],
    )
    assert.deepEqual(row.rows[0], { opponent_id: null, opponent_name: 'Rival' })
  } finally {
    await database.close()
  }
})

test('online standings are publicly readable and include draws and match counts', async () => {
  const database = await createDatabase()
  try {
    const winner = await signUp(database, 'Winner')
    const idle = await signUp(database, 'Idle')
    await as(database, 'service_role', null, async () => {
      await submitVerifiedMatch(database, winner, 'online:1', 'win', idle)
      await submitVerifiedMatch(database, winner, 'online:2', 'draw', idle)
    })
    const standings = await as(database, 'anon', null, () =>
      database.query<Record<string, unknown>>(
        'select username, matches, wins, losses, draws, rating from public.online_standings',
      ))
    assert.deepEqual(standings.rows, [
      { username: 'Winner', matches: 2, wins: 1, losses: 0, draws: 1, rating: 1018 },
    ])
  } finally {
    await database.close()
  }
})

test('players can only join tournaments that are open for registration', async () => {
  const database = await createDatabase()
  try {
    const organizer = await signUp(database, 'Organizer')
    const player = await signUp(database, 'Entrant')
    const tournaments = await database.query<{ id: string; status: string }>(
      `insert into public.tournaments (organizer_id, name, status)
       values ($1, 'Open cup', 'open'), ($1, 'Draft cup', 'draft'), ($1, 'Done cup', 'completed')
       returning id, status`,
      [organizer],
    )
    const byStatus = Object.fromEntries(tournaments.rows.map((row) => [row.status, row.id]))
    await as(database, 'authenticated', player, () =>
      database.query(
        'insert into public.tournament_entries (tournament_id, player_id) values ($1, $2)',
        [byStatus.open, player],
      ))
    // Entrants cannot choose their own seed or elimination state.
    await assert.rejects(
      as(database, 'authenticated', organizer, () =>
        database.query(
          'insert into public.tournament_entries (tournament_id, player_id, seed) values ($1, $2, 1)',
          [byStatus.open, organizer],
        )),
      /row-level security/,
    )
    for (const status of ['draft', 'completed']) {
      await assert.rejects(
        as(database, 'authenticated', player, () =>
          database.query(
            'insert into public.tournament_entries (tournament_id, player_id) values ($1, $2)',
            [byStatus[status], player],
          )),
        /row-level security/,
      )
    }
  } finally {
    await database.close()
  }
})

test('the hardening migration applies over existing data without deleting rows and backfills verified history', async () => {
  const database = await createDatabase({ through: '202612130001' })
  try {
    const player = await signUp(database, 'Legacy')
    await database.query(
      `insert into public.saved_decks (owner_id, deck_key, name, deck_json) values ($1, 'old', 'Old deck', $2)`,
      [player, JSON.stringify({ padding: 'x'.repeat(300_000) })],
    )
    await database.query(
      `insert into public.match_history
         (match_id, player_id, opponent_name, mode, outcome, turns, completed_at, server_verified)
       values ('online:old', $1, 'Rival', 'online', 'loss', 9, '2026-12-01T00:00:00Z', true)`,
      [player],
    )
    const counts = async () => (await database.query<{ profiles: number; decks: number; matches: number }>(
      `select (select count(*)::int from public.profiles) as profiles,
              (select count(*)::int from public.saved_decks) as decks,
              (select count(*)::int from public.match_history) as matches`,
    )).rows[0]
    const before = await counts()

    await applyMigrationsAfter(database, '202612130001')

    assert.deepEqual(await counts(), before)
    const backfilled = await database.query<{ match_json: unknown }>(
      "select match_json from public.match_history where match_id = 'online:old'",
    )
    assert.ok(isMatchRecord(backfilled.rows[0].match_json))
  } finally {
    await database.close()
  }
})

test('the hardening migration stops without changes when usernames differ only by case', async () => {
  const database = await createDatabase({ through: '202612130001' })
  try {
    await signUp(database, 'Legacy')
    await signUp(database, 'legacy')
    await assert.rejects(applyMigrationsAfter(database, '202612130001'), /differ only by letter case/)
  } finally {
    await database.close()
  }
})

test('each owner has a cap on saved decks, and upserting existing decks is never blocked', async () => {
  const database = await createDatabase()
  try {
    const owner = await signUp(database, 'Hoarder')
    const deck = JSON.stringify({ name: 'deck' })
    await database.query(
      `insert into public.saved_decks (owner_id, deck_key, name, deck_json)
       select $1, 'deck-' || n, 'Deck ' || n, $2::jsonb from generate_series(1, 500) n`,
      [owner, deck],
    )
    await as(database, 'authenticated', owner, () =>
      database.query(
        `insert into public.saved_decks (owner_id, deck_key, name, deck_json) values ($1, 'deck-1', 'Renamed', $2)
         on conflict (owner_id, deck_key) do update set name = excluded.name`,
        [owner, deck],
      ))
    await assert.rejects(
      as(database, 'authenticated', owner, () =>
        database.query(
          `insert into public.saved_decks (owner_id, deck_key, name, deck_json) values ($1, 'deck-501', 'One more', $2)`,
          [owner, deck],
        )),
      /at most 500 rows/,
    )
  } finally {
    await database.close()
  }
})
