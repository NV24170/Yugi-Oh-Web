import { Cube, Lightning, ShieldStar, Sparkle, Sword } from '@phosphor-icons/react'
import type { CardDefinition } from '../domain/cards.ts'
import { attributeKey, cardKind, type CardKind } from '../domain/presentation.ts'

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
