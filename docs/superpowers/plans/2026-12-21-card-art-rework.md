# Card Art Rework Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each card gets a generated picture that is recognisably its own (scene from attribute, large type figure, border from level). The picture gets more room on the card face and the duel cards. The app background is calmer. The Deck Studio card panel gets a "View official card" link to YGOPRODeck.

**Architecture:**
- `web/src/domain/card-art.ts` stays a pure, deterministic SVG path generator. It now takes the card, not just its ID.
- `CardVisual.tsx` renders the generated picture plus the type figure as a large Phosphor icon.
- The layout and calm-down changes are CSS only.

**Tech Stack:** React 19, TypeScript, Vite 8, plain CSS with tokens in `web/src/index.css`, `@phosphor-icons/react`, and `node --test` for the domain tests.

**Spec:** `docs/superpowers/specs/2026-12-21-card-art-rework-design.md`

## Global Constraints

- Do not modify `web/src/domain/cards.ts` or `web/server/card-catalog.ts`, and do not touch `.ydk` import or banlist handling.
- No official card images in the app (no bundling, hotlinking or caching), and no new dependencies.
- Same card, same picture: art is a pure function of the card's fields.
- Colour is never the only cue. Text contrast is at least 4.5:1, and `prefers-reduced-motion` is respected.
- Commit with `git -c user.name="NV24170 - Ali Hussain" -c user.email="nv24170@ncst.edu.bh" commit`. Every message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Run all commands from `web/`.

## Review Focus

1. A card with no attribute, or an attribute string the app doesn't know, draws the rune sigil. It never throws or comes out empty (Task 1 test).
2. A level that is missing, 0 or 13 still gets a valid border tier (Task 1 test).
3. A very long card name on the larger-art card face wraps inside the name plate, and the card keeps its 59:86 ratio (Task 4 browser check).
4. The type figure stays visible in the 36 px list thumbnail, because its size is relative and not fixed in px (Task 4 browser check).
5. The "View official card" link is reachable with Tab and says it opens a new tab (Task 4 browser check).

---

### Task 1: Scene-based card art generator

**Files:**
- Modify: `web/src/domain/card-art.ts`
- Test: `web/src/domain/card-art.test.ts`

**Interfaces:**
- Produces:
  - `export type ArtScene = 'fire' | 'water' | 'wind' | 'earth' | 'light' | 'dark' | 'divine' | 'rune' | 'seal'`
  - `export type ArtBorder = 'plain' | 'corners' | 'double'`
  - `CardArtSpec` becomes `{ scene: ArtScene; border: ArtBorder; glow: { x: number; y: number }; strokes: ArtStroke[] }`.
  - `export function cardArt(card: Pick<CardDefinition, 'id' | 'type' | 'attribute' | 'level'>): CardArtSpec`
  - `ArtTone` and `ArtStroke` are unchanged.

- [ ] **Step 1: Rewrite the tests.** Replace the file with these tests. `card(overrides)` builds `{ id: 1, type: 'Normal Monster', attribute: 'FIRE', level: 4, ...overrides }`.
  - `card art is the same every time for one card`: `deepEqual(cardArt(card({ id: 89631139 })), cardArt(card({ id: 89631139 })))`.
  - `card art differs between neighbouring cards of one attribute`: build 300 FIRE cards from id 46986414 upward and assert 300 distinct `JSON.stringify` results.
  - `the attribute picks the scene`:
    - FIRE→`fire`, WATER→`water`, WIND→`wind`, EARTH→`earth`, LIGHT→`light`, DARK→`dark`, DIVINE→`divine`;
    - `{ type: 'Spell Card', attribute: undefined, level: undefined }`→`rune`;
    - `{ type: 'Trap Card', attribute: undefined, level: undefined }`→`seal`;
    - `{ attribute: undefined }`→`rune`;
    - `{ attribute: 'LAUGH' }`→`rune`.
  - `the level picks the border`:
    - levels 1 and 4→`plain`; 5 and 6→`corners`; 7 and 12→`double`;
    - levels `undefined`, 0 and 13 give `plain`, `plain` and `double`;
    - every Spell→`plain`.
  - `every scene draws finite paths inside the box`: for each scene's card, and ids `index * 7919` for 1–40:
    - `strokes.length >= 12`;
    - glow x and y are within 0–100;
    - no `d` matches `/NaN|Infinity|undefined/`;
    - every opacity is greater than 0 and at most 1.

- [ ] **Step 2: Run them and see them fail.** Run `npm test`. Expected: the new card-art tests fail (no `scene` field; `cardArt` takes a number).

- [ ] **Step 3: Implement `cardArt(card)`.**
  - Seed `seededRandom(card.id)` exactly as now, so the same card always draws the same picture.
  - Scene: `card.type` contains `Spell` → `rune`; contains `Trap` → `seal`. Otherwise use the lower-cased attribute when it is one of the seven; else `rune`.
  - `rune` is the current sigil, without the dark centre disc.
  - Each other scene is a function `(next) => ArtStroke[]` in a `SCENES` record:
    - `fire`: flame-tongue quads rising from y=200, plus small ember dots;
    - `water`: stacked sine-ish wave bands in the lower 60%;
    - `wind`: 3–5 spiral arcs;
    - `earth`: 2–3 ridge polylines with strata lines below;
    - `light`: a sun disc with 12–24 rays;
    - `dark`: an eclipse made of a filled disc and an offset `shade` disc, with faint rings;
    - `divine`: halo rings plus rays;
    - `seal`: a diamond lattice clipped to an inner square, plus a square seal ring.
  - Keep the faint star scatter on every scene.
  - Add a soft `shade` disc of opacity 0.35–0.45 behind the centre, so the figure reads. It replaces the 0.72 disc.
  - Border: tier from the level (≤4 or missing → `plain`, 5–6 → `corners`, ≥7 → `double`). `corners` adds four corner flourish paths in `gold`. `double` adds an inset frame rectangle plus the corners.

