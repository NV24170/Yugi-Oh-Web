/**
 * Original card art: a symmetric sigil drawn from the card's ID, so every card has its own
 * picture even though the card data carries no artwork. The same ID always draws the same art.
 * Coordinates are in a 200 × 200 box centred on (100, 100).
 */

export type ArtTone = 'gold' | 'attribute' | 'ivory' | 'shade'

export interface ArtStroke {
  d: string
  tone: ArtTone
  opacity: number
  /** Stroke width in art units; ignored for filled shapes. */
  width: number
  fill: boolean
}

export interface CardArtSpec {
  /** Where the attribute glow centres, as percentages of the art box. */
  glow: { x: number; y: number }
  strokes: ArtStroke[]
}

const CENTER = 100
const SYMMETRIES = [3, 4, 5, 6, 7, 8, 9, 10, 12] as const

/** mulberry32: small, fast and well spread even for neighbouring card IDs. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const round = (value: number) => Math.round(value * 10) / 10

function at(radius: number, angle: number): string {
  return `${round(CENTER + radius * Math.cos(angle))} ${round(CENTER + radius * Math.sin(angle))}`
}

function circle(x: number, y: number, radius: number): string {
  const r = round(radius)
  return `M ${round(x - r)} ${round(y)} a ${r} ${r} 0 1 0 ${round(2 * r)} 0 a ${r} ${r} 0 1 0 ${round(-2 * r)} 0 Z`
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b)
}

interface Layer {
  outer: number
  inner: number
  n: number
  offset: number
  next: () => number
}

const line = (d: string, tone: ArtTone, opacity: number, width: number): ArtStroke => ({ d, tone, opacity, width, fill: false })
const solid = (d: string, tone: ArtTone, opacity: number): ArtStroke => ({ d, tone, opacity, width: 0, fill: true })

function polygonPath(radius: number, n: number, offset: number): string {
  const step = (2 * Math.PI) / n
  return `M ${Array.from({ length: n }, (_, i) => at(radius, offset + i * step)).join(' L ')} Z`
}

/** Star polygon {n/k}, split into separate loops when n and k share a factor. */
function starPath(radius: number, n: number, offset: number): string {
  if (n < 5) return `${polygonPath(radius, n, offset)} ${polygonPath(radius, n, offset + Math.PI / n)}`
  const k = n >= 7 ? 3 : 2
  const loops = gcd(n, k)
  const step = (2 * Math.PI) / n
  let d = ''
  for (let start = 0; start < loops; start++) {
    const points = Array.from({ length: n / loops }, (_, i) => at(radius, offset + ((start + i * k) % n) * step))
    d += `M ${points.join(' L ')} Z `
  }
  return d.trim()
}

const LAYERS: ((layer: Layer) => ArtStroke[])[] = [
  // Double ring
  ({ outer }) => [
    line(circle(CENTER, CENTER, outer), 'gold', 0.55, 1.1),
    line(circle(CENTER, CENTER, outer - 3.5), 'gold', 0.25, 0.7),
  ],
  // Polygon with its vertices picked out
  ({ outer, n, offset }) => [
    line(polygonPath(outer, n, offset), 'gold', 0.5, 1),
    ...Array.from({ length: n }, (_, i) => {
      const [x, y] = at(outer, offset + (i * 2 * Math.PI) / n).split(' ').map(Number)
      return solid(circle(x, y, 2.2), 'ivory', 0.7)
    }),
  ],
  // Star polygon
  ({ outer, n, offset }) => [line(starPath(outer, n, offset), 'gold', 0.45, 0.9)],
  // Petals, filled with the attribute colour
  ({ outer, inner, n, offset }) => {
    const spread = (Math.PI / n) * 0.75
    const middle = (outer + inner) / 2 / Math.cos(spread)
    const d = Array.from({ length: n }, (_, i) => {
      const angle = offset + (i * 2 * Math.PI) / n
      return `M ${at(inner, angle)} Q ${at(middle, angle - spread)} ${at(outer, angle)} Q ${at(middle, angle + spread)} ${at(inner, angle)} Z`
    }).join(' ')
    return [solid(d, 'attribute', 0.22), line(d, 'gold', 0.5, 0.8)]
  },
  // Rays
  ({ outer, inner, n, offset, next }) => {
    const count = n * (next() < 0.5 ? 1 : 2)
    const d = Array.from({ length: count }, (_, i) => {
      const angle = offset + (i * 2 * Math.PI) / count
      return `M ${at(inner, angle)} L ${at(outer, angle)}`
    }).join(' ')
    return [line(d, 'gold', 0.35, 0.8)]
  },
  // Broken arcs
  ({ outer, n, offset }) => {
    const span = (Math.PI / n) * 0.62
    const d = Array.from({ length: n }, (_, i) => {
      const angle = offset + (i * 2 * Math.PI) / n
      return `M ${at(outer, angle - span)} A ${outer} ${outer} 0 0 1 ${at(outer, angle + span)}`
    }).join(' ')
    return [line(d, 'attribute', 0.7, 1.6)]
  },
]

/** The same ID always returns the same art; neighbouring IDs look unrelated. */
export function cardArt(id: number): CardArtSpec {
  const next = seededRandom(id)
  const n = SYMMETRIES[Math.floor(next() * SYMMETRIES.length)]
  const turn = (2 * Math.PI) / n
  const base = -Math.PI / 2 + (next() < 0.5 ? 0 : turn / 2)
  const strokes: ArtStroke[] = [line(starPath(150, n, base), 'gold', 0.1, 1.2)]

  // A scatter of faint stars behind the sigil.
  for (let i = 0; i < 16; i++) {
    strokes.push(solid(circle(next() * 200, next() * 200, 0.6 + next() * 1.2), 'ivory', 0.15 + next() * 0.3))
  }

  strokes.push(...LAYERS[0]({ outer: 88, inner: 80, n, offset: base, next }))
  let radius = 80 - next() * 6
  while (radius > 36) {
    const depth = 10 + next() * 14
    const layer = LAYERS[1 + Math.floor(next() * (LAYERS.length - 1))]
    const offset = base + (next() < 0.5 ? 0 : turn / 2)
    strokes.push(...layer({ outer: radius, inner: Math.max(28, radius - depth), n, offset, next }))
    radius -= depth * (0.55 + next() * 0.45)
  }

  // A dark disc keeps the type emblem in the middle readable.
  strokes.push(solid(circle(CENTER, CENTER, 30), 'shade', 0.72), line(circle(CENTER, CENTER, 30), 'gold', 0.6, 1.2))
  return { glow: { x: round(25 + next() * 50), y: round(20 + next() * 50) }, strokes }
}
