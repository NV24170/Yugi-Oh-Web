# Aegis Arena

An independent browser-based card-duel project. The current milestone includes a
deck studio, a limited Normal Monster practice duel, and private real-time rooms for
two human players. It is not a complete Yu-Gi-Oh! simulator.

## Run locally

Requirements: Node.js 22.13 or later (the server uses the built-in `node:sqlite` module, which needs no flag from 22.13).

```sh
cd web
npm install
npm run dev
```

`npm run dev` starts both the Vite client and the WebSocket server. Open the Vite
URL on the host or a reachable device on the same network. Decks and card-search
results are stored in that browser's local storage. Card searches need an internet
connection on first use; cached results can be used offline.

For a production build, run `npm run build` and then `npm start` from `web/`. The
Node server serves `dist/` and the `/ws` endpoint on the same origin. Put it behind
HTTPS/WSS termination for public use and set `ALLOWED_ORIGINS` to the exact trusted
web origins, for example `ALLOWED_ORIGINS=https://duels.example`. The server binds
to `0.0.0.0` by default; configure firewall and deployment access accordingly.
Where accounts are stored depends on configuration; see
[Persistence and accounts](#persistence-and-accounts). Without Supabase, the server
stores accounts in `web/data/aegis.sqlite` by default; set `AEGIS_DATABASE_PATH` to
choose another persistent SQLite file and back it up with the application stopped.

## Current features

- Search the TCG card database by name, card type, attribute, monster level, race,
  and archetype.
- Build, rename, delete, and save local decks; import/export Aegis JSON or `.ydk`
  files. YDK card IDs are resolved to cached TCG card metadata during import.
- View deck section counts, unique Main Deck cards, card-type totals, and average
  monster Level/ATK while editing.
- Validate 40–60 Main Deck cards, 15-card Extra/Side Deck caps, the three-copy
  limit, and TCG Forbidden/Limited/Semi-Limited copy restrictions from card data.
- Build a 40-card Normal Monster practice deck from database results.
- Play a local 1-player duel with 8000 LP, five-card opening hands, Normal and
  Tribute Summons, Set/Flip Summons, phases, battle-position calculations, attacks,
  battle damage, destruction, Graveyards, turn draws, deck-out, LP victory, and a
  randomly selected first player with the corresponding opening-turn restrictions.
  Turns explicitly progress through Draw, Standby, Main, Battle, Main Phase 2, and End;
  the opening player skips their opening draw and Battle Phase.
  Face-up monsters can change battle position subject to summon, attack, and
  once-per-turn restrictions; either duelist can surrender.
- Choose Beginner, Intermediate, or Advanced practice AI. The tiers make different
  Normal Monster summon, defense, and battle choices through the same validated
  actions used by the player; tactical tiers can also move vulnerable monsters
  into a stronger Defense Position.
- Create or join private two-player rooms by code. Duel moves are applied and
  validated by the Node WebSocket server. Online deck card IDs and metadata are
  checked against the TCG card database; the server uses canonical card values
  instead of trusting browser-supplied names, stats, or descriptions. Opponent
  hands, decks, and Set monsters are redacted from each player's state.
- Join a casual matchmaking queue that pairs two connected players with verified
  decks. Queue entries can be cancelled and expire after two minutes.
- Spectate active private-room duels by room code. Spectator state hides both
  decks, both hands, and face-down monsters; spectators cannot submit duel moves.
- Register and sign in. With Supabase configured, accounts use Supabase Auth
  (email and password, email confirmation and password recovery when enabled in
  the Supabase project). Without Supabase, accounts are stored by this server:
  passwords as salted scrypt hashes, sessions as random opaque HttpOnly, SameSite
  cookies, and login and registration rate-limited per connection address.
- View online standings aggregated from server-recorded authenticated matches.
  Browser-synchronized history cannot alter standings. Ranked matchmaking pairs
  signed-in accounts within a rating window that widens the longer they wait
  (queued players are re-checked every 5 seconds). Only ranked games between two
  different accounts that reach turn 3 change rating, at most 5 per pair in 24
  hours; private-room, casual and guest games are kept in history only.
- Explicitly synchronize browser decks and solo results with a signed-in
  account. Authenticated online duel results are saved automatically. Sync
  merges by ID and keeps newer entries; it does not automatically upload deck
  changes or delete remote records.
- Surrender during an online match, including when it is not your turn.
- Review the 50 most recent solo and online results saved in the current browser;
  optionally synchronize them to the signed-in account.
- Save and step through up to five recent duel replays. Online replays store only
  the card visibility each player received from the server; long recordings are
  sampled to at most 100 board states. Replays can be explicitly synchronized to
  an account for access from another browser.
- Reconnect to an in-memory room for up to two minutes using a browser-session
  token. A five-minute server-authoritative turn clock pauses during disconnects,
  resumes with the remaining time, and awards the opponent a win on timeout.
  Waiting rooms expire after ten minutes.
- Responsive layouts and touch-sized controls for mobile and tablet screens.

The practice engine accepts only 40–60 Normal Monsters in the Main Deck. Effect
Monsters, Spells, Traps, Extra Deck cards, Side Deck cards, card effects, chains,
and alternate formats are not playable in either solo or online mode. The practice
AI tiers use limited stat-based heuristics, not effect-combo or full-game strategy.
Banlist copy limits use the current TCG status supplied by YGOPRODeck; this is not a
versioned official ruling service and may lag official updates. Other legality
checks are not implemented. Casual matchmaking queues and private rooms are stored
in memory on one server; a restart ends active matches, and queues do not span
multiple server instances. Account deck and match synchronization is explicit
and does not automatically propagate deletes; account replay sync keeps at most
five records locally (Supabase keeps every replay that was synchronized).
Account deletion is not implemented, and password recovery requires Supabase.
Without Supabase, account storage and rate limiting are single-server
SQLite/in-memory services, not configured for multi-instance deployment;
reverse-proxy deployments should also enable rate limiting at the proxy.
Unsupported cards cannot be used to start a duel.

## Architecture

- `web/src/domain/cards.ts`: typed YGOPRODeck API adapter, TCG banlist metadata,
  and device-side result cache. Card artwork URLs are discarded and no card art
  is bundled or hotlinked.
- `web/src/domain/decks.ts`: local deck format, persistence and validation.
- `web/src/domain/matches.ts`: local match-result history with deduplicated saves.
- `web/src/domain/replays.ts`: compact, privacy-filtered duel replay storage and
  encoding for account synchronization.
- `web/src/domain/duel.ts`: isolated validated rules/actions for the supported
  Normal Monster practice mode.
- `web/src/components/DeckBuilder.tsx`: searchable deck editor.
- `web/src/components/DuelBoard.tsx`: responsive duel field and action controls.
- `web/src/assets/svg/`: original Aegis Arena logo, arena artwork, card-back,
  summoning-loader, and navigation SVG assets. No third-party cards or website
  branding are bundled as artwork.
- `web/server/rooms.ts`: private rooms, casual matchmaking, reconnect tokens,
  server-side move validation, per-turn clocks, and separate player/spectator
  state projections.
- `web/server/accounts.ts`: SQLite-backed accounts for running without Supabase:
  scrypt password hashes, opaque sessions, account-owned deck/match history, and
  verified online standings and replay storage.
- `web/server/supabase.ts`: server-only Supabase access with the secret key: access
  token verification, online standings, and idempotent, retried recording of
  server-verified online results.
- `supabase/migrations/`: Postgres schema, row-level security, grants, the signup
  trigger and the verified-result function, applied in filename order.
- `web/server/card-catalog.ts`: server-side TCG card lookup, canonicalization, and
  six-hour metadata cache for online deck verification.
- `web/server/index.ts`: same-origin HTTP/WebSocket server and static production
  file serving.

The browser UI is kept separate from the duel rules module so a future authoritative
server or established core can replace the current practice engine without
rebuilding the deck editor. The private online server currently runs this same
limited engine authoritatively.

## Rules engine and card data research

- The reference site, [Dueling Nexus](https://duelingnexus.com/), highlights
  automated rulings, browser play, AI, deck building and multiple formats. This
  project uses those broad product categories as inspiration, not its branding or
  assets.
- [Fluorohydride/ygopro-core](https://github.com/Fluorohydride/ygopro-core) has an
  MIT-licensed C++ core with Lua-scripted card behavior and a C++ API for card,
  script and duel-state integration. The core license does not by itself establish
  licenses for separate card scripts, card databases, or artwork. A full integration
  also needs a server/WASM bridge and a separately reviewed content pipeline, so it
  is not bundled in this first milestone.
- The newer [EDOPro core](https://github.com/edo9300/ygopro-core) and
  [Project Ignis CardScripts](https://github.com/ProjectIgnis/CardScripts) use
  AGPLv3-or-later licensing. A third-party
  [WebAssembly adapter](https://github.com/n1xx1/ocgcore-wasm) exists, but its npm
  metadata says MIT while it wraps the AGPL EDOPro core; that provenance and the
  applicable source obligations need review before adopting it. The engine's
  script/database integration is technically promising, but its assets are not
  bundled here.
- [YGOPRODeck API guide](https://ygoprodeck.com/api-guide/) documents TCG card
  metadata search and asks clients to cache downloaded data rather than repeatedly
  hotlinking images. This app stores the metadata it fetches locally and does not
  request or display artwork. API availability and attribution do not constitute a
  blanket license for public redistribution; rights and API terms must be reviewed
  before a public deployment.

## Required next milestone

The next core step is a legally reviewed, reproducible integration of an established
OCG/TCG rules core behind the existing duel-engine boundary, including its server
or WebAssembly bridge and an explicitly licensed script/database pipeline. Until
that integration is built and tested, effect cards, chains, Extra Deck summons,
official rulings, ranked identity, and production multiplayer progression remain
unsupported; the Normal Monster engine must not be presented as a complete
simulator.

## Persistence and accounts

The server picks one persistence mode at startup and logs it (`/healthz` returns
only `{"status":"ok"}`). Setting only one of `SUPABASE_URL` and
`SUPABASE_SECRET_KEY` stops the server at startup rather than falling back to SQLite.

- **`supabase`** — `SUPABASE_URL` and `SUPABASE_SECRET_KEY` are set on the server.
  Accounts are Supabase Auth users. Browsers read and write their own decks, solo
  results and replays directly in Supabase, limited by row-level security. Online
  results are written only by the server through `submit_verified_online_match`,
  which only the service role may run; it is idempotent, so the server retries
  network, timeout, rate-limit and 5xx failures (each attempt times out after 5
  seconds; up to four attempts) without double-counting, and tells the player if a
  result still could not be saved. Results still being saved get up to 10 seconds
  to finish when the server shuts down (SIGTERM). If Supabase Auth cannot be
  reached, players continue as guests (a saved seat still resumes its duel) and
  ranked matchmaking waits for a verified sign-in. The server does not open or create a SQLite
  file in this mode, and the server-stored account endpoints (`/api/account/*`)
  answer `410 Gone`. An existing SQLite file is left untouched and a warning is
  logged.
- **`sqlite`** — no Supabase configuration. Accounts, sessions and verified results
  are kept in the SQLite file at `AEGIS_DATABASE_PATH` (default
  `web/data/aegis.sqlite`), exactly as before.
- **`sqlite-ephemeral`** — as `sqlite`, but the file is in memory or in a temporary
  directory such as `/tmp`, so every restart or redeploy erases it. In production
  the server logs a warning at startup. Use Supabase or a persistent disk instead.

The browser uses Supabase whenever `VITE_SUPABASE_URL` and
`VITE_SUPABASE_PUBLISHABLE_KEY` are set at build time; only the publishable key is
sent to browsers. The secret key is read on the server only. The multiplayer
WebSocket receives the signed-in player's access token in the
`Sec-WebSocket-Protocol` header (`aegis.v1`, `supabase.<token>`) rather than the URL,
so it does not appear in access logs. Tokens in the URL (`?access_token=`) are
ignored; a browser still running an older build connects as a guest until it
reloads.

### Moving from server-stored accounts

Server-stored SQLite accounts cannot be converted into Supabase Auth accounts: they
have no email address, and their scrypt password hashes cannot be imported. Players
create a Supabase account (email and password) and press the Sync buttons on the
profile page to upload the decks, solo results and replays kept in their browser.
On the Render configuration in `render.yaml`, the SQLite file lived in `/tmp` and was
erased on every restart, so it held no durable data. If you run a server with a
persistent SQLite file you want to keep, back it up before configuring Supabase;
the server will not modify it.

### Database migrations

`supabase/migrations/202612190001_persistence_hardening.sql` amends the initial
schema without dropping any table, column or row:

- Signup no longer fails when a requested username is taken, differs only by letter
  case, or is invalid; the profile gets a generated `Duelist_…` name instead (the
  app checks availability first). Usernames must be 3–24 letters, digits or
  underscores, and are unique ignoring case. If existing usernames already collide
  by case, the migration stops with an error and changes nothing. Before merging,
  check with
  `select lower(username), count(*) from public.profiles group by 1 having count(*) > 1;`
  and rename the duplicates first.
- Friend requests can only be created as `pending`, and only the addressee can
  accept or block them. Either side can remove a pending or accepted link; only
  the addressee can remove a block.
- Tournament entries are accepted only while a tournament is `open`, and players
  cannot set their own seed or elimination state.
- Saved decks (256 KB), replays (1 MB), match history, matchmaking and tournament
  rows have size limits, added `NOT VALID` so existing rows are kept. Each owner
  may keep at most 500 decks, 150 cards per deck, 500 replays, 2,000 matchmaking
  records, 50 tournaments and 20,000 history rows; existing rows over a limit are
  kept, only new inserts are refused. Replay sync keeps an account's newest 5
  replays, as server-stored accounts already do.
- Deleting an account no longer fails: opponents keep their history with the
  link cleared, and the account's tournaments are removed with it.
- `submit_verified_online_match` applies the rating rules above (ranked, two
  different accounts, turn 3 or later, 5 per pair per 24 hours).
- `submit_verified_online_match` counts each verified result once, stores a
  `match_json` record the browser can sync, and replaces an unverified row with the
  same match ID. Verified results saved earlier get their missing `match_json`
  filled in; this is the migration's only data change.
- A public `online_standings` view (security invoker) serves the leaderboard with
  matches, wins, losses, draws and rating.

### Multiplayer limits

- Turn clock: 5 minutes per turn; it pauses while a player is disconnected.
- Reconnecting: each player has 2 minutes of disconnected time for the whole match,
  so repeated drops cannot stall the clock; when it runs out, the duel is forfeited.
- Each connection may send 30 messages per 10 seconds; further messages are
  refused, and a connection that sends twice that is disconnected (code 1008).
- The browser reconnects with growing delays (1.2 s up to 15 s) instead of
  retrying every second during an outage.
- `/api/leaderboard` is cached for 30 seconds.

### Deploying migrations

The `deploy-production` job in `.github/workflows/ci.yml` runs `supabase db push` on
every push to `main` when Supabase credentials are configured, so merging to `main`
applies new migrations to the production database. Review a migration before
merging it. To apply it by hand instead, run `npx supabase db push` after
`npx supabase link`.

## Deployment setup

The repository includes free-tier-oriented deployment configuration for GitHub,
Vercel, Supabase, and Render:

- `vercel.json` builds the Vite app from `web/` and serves SPA routes correctly.
- `render.yaml` deploys the Node WebSocket server as a free Render web service.
- `.github/workflows/ci.yml` scans for committed secret-like values and runs tests,
  lint, and build checks on every push, then deploys `main` through Vercel and a
  Render deploy hook when secrets exist.
- `supabase/migrations/202612130001_initial.sql` creates profiles, decks, match
  history, rankings, friends, matchmaking, tournaments, RLS, and a server-only
  verified-match RPC.
- `.env.example` and `web/.env.example` document public and server-only variables.

Required credentials are not included in the repository:

1. Create a Supabase project and run:
   `npx supabase link --project-ref <project-ref>` followed by
   `npx supabase db push`.
2. Create a Vercel project, set `Root Directory` to `web` or use the included
   root `vercel.json`, and add `VITE_SUPABASE_URL`,
   `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_API_BASE_URL`, and
   `VITE_MULTIPLAYER_WS_URL`.
3. Create a Render Blueprint from `render.yaml`. Set `ALLOWED_ORIGINS`,
   `SUPABASE_URL`, and the server-only `SUPABASE_SECRET_KEY` in Render.
   Do not add the secret key to Vercel or any `VITE_` variable.
4. Add GitHub Actions secrets `VERCEL_TOKEN`, `VERCEL_ORG_ID`,
   `VERCEL_PROJECT_ID`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`,
   `API_BASE_URL`, `MULTIPLAYER_WS_URL`, and `RENDER_DEPLOY_HOOK_URL`.
   For migration and post-deployment verification, also add
   `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF`,
   `SUPABASE_DATABASE_PASSWORD`, and `DEPLOYMENT_FRONTEND_URL`.
5. Configure Supabase Auth site URLs and allowed redirect URLs to the Vercel domain.

Free Render web services may sleep while inactive. WebSockets and matchmaking
availability therefore depend on a successful cold start or provider keepalive;
this repository will not claim continuous uptime until the deployed Render service
is externally verified. Ranks are updated only by the server-only Supabase RPC,
and direct client writes to match-history/ranking tables are denied by RLS.

## Validation

`npm test` includes `server/supabase-migrations.test.ts`, which applies every
migration to an in-process Postgres ([PGlite](https://pglite.dev/)) with a stand-in
for Supabase's `auth` schema and API roles, and checks row-level security, grants,
the signup trigger and the verified-result function. It does not exercise Supabase
Auth or the hosted API itself.

```sh
cd web
npm test
npm run lint
npm run build
```