- [ ] **Step 4: Run the tests and see them pass.** Run `npm test`. Expected: all pass. The other suites are unchanged.

- [ ] **Step 5: Commit** `web/src/domain/card-art.ts` and `web/src/domain/card-art.test.ts` with the message `Draw card art from the card's attribute, type and level`.

### Task 2: Official card link helper

**Files:**
- Modify: `web/src/domain/presentation.ts`
- Test: `web/src/domain/presentation.test.ts`. Add the test there; create the file only if it doesn't exist.

**Interfaces:**
- Produces: `export function officialCardUrl(card: Pick<CardDefinition, 'id'>): string`

- [ ] **Step 1: Write the failing test.** `officialCardUrl({ id: 46986414 })` equals `'https://ygoprodeck.com/card/?search=46986414'`.
- [ ] **Step 2: Run it and see it fail.** Run `npm test`. Expected: FAIL, because `officialCardUrl` is not exported.
- [ ] **Step 3: Implement the helper.** It is a template string. Add a one-line comment saying the passcode URL was verified to land on the card's own page on 2026-12-21.
- [ ] **Step 4: Run the tests and see them pass.** Run `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with the message `Add a link builder for a card's YGOPRODeck page`.

### Task 3: Card visuals, card face, duel cards and the link

**Files:**
- Modify: `web/src/components/CardVisual.tsx`, `web/src/components/DeckBuilder.tsx` (`CardPreview`)
- Modify: `web/src/styles/cards.css`, `web/src/styles/duel.css`, `web/src/styles/deck-studio.css`, `web/src/index.css`

**Interfaces:**
- Consumes: `cardArt(card)` and `CardArtSpec.scene` / `border` from Task 1, and `officialCardUrl(card)` from Task 2.
- Produces: `CardEmblem({ card })`. The `size` prop is removed, because the figure is sized by CSS. Update every caller: `CardThumb`, `CardFace`, `DuelCardFace`, the discard-pile top card and `CardInspector` in `DuelBoard.tsx`.

- [ ] **Step 1: Pass the card to the generator.**
  - `CardArt` takes `card` and memoises on `card.id`.
  - It sets `data-scene` and `data-border` on the `svg`.
- [ ] **Step 2: Make the type figure large.**
  - Render the Phosphor glyph with `size="56%"` and `weight="duotone"`.
  - Remove the fixed-px `size` prop from `CardEmblem` and its callers.
- [ ] **Step 3: Rework the card face.**
  - Move the level stars and level label onto the type line row, so the picture gets the freed height.
  - Shrink the art note to "Generated art", keeping the `ImageBroken` icon, as a corner tag.
  - The order is: name plate, picture (fills the rest), type line with level, ATK/DEF.
  - Add `--card-ratio: 59 / 86` to `:root` in `index.css`. Use it in `.card-thumb`, `.card-face` and the card backs.
- [ ] **Step 4: Rework the duel cards.**
  - In `duel.css`, keep `.card-emblem` visible on `.position-defense` and `.position-set` cards. Show it as an absolutely positioned background with `opacity: 0.28` behind the name and stats.
  - Give attack-position cards' emblem at least 55% of the card height.
- [ ] **Step 5: Add the "View official card" link in `CardPreview`.** Place it after `card-preview-facts`:
  - an `<a className="button button-quiet card-official-link">`;
  - `href={officialCardUrl(card)}`, `target="_blank"` and `rel="noopener noreferrer"`;
  - the text "View official card", then `<ArrowSquareOut aria-hidden="true" size={16} />`, then `<span className="sr-only">(opens YGOPRODeck in a new tab)</span>`.
- [ ] **Step 6: Run the checks.** Run `npm run lint && npm run build && npm test`. Expected: no lint errors, a clean build, all tests pass.
- [ ] **Step 7: Commit** with the message `Give card pictures more room and link each card's official page`.

### Task 4: Calmer app, then browser verification

**Files:**
- Modify: `web/src/index.css` (`body` background), plus the `web/src/styles/*.css` files where nested borders sit.

- [ ] **Step 1: Quiet the background.** In the `body` background:
  - tile pattern `stroke-opacity` 0.045 → 0.025;
  - purple glow 38% → 22%;
  - midnight glow 70% → 45%.
- [ ] **Step 2: Remove nested borders.** On Overview and in Deck Studio, find bordered boxes that sit directly inside a bordered panel. Drop the inner border, and keep the separation with a background tint. Record each selector changed in the commit message.
- [ ] **Step 3: Check it in the browser.**
  - **Setup:** use a separate origin so the user's deck data on port 5180 is never touched. Run Vite on port 5190 (`npx vite --port 5190 --strictPort`); it proxies to the running server on 3001. Build a deck there with Quickstart.
  - **Card pictures:** Deck Studio, at 1440 px and 375 px. Check:
    - FIRE, WATER, LIGHT and DARK cards show different scenes;
    - Spells show a rune circle and Traps a lattice;
    - the figure is visible in the 36 px thumbnail;
    - a long-named card's name wraps and the card keeps its ratio.
  - **The link:** Tab reaches "View official card", its accessible name mentions the new tab, and it opens the YGOPRODeck card page.
  - **Duel:** start a Solo Duel. Hand and field cards show their pictures. A defence-position card shows its faint picture.
  - **Errors and motion:** the console has no errors, and with reduced-motion emulated, cards don't animate.
- [ ] **Step 4: Commit** the background and border changes with the message `Calm the page background and drop nested borders`.
