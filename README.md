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
The server stores accounts in `web/data/aegis.sqlite` by default; set
`AEGIS_DATABASE_PATH` to choose another persistent SQLite file. Back up this file
with the application stopped.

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
- Register and sign in with a server-stored account. Passwords are stored as
  salted scrypt hashes; sessions use random opaque HttpOnly, SameSite cookies.
  Login and registration requests are rate-limited per connection address.
- View casual online standings aggregated from server-recorded authenticated
  matches. Browser-synchronized history cannot alter standings; these results
  are server-verified rating records. Ranked matchmaking pairs signed-in duelist
  accounts within expanding rating windows; Elo-style side-effect updates use
  the service role only.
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
five records. Password reset, email verification, and account-deletion
workflows are not implemented. Account storage and rate limiting are single-server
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
- `web/server/accounts.ts`: SQLite-backed accounts, scrypt password hashes,
  opaque sessions, account-owned deck/match history, and verified online
  standings and replay storage.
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

## Deployment setup

The repository includes free-tier-oriented deployment configuration for GitHub,
Vercel, Supabase, and Render:

- `vercel.json` builds the Vite app from `web/` and serves SPA routes correctly.
- `render.yaml` deploys the Node WebSocket server as a free Render web service.
- `.github/workflows/ci.yml` runs tests, lint, and build checks on every push,
  then deploys `main` through Vercel and a Render deploy hook when secrets exist.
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

```sh
cd web
npm test
npm run lint
npm run build
```
