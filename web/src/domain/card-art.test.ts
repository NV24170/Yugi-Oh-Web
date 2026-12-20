import assert from 'node:assert/strict'
import test from 'node:test'
import { cardArt } from './card-art.ts'

test('card art is the same every time for one card id', () => {
  assert.deepEqual(cardArt(89631139), cardArt(89631139))
})

test('card art differs between cards, even for neighbouring ids', () => {
  const ids = Array.from({ length: 300 }, (_, index) => 46986414 + index)
  const drawn = new Set(ids.map((id) => JSON.stringify(cardArt(id))))
  assert.equal(drawn.size, ids.length)
})

test('card art paths hold only finite numbers and the glow stays inside the box', () => {
  for (let index = 1; index <= 200; index++) {
    const art = cardArt(index * 7919)
    assert.ok(art.strokes.length >= 20)
    assert.ok(art.glow.x >= 0 && art.glow.x <= 100 && art.glow.y >= 0 && art.glow.y <= 100)
    for (const stroke of art.strokes) {
      assert.doesNotMatch(stroke.d, /NaN|Infinity|undefined/)
      assert.ok(stroke.opacity > 0 && stroke.opacity <= 1)
    }
  }
})
