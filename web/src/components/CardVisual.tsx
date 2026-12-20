import { Cube, ImageBroken, Lightning, ShieldStar, Sparkle, Star, Sword } from '@phosphor-icons/react'
import type { CardDefinition } from '../domain/cards.ts'
import { attributeKey, cardKind, levelLabel, type CardKind } from '../domain/presentation.ts'

function KindIcon({ kind, size }: { kind: CardKind; size: number }) {
  if (kind === 'spell') return <Sparkle size={size} weight="duotone" />
  if (kind === 'trap') return <ShieldStar size={size} weight="duotone" />
  if (kind === 'extra') return <Cube size={size} weight="duotone" />
  if (kind === 'effect') return <Lightning size={size} weight="duotone" />
  return <Sword size={size} weight="duotone" />
}

/**
 * The original Aegis card emblem: an attribute-tinted window with the card family's icon.
 * Card artwork is not part of the card data, so this deliberately stands in for it.
 */
export function CardEmblem({ card, size = 36 }: { card: CardDefinition; size?: number }) {
  const kind = cardKind(card)
  return (
    <span className={`card-emblem kind-${kind}`} data-attribute={attributeKey(card)} aria-hidden="true">
      <KindIcon kind={kind} size={size} />
    </span>
  )
}

/** Card-proportioned thumbnail for list rows. */
export function CardThumb({ card }: { card: CardDefinition }) {
  return (
    <span className={`card-thumb kind-${cardKind(card)}`} aria-hidden="true">
      <CardEmblem card={card} size={18} />
    </span>
  )
}

/** Full card face for the selected-card panel. Every value shown is real card data. */
export function CardFace({ card, headingId }: { card: CardDefinition; headingId: string }) {
  const level = levelLabel(card)
  const stars = card.level !== undefined && level?.startsWith('Level') ? Math.min(card.level, 13) : 0
  return (
    <div className={`card-face kind-${cardKind(card)}`} data-attribute={attributeKey(card)}>
      <div className="card-face-plate">
        <h3 id={headingId}>{card.name}</h3>
        {card.attribute && <span className="card-face-attribute">{card.attribute}</span>}
      </div>
      {level && (
        <p className="card-face-level">
          {stars > 0 && (
            <span className="card-face-stars" aria-hidden="true">
              {Array.from({ length: stars }, (_, index) => <Star key={index} size={13} weight="fill" />)}
            </span>
          )}
          <span>{level}</span>
        </p>
      )}
      <div className="card-face-art">
        <CardEmblem card={card} size={64} />
        <span className="card-face-art-note">
          <ImageBroken aria-hidden="true" size={14} /> Artwork not in card data
        </span>
      </div>
      <p className="card-face-type">{card.race ? `${card.type} · ${card.race}` : card.type}</p>
      {card.attack !== undefined && (
        <p className="card-face-stats tabular">
          <span>ATK <b>{card.attack}</b></span>
          <span>{card.defense === undefined ? 'LINK' : <>DEF <b>{card.defense}</b></>}</span>
        </p>
      )}
    </div>
  )
}
