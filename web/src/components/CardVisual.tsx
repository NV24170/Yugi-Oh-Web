import {
  Anchor,
  Axe,
  Bird,
  Bone,
  Brain,
  BugBeetle,
  Campfire,
  Circuitry,
  CloudLightning,
  Crown,
  Cube,
  Diamond,
  Drop,
  Egg,
  Eye,
  FastForward,
  Feather,
  Fire,
  Fish,
  Flame,
  GearSix,
  Ghost,
  Globe,
  HandsPraying,
  ImageBroken,
  Infinity as InfinityIcon,
  Leaf,
  Lightning,
  MagicWand,
  Moon,
  Mountains,
  PawPrint,
  Prohibit,
  Shield,
  ShieldStar,
  Skull,
  Sparkle,
  Star,
  StarFour,
  Sun,
  SunHorizon,
  Sword,
  Tornado,
  Waves,
  Wind,
  type Icon,
} from '@phosphor-icons/react'
import { createElement, useMemo } from 'react'
import { cardArt, type CardArtSpec } from '../domain/card-art.ts'
import type { CardDefinition } from '../domain/cards.ts'
import { attributeKey, cardKind, levelLabel, type CardKind } from '../domain/presentation.ts'

const KIND_ICONS: Record<CardKind, Icon> = {
  monster: Sword,
  effect: Lightning,
  spell: Sparkle,
  trap: ShieldStar,
  extra: Cube,
}

/** Monster types, plus the Spell/Trap property YGOPRODeck also stores in `race`. Anything unlisted falls back to the card family icon. */
const RACE_ICONS = new Map<string, Icon>([
  ['Aqua', Drop],
  ['Beast', PawPrint],
  ['Beast-Warrior', Axe],
  ['Creator God', SunHorizon],
  ['Cyberse', Circuitry],
  ['Dinosaur', Bone],
  ['Divine-Beast', Crown],
  ['Dragon', Fire],
  ['Fairy', Feather],
  ['Fiend', Ghost],
  ['Fish', Fish],
  ['Illusion', Eye],
  ['Insect', BugBeetle],
  ['Machine', GearSix],
  ['Plant', Leaf],
  ['Psychic', Brain],
  ['Pyro', Campfire],
  ['Reptile', Egg],
  ['Rock', Diamond],
  ['Sea Serpent', Anchor],
  ['Spellcaster', MagicWand],
  ['Thunder', CloudLightning],
  ['Warrior', Sword],
  ['Winged Beast', Bird],
  ['Wyrm', Tornado],
  ['Zombie', Skull],
  ['Field', Globe],
  ['Equip', Shield],
  ['Continuous', InfinityIcon],
  ['Quick-Play', FastForward],
  ['Ritual', HandsPraying],
  ['Counter', Prohibit],
])

const ATTRIBUTE_ICONS = new Map<string, Icon>([
  ['LIGHT', Sun],
  ['DARK', Moon],
  ['FIRE', Flame],
  ['WATER', Waves],
  ['WIND', Wind],
  ['EARTH', Mountains],
  ['DIVINE', StarFour],
])

/** The card's own generated picture, tinted by its attribute. */
function CardArt({ art }: { art: CardArtSpec }) {
  return (
    <svg
      className="card-art"
      viewBox="0 0 200 200"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      style={{
        backgroundImage: `radial-gradient(circle at ${art.glow.x}% ${art.glow.y}%, color-mix(in srgb, var(--attr-mix) 40%, transparent), transparent 70%)`,
      }}
    >
      {art.strokes.map((stroke, index) => (
        <path
          key={index}
          d={stroke.d}
          className={`card-art-${stroke.tone}`}
          fill={stroke.fill ? 'currentColor' : 'none'}
          stroke={stroke.fill ? 'none' : 'currentColor'}
          strokeWidth={stroke.fill ? undefined : stroke.width}
          opacity={stroke.opacity}
        />
      ))}
    </svg>
  )
}

/**
 * The original Aegis card picture: a generated scene with a large figure for the card's monster
 * type (or Spell/Trap property), framed by its level. Card artwork is not part of the card data,
 * so this deliberately stands in for it. The figure and frame scale with the window.
 */
export function CardEmblem({ card }: { card: CardDefinition }) {
  const kind = cardKind(card)
  const glyph = RACE_ICONS.get(card.race ?? '') ?? KIND_ICONS[kind]
  const art = useMemo(() => cardArt(card), [card])
  return (
    <span
      className={`card-emblem kind-${kind}`}
      data-attribute={attributeKey(card)}
      data-scene={art.scene}
      data-border={art.border}
      aria-hidden="true"
    >
      <CardArt art={art} />
      {createElement(glyph, { className: 'card-figure', size: '56%', weight: 'duotone' })}
    </span>
  )
}

/** Card-proportioned thumbnail for list rows. */
export function CardThumb({ card }: { card: CardDefinition }) {
  return (
    <span className={`card-thumb kind-${cardKind(card)}`} aria-hidden="true">
      <CardEmblem card={card} />
    </span>
  )
}

/** Full card face for the selected-card panel. Every value shown is real card data. */
export function CardFace({ card, headingId }: { card: CardDefinition; headingId: string }) {
  const level = levelLabel(card)
  const stars = card.level !== undefined && level?.startsWith('Level') ? Math.min(card.level, 13) : 0
  const attributeGlyph = card.attribute ? ATTRIBUTE_ICONS.get(card.attribute) : undefined
  return (
    <div className={`card-face kind-${cardKind(card)}`} data-attribute={attributeKey(card)}>
      <div className="card-face-plate">
        <h3 id={headingId}>{card.name}</h3>
        {card.attribute && (
          <span className="card-face-attribute">
            {attributeGlyph && createElement(attributeGlyph, { 'aria-hidden': true, size: 13, weight: 'fill' })}
            {card.attribute}
          </span>
        )}
      </div>
      <div className="card-face-art">
        <CardEmblem card={card} />
        <span className="card-face-art-note">
          <ImageBroken aria-hidden="true" size={12} /> Generated art
        </span>
      </div>
      <div className="card-face-type">
        <p>{card.race ? `${card.type} · ${card.race}` : card.type}</p>
        {level && (
          <p className="card-face-level">
            {stars > 0 && (
              <span className="card-face-stars" aria-hidden="true">
                {Array.from({ length: stars }, (_, index) => <Star key={index} size={11} weight="fill" />)}
              </span>
            )}
            <span>{level}</span>
          </p>
        )}
      </div>
      {card.attack !== undefined && (
        <p className="card-face-stats tabular">
          <span>ATK <b>{card.attack}</b></span>
          <span>{card.defense === undefined ? 'LINK' : <>DEF <b>{card.defense}</b></>}</span>
        </p>
      )}
    </div>
  )
}
