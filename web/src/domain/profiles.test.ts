import assert from 'node:assert/strict'
import test from 'node:test'
import {
  escapeLikePattern,
  isLeaderboardEntry,
  isValidUsername,
  pickProfileByUsername,
  toLeaderboardEntries,
} from './profiles.ts'

test('usernames follow the database rule', () => {
  assert.equal(isValidUsername('Duelist_01'), true)
  assert.equal(isValidUsername('ab'), false)
  assert.equal(isValidUsername('x'.repeat(25)), false)
  assert.equal(isValidUsername('has space'), false)
  assert.equal(isValidUsername('emoji🙂'), false)
})

test('LIKE patterns match underscores, percent signs and backslashes literally', () => {
  assert.equal(escapeLikePattern('Yugi_Muto'), 'Yugi\\_Muto')
  assert.equal(escapeLikePattern('100%'), '100\\%')
  assert.equal(escapeLikePattern('a\\b'), 'a\\\\b')
  assert.equal(escapeLikePattern('Plain'), 'Plain')
})

test('standings rows become ranked entries and malformed rows are skipped', () => {
  const entries = toLeaderboardEntries([
    { username: 'First', matches: 3, wins: 3, losses: 0, draws: 0, rating: 1048 },
    { username: 'Broken', matches: -1, wins: 0, losses: 0, draws: 0 },
    null,
    { username: 'Second', matches: 2, wins: 1, losses: 0, draws: 1, rating: 1018 },
  ])
  assert.deepEqual(entries, [
    { rank: 1, username: 'First', matches: 3, wins: 3, losses: 0, draws: 0, rating: 1048 },
    { rank: 2, username: 'Second', matches: 2, wins: 1, losses: 0, draws: 1, rating: 1018 },
  ])
  assert.ok(entries.every(isLeaderboardEntry))
})

test('server leaderboard entries without a rating stay valid', () => {
  assert.equal(isLeaderboardEntry({ rank: 1, username: 'A', matches: 1, wins: 1, losses: 0, draws: 0 }), true)
  assert.equal(isLeaderboardEntry({ rank: 0, username: 'A', matches: 1, wins: 1, losses: 0, draws: 0 }), false)
})

test('friend lookup prefers an exact-case match and ignores wildcard look-alikes', () => {
  const candidates = [
    { id: '1', username: 'yugi_muto' },
    { id: '2', username: 'Yugi_Muto' },
    { id: '3', username: 'YugiXMuto' },
  ]
  assert.equal(pickProfileByUsername(candidates, 'Yugi_Muto')?.id, '2')
  assert.equal(pickProfileByUsername(candidates, 'YUGI_MUTO')?.id, '1')
  assert.equal(pickProfileByUsername(candidates, 'Nobody'), null)
})
