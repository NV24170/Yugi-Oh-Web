# Card art and card face rework

Approved in conversation on 2026-12-21. A small change: short design, no builder check.

## Intent

Every card currently gets the same kind of round sigil, with a small monster-type icon in the middle, so cards are hard to tell apart. The rework makes each card recognisable from its picture and gives the picture more room on the card, everywhere cards appear (Deck Studio list and panel, the duel board and hand). The user also wants a way to see each card's official picture. That picture is shown on YGOPRODeck through a link, never inside the app.

## Goals

- **Generated pictures that tell cards apart.** They stay deterministic: the same card always draws the same picture.
  - Monsters: the attribute sets the scene:
    - FIRE: rising flames and embers;
    - WATER: wave bands;
    - WIND: swirling gusts;
    - EARTH: layered ridges;
    - LIGHT: a sun with rays;
    - DARK: an eclipse;
    - DIVINE: a halo.
  - The monster type is a large central figure, not a small icon.
  - Higher levels add a richer border: plain for Level 1–4, corner flourishes for 5–6, a double border with flourishes for 7 and up.
  - Spells: a rune circle (the current sigil generator). Traps: a sealed lattice.
- **Card face (Deck Studio panel).** The picture takes most of the card, the name is at the top and ATK/DEF is along the bottom. The family colour (Normal, Effect, Spell, Trap, Extra) is always paired with its printed type line. A small "Generated art" label stays on the picture.
- **Duel board and hand.** Cards show their picture large enough to recognise. Defence-position and Set cards, which lie sideways, show the picture faintly behind the name instead of hiding it.
- **Calmer app.**
  - A quieter page background, with a fainter tile pattern and glows.
  - One shared card ratio token.
  - Nested borders removed where a bordered box sits directly inside another bordered panel.
- **"View official card" link.** It goes in the Deck Studio card panel and opens `https://ygoprodeck.com/card/?search={card id}` in a new tab (`rel="noopener noreferrer"`), with an accessible label that says it opens YGOPRODeck in a new tab. Verified on 2026-12-21: the passcode URL lands on the card's own page.

## Non-goals

- Official card images inside the app, whether bundled, hotlinked or cached.
- Changes to card data, deck rules, `.ydk` import or banlist handling.
- New features or new dependencies.

## Anti-goals

- Anything that copies the official card frame layout.
- Pictures that can't be read in the 36 px list thumbnail.
- Continuous or heavy animation on cards.

## Constraints

- Do not modify `web/src/domain/cards.ts` or `web/server/card-catalog.ts`.
- Colour is never the only cue: every family colour sits next to printed text.
- Respect `prefers-reduced-motion`.
- Text contrast stays at 4.5:1 or above on card surfaces.

## Approaches

| Approach | Trade-offs |
|---|---|
| **A. Extend the SVG generator in `card-art.ts`** with attribute scenes and level borders, and draw the type figure as a large Phosphor icon from the existing `RACE_ICONS` map. | Cheap, testable, crisp at every size, and reuses the existing render path. **Picked.** |
| B. Hand-draw a custom SVG silhouette for each of the 26 monster types. | More distinctive, but a lot of art to make and maintain for a modest gain over large icons. |
| C. Bitmap or canvas generation. | Blurry at small sizes, harder to test, and no benefit. |

The user handed over the how: approach A is Claude's call.

## Left to the builder

- Exact shapes, counts and opacities inside each scene.
- Where the level stars sit on the card face.
- Which nested borders to drop.
