import type { CardDefinition } from './cards.ts'

/**
 * Original card art, so every card has its own picture even though the card data carries no
 * artwork. A monster's attribute picks the scene, Spells draw a rune circle and Traps a sealed
 * lattice; the card's ID seeds every detail, so the same card always draws the same art.
 * Coordinates are in a 200 × 200 box centred on (100, 100).
 */

export type ArtTone = 'gold' | 'attribute' | 'ivory' | 'shade'
export type ArtScene = 'fire' | 'water' | 'wind' | 'earth' | 'light' | 'dark' | 'divine' | 'rune' | 'seal'
export type ArtBorder = 'plain' | 'corners' | 'double'

export interface ArtStroke {
  d: string
  tone: ArtTone
  opacity: number
  /** Stroke width in art units; ignored for filled shapes. */
  width: number
  fill: boolean
}

export interface CardArtSpec {
  scene: ArtScene
  /** Frame tier from the level. CSS draws it, so it survives the art being cropped to the card window. */
  border: ArtBorder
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

function point(x: number, y: number, radius: number, angle: number): string {
  return `${round(x + radius * Math.cos(angle))} ${round(y + radius * Math.sin(angle))}`
}

const at = (radius: number, angle: number) => point(CENTER, CENTER, radius, angle)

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

const TAU = 2 * Math.PI
const squarePath = (inset: number) => `M ${inset} ${inset} H ${200 - inset} V ${200 - inset} H ${inset} Z`

/** Spokes from `from` to a per-spoke length around (x, y). */
function rays(x: number, y: number, count: number, from: number, length: (index: number) => number, offset: number): string {
  return Array.from({ length: count }, (_, i) => {
    const angle = offset + (i * TAU) / count
    return `M ${point(x, y, from, angle)} L ${point(x, y, from + length(i), angle)}`
  }).join(' ')
}

type Scene = (next: () => number) => ArtStroke[]

const SCENES: Record<ArtScene, Scene> = {
  // Spells, and monsters without a known attribute: the layered sigil.
  rune: (next) => {
    const n = SYMMETRIES[Math.floor(next() * SYMMETRIES.length)]
    const turn = TAU / n
    const base = -Math.PI / 2 + (next() < 0.5 ? 0 : turn / 2)
    const strokes = [line(starPath(150, n, base), 'gold', 0.1, 1.2), ...LAYERS[0]({ outer: 88, inner: 80, n, offset: base, next })]
    let radius = 80 - next() * 6
    while (radius > 36) {
      const depth = 10 + next() * 14
      const layer = LAYERS[1 + Math.floor(next() * (LAYERS.length - 1))]
      const offset = base + (next() < 0.5 ? 0 : turn / 2)
      strokes.push(...layer({ outer: radius, inner: Math.max(28, radius - depth), n, offset, next }))
      radius -= depth * (0.55 + next() * 0.45)
    }
    return strokes
  },
  // Flame tongues rising from the bottom edge, with embers above.
  fire: (next) => {
    const strokes: ArtStroke[] = []
    const count = 5 + Math.floor(next() * 4)
    for (let i = 0; i < count; i++) {
      const x = -10 + ((i + 0.5) * 220) / count + (next() - 0.5) * 14
      const height = 70 + next() * 80
      const width = 22 + next() * 16
      const sway = (next() - 0.5) * 30
      const d = `M ${round(x - width / 2)} 205 Q ${round(x - width * 0.6 + sway * 0.3)} ${round(205 - height * 0.55)} ${round(x + sway)} ${round(205 - height)} Q ${round(x + width * 0.6 + sway * 0.3)} ${round(205 - height * 0.5)} ${round(x + width / 2)} 205 Z`
      strokes.push(solid(d, 'attribute', 0.16 + next() * 0.16), line(d, 'gold', 0.35, 0.8))
    }
    for (let i = 0; i < 12; i++) {
      strokes.push(solid(circle(next() * 200, 20 + next() * 130, 0.8 + next() * 1.6), i % 3 ? 'attribute' : 'gold', 0.35 + next() * 0.4))
    }
    return strokes
  },
  // Wave bands across the lower half, under a pale moon.
  water: (next) => {
    const strokes: ArtStroke[] = []
    const bands = 4 + Math.floor(next() * 3)
    for (let i = 0; i < bands; i++) {
      const y = 92 + (i * 95) / bands + next() * 6
      const half = 14 + next() * 12
      const amplitude = 3 + next() * 6
      let d = `M -10 ${round(y)} Q ${round(-10 + half / 2)} ${round(y - amplitude)} ${round(-10 + half)} ${round(y)}`
      for (let x = -10 + 2 * half; x <= 210 + half; x += half) d += ` T ${round(x)} ${round(y)}`
      strokes.push(line(d, i % 2 ? 'gold' : 'attribute', 0.3 + 0.08 * i, 1 + i * 0.25))
    }
    strokes.push(solid(circle(50 + next() * 100, 30 + next() * 30, 10 + next() * 6), 'ivory', 0.3))
    return strokes
  },
  // Spiralling gusts and long streaks.
  wind: (next) => {
    const strokes: ArtStroke[] = []
    const count = 3 + Math.floor(next() * 3)
    for (let s = 0; s < count; s++) {
      const x = 30 + next() * 140
      const y = 30 + next() * 140
      const start = 22 + next() * 30
      const angle = next() * TAU
      const sweep = (next() < 0.5 ? 1 : -1) * (1.2 + next() * 0.8) * TAU
      const points = Array.from({ length: 30 }, (_, i) => point(x, y, start * (1 - (i / 29) * 0.85), angle + (sweep * i) / 29))
      strokes.push(line(`M ${points.join(' L ')}`, 'attribute', 0.55, 1.4))
    }
    for (let i = 0; i < 5; i++) {
      const y = 20 + next() * 160
      const x = -10 + next() * 80
      const length = 60 + next() * 90
      const bend = (next() - 0.5) * 24
      strokes.push(line(`M ${round(x)} ${round(y)} Q ${round(x + length / 2)} ${round(y + bend)} ${round(x + length)} ${round(y)}`, 'ivory', 0.28, 0.8))
    }
    return strokes
  },
  // Mountain ridges, back to front, over strata lines.
  earth: (next) => {
    const strokes: ArtStroke[] = []
    const ridges = 2 + Math.floor(next() * 2)
    for (let r = 0; r < ridges; r++) {
      const baseY = 110 + r * 28
      const steps = 6 + Math.floor(next() * 4)
      const crest = Array.from({ length: steps + 1 }, (_, i) => `${round(-10 + (i * 220) / steps)} ${round(baseY - next() * (50 - r * 10))}`).join(' L ')
      strokes.push(solid(`M ${crest} L 210 210 L -10 210 Z`, 'attribute', 0.12 + r * 0.08), line(`M ${crest}`, 'gold', 0.4, 1))
    }
    for (let i = 0; i < 4; i++) {
      const y = 170 + i * 9 + next() * 4
      strokes.push(line(`M -10 ${round(y)} L 210 ${round(y + (next() - 0.5) * 6)}`, 'ivory', 0.14, 0.7))
    }
    return strokes
  },
  // A sun with alternating long and short rays.
  light: (next) => {
    const y = 70 + next() * 25
    const radius = 20 + next() * 10
    const count = 12 + 2 * Math.floor(next() * 7)
    const long = Array.from({ length: count }, (_, i) => (i % 2 ? 60 + next() * 20 : 100 + next() * 40))
    return [
      line(rays(100, y, count, radius + 6, (i) => long[i], next() * (TAU / count)), 'gold', 0.38, 1),
      solid(circle(100, y, radius), 'attribute', 0.45),
      line(circle(100, y, radius + 3), 'gold', 0.6, 1),
      line(circle(100, y, radius + 14), 'gold', 0.18, 0.7),
    ]
  },
  // An eclipse: the attribute disc with a shadow sliding across it.
  dark: (next) => {
    const y = 80 + next() * 20
    const radius = 38 + next() * 12
    const shift = (next() < 0.5 ? -1 : 1) * (10 + next() * 8)
    return [
      line(circle(100, y, radius + 10), 'attribute', 0.25, 0.8),
      line(circle(100, y, radius + 22), 'attribute', 0.14, 0.7),
      solid(circle(100, y, radius), 'attribute', 0.5),
      solid(circle(100 + shift, y - shift * 0.3, radius * 0.94), 'shade', 0.9),
      line(circle(100, y, radius), 'gold', 0.35, 0.8),
    ]
  },
  // A halo of rings with fine rays.
  divine: (next) => {
    const y = 82 + next() * 12
    const count = 16 + 2 * Math.floor(next() * 7)
    return [
      line(rays(100, y, count, 70, () => 50 + next() * 20, next() * (TAU / count)), 'gold', 0.22, 0.8),
      solid(circle(100, y, 36), 'attribute', 0.22),
      line(circle(100, y, 38), 'gold', 0.55, 1.4),
      line(circle(100, y, 50), 'gold', 0.35, 1),
      line(circle(100, y, 62), 'gold', 0.2, 0.8),
    ]
  },
  // Traps: a diamond lattice inside a double square seal.
  seal: (next) => {
    const low = 28
    const high = 172
    const spacing = 14 + next() * 8
    let d = ''
    for (let c = 2 * low + spacing / 2; c < 2 * high; c += spacing) {
      const from = Math.max(low, c - high)
      const to = Math.min(high, c - low)
      if (to > from) d += `M ${round(from)} ${round(c - from)} L ${round(to)} ${round(c - to)} `
    }
    for (let c = low - high + spacing / 2; c < high - low; c += spacing) {
      const from = Math.max(low, low + c)
      const to = Math.min(high, high + c)
      if (to > from) d += `M ${round(from)} ${round(from - c)} L ${round(to)} ${round(to - c)} `
    }
    const diamond = polygonPath(42, 4, -Math.PI / 2)
    return [
      line(d.trim(), 'attribute', 0.4, 0.8),
      line(squarePath(low), 'gold', 0.55, 1.2),
      line(squarePath(low - 6), 'gold', 0.3, 0.8),
      solid(diamond, 'attribute', 0.18),
      line(diamond, 'gold', 0.5, 1),
    ]
  },
}

const ATTRIBUTE_SCENES = new Set<string>(['fire', 'water', 'wind', 'earth', 'light', 'dark', 'divine'])

function sceneFor(card: Pick<CardDefinition, 'type' | 'attribute'>): ArtScene {
  if (card.type.includes('Spell')) return 'rune'
  if (card.type.includes('Trap')) return 'seal'
  const attribute = card.attribute?.toLowerCase()
  return attribute && ATTRIBUTE_SCENES.has(attribute) ? (attribute as ArtScene) : 'rune'
}

function borderFor(card: Pick<CardDefinition, 'type' | 'level'>): ArtBorder {
  if (card.type.includes('Spell') || card.type.includes('Trap') || card.level === undefined || card.level <= 4) return 'plain'
  return card.level <= 6 ? 'corners' : 'double'
}

/** The same card always returns the same art; neighbouring IDs look unrelated. */
export function cardArt(card: Pick<CardDefinition, 'id' | 'type' | 'attribute' | 'level'>): CardArtSpec {
  const next = seededRandom(card.id)
  const scene = sceneFor(card)
  const strokes: ArtStroke[] = []
  // A scatter of faint stars behind every scene.
  for (let i = 0; i < 16; i++) {
    strokes.push(solid(circle(next() * 200, next() * 200, 0.6 + next() * 1.2), 'ivory', 0.15 + next() * 0.3))
  }
  strokes.push(...SCENES[scene](next))
  // Two soft shade steps keep the type figure in the middle readable over any scene.
  strokes.push(solid(circle(CENTER, CENTER, 46), 'shade', 0.22), solid(circle(CENTER, CENTER, 34), 'shade', 0.22))
  return { scene, border: borderFor(card), glow: { x: round(25 + next() * 50), y: round(20 + next() * 50) }, strokes }
}
