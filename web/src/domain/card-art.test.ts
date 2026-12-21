import assert from 'node:assert/strict'
import test from 'node:test'
import { cardArt } from './card-art.ts'
import type { CardDefinition } from './cards.ts'

type ArtCard = Pick<CardDefinition, 'id' | 'type' | 'attribute' | 'level'>

const card = (overrides: Partial<ArtCard> = {}): ArtCard => ({
  id: 1,
  type: 'Normal Monster',
  attribute: 'FIRE',
  level: 4,
  ...overrides,
})

const spell = (overrides: Partial<ArtCard> = {}) => card({ type: 'Spell Card', attribute: undefined, level: undefined, ...overrides })
const trap = (overrides: Partial<ArtCard> = {}) => card({ type: 'Trap Card', attribute: undefined, level: undefined, ...overrides })

test('card art is the same every time for one card', () => {
  assert.deepEqual(cardArt(card({ id: 89631139 })), cardArt(card({ id: 89631139 })))
})

test('card art differs between neighbouring cards of one attribute', () => {
  const drawn = new Set(Array.from({ length: 300 }, (_, index) => JSON.stringify(cardArt(card({ id: 46986414 + index })))))
  assert.equal(drawn.size, 300)
})

test('the attribute picks the scene', () => {
  const scenes = { FIRE: 'fire', WATER: 'water', WIND: 'wind', EARTH: 'earth', LIGHT: 'light', DARK: 'dark', DIVINE: 'divine' }
  for (const [attribute, scene] of Object.entries(scenes)) {
    assert.equal(cardArt(card({ attribute })).scene, scene, attribute)
  }
  assert.equal(cardArt(spell()).scene, 'rune')
  assert.equal(cardArt(trap()).scene, 'seal')
  assert.equal(cardArt(card({ attribute: undefined })).scene, 'rune')
  assert.equal(cardArt(card({ attribute: 'LAUGH' })).scene, 'rune')
})

test('the level picks the border', () => {
  const expected: [number | undefined, string][] = [
    [1, 'plain'], [4, 'plain'], [5, 'corners'], [6, 'corners'], [7, 'double'], [12, 'double'],
    [undefined, 'plain'], [0, 'plain'], [13, 'double'],
  ]
  for (const [level, border] of expected) {
    assert.equal(cardArt(card({ level })).border, border, `level ${level}`)
  }
  assert.equal(cardArt(spell({ level: 9 })).border, 'plain')
})

test('every scene draws finite paths inside the box', () => {
  const kinds = [
    ...['FIRE', 'WATER', 'WIND', 'EARTH', 'LIGHT', 'DARK', 'DIVINE', undefined].map((attribute) => (id: number) => card({ id, attribute, level: (id % 12) + 1 })),
    (id: number) => spell({ id }),
    (id: number) => trap({ id }),
  ]
  for (const make of kinds) {
    for (let index = 1; index <= 40; index++) {
      const art = cardArt(make(index * 7919))
      assert.ok(art.strokes.length >= 12, `${art.scene} has ${art.strokes.length} strokes`)
      assert.ok(art.glow.x >= 0 && art.glow.x <= 100 && art.glow.y >= 0 && art.glow.y <= 100)
      for (const stroke of art.strokes) {
        assert.doesNotMatch(stroke.d, /NaN|Infinity|undefined/, art.scene)
        assert.ok(stroke.opacity > 0 && stroke.opacity <= 1, `${art.scene} opacity ${stroke.opacity}`)
      }
    }
  }
})
