import assert from 'node:assert/strict'
import test from 'node:test'
import type { CardDefinition } from './cards.ts'
import { createEmptyDeck } from './decks.ts'
import {
  advancePhase,
  attack,
  changeBattlePosition,
  createDuel,
  endTurn,
  normalSummon,
  playAiTurn,
  surrender,
  type DuelMonster,
  type DuelState,
} from './duel.ts'

const cards: CardDefinition[] = Array.from({ length: 16 }, (_, index) => ({
  id: index + 1,
  name: `Practice Monster ${index + 1}`,
  type: 'Normal Monster',
  description: 'A card used for rules-engine tests.',
  attack: index === 0 ? 2400 : index === 1 ? 1700 : 1000 + index * 50,
  defense: index === 2 ? 2000 : 900 + index * 40,
  level: index === 0 ? 7 : index === 1 ? 5 : 4,
  race: 'Warrior',
  attribute: 'EARTH',
}))

function makeDeck() {
  const deck = createEmptyDeck('Test deck')
  deck.main = [...cards.slice(0, 12).flatMap((card) => [card, card, card]), ...cards.slice(12, 16)]
  return deck
}

function makeMonster(
  definition: CardDefinition,
  uid: string,
  position: DuelMonster['position'] = 'attack',
): DuelMonster {
  return {
    uid,
    definition,
    position,
    summonedTurn: 0,
    attackedTurn: null,
    positionChangedTurn: null,
  }
}

function makeBattleState(
  attackerCard: CardDefinition,
  defenderCard: CardDefinition,
  defenderPosition: DuelMonster['position'],
): DuelState {
  const state = createDuel(makeDeck(), makeDeck(), () => 0.5)
  state.phase = 'battle'
  state.playerTurns[0] = 1
  state.players[0].monsters = [makeMonster(attackerCard, 'attacker')]
  state.players[1].monsters = [makeMonster(defenderCard, 'defender', defenderPosition)]
  return state
}

function advanceToMain2(state: DuelState): DuelState {
  let next = advancePhase(state)
  next = advancePhase(next)
  next = advancePhase(next)
  if (next.phase === 'battle') next = advancePhase(next)
  return next
}

function advanceToEnd(state: DuelState): DuelState {
  let next = state
  while (next.phase !== 'end') next = advancePhase(next)
  return next
}

test('a duel starts at 8000 LP with five-card hands and a TCG opening turn', () => {
  const state = createDuel(makeDeck(), makeDeck(), () => 0.5)
  assert.equal(state.players[0].lifePoints, 8000)
  assert.equal(state.players[1].lifePoints, 8000)
  assert.equal(state.players[0].hand.length, 5)
  assert.equal(state.players[1].hand.length, 5)
  assert.equal(state.players[0].deck.length, 35)
  assert.equal(state.phase, 'draw')
  assert.equal(state.currentPlayer, state.firstPlayer)
  assert.equal(state.firstPlayer, 0)
  assert.equal(state.playerTurns[0], 0)
})

test('turns advance through the End Phase before a turn can end', () => {
  const state = createDuel(makeDeck(), makeDeck(), () => 0.5)
  assert.throws(
    () => normalSummon(state, 0, state.players[0].hand[0].uid),
    /only legal in a Main Phase/,
  )
  const standby = advancePhase(state)
  assert.equal(standby.phase, 'standby')
  const main1 = advancePhase(standby)
  assert.equal(main1.phase, 'main1')
  assert.throws(() => endTurn(main1), /End your turn from the End Phase/)

  const main2 = advancePhase(main1)
  assert.equal(main2.phase, 'main2')
  assert.throws(() => endTurn(main2), /End your turn from the End Phase/)
  const end = advancePhase(main2)
  assert.equal(end.phase, 'end')
  assert.equal(endTurn(end).phase, 'draw')
})

test('face-up monsters may change position once per turn if they did not attack or summon this turn', () => {
  const state = createDuel(makeDeck(), makeDeck(), () => 0.5)
  state.phase = 'main1'
  state.turn = 2
  state.playerTurns[0] = 1
  state.players[0].monsters = [makeMonster(cards[0], 'position-test')]

  const changed = changeBattlePosition(state, 0, 'position-test')
  assert.equal(changed.players[0].monsters[0].position, 'defense')
  assert.equal(changed.players[0].monsters[0].positionChangedTurn, 2)
  assert.equal(state.players[0].monsters[0].position, 'attack')
  assert.throws(
    () => changeBattlePosition(changed, 0, 'position-test'),
    /only change battle position once per turn/,
  )

  state.players[0].monsters[0].summonedTurn = state.turn
  assert.throws(
    () => changeBattlePosition(state, 0, 'position-test'),
    /cannot change battle position on the turn it was Summoned/,
  )

  state.players[0].monsters[0].summonedTurn = 0
  state.players[0].monsters[0].attackedTurn = state.turn
  assert.throws(
    () => changeBattlePosition(state, 0, 'position-test'),
    /that attacked this turn cannot change battle position/,
  )
})

test('either player can surrender during any turn and awards victory to the other player', () => {
  const state = createDuel(makeDeck(), makeDeck(), () => 0.5)
  const ended = surrender(state, 1)
  assert.equal(ended.gameOver, true)
  assert.equal(ended.phase, 'finished')
  assert.equal(ended.winner, 0)
  assert.match(ended.logs[0], /surrenders/)
  assert.equal(state.gameOver, false)
  assert.throws(() => surrender(ended, 0), /duel has ended/)
})

test('the log speaks to the solo player as "You" and names the AI', () => {
  const state = createDuel(makeDeck(), makeDeck(), () => 0.5)
  const aiTurn = endTurn(advanceToEnd(state))
  assert.ok(aiTurn.logs.includes('You enter the End Phase.'))
  assert.ok(aiTurn.logs.includes("Training AI's turn begins."))
  assert.ok(aiTurn.logs.includes('Training AI draws a card.'))
  const playerTurn = endTurn(advanceToEnd(aiTurn))
  assert.ok(playerTurn.logs.includes('Your turn begins.'))
  assert.ok(playerTurn.logs.includes('You draw a card.'))
  assert.equal(surrender(state, 0).logs[0], 'You surrender.')
  assert.equal(surrender(state, 1).logs[0], 'Training AI surrenders.')
})

test('the first player is selected randomly and skips the opening Battle Phase', () => {
  const state = createDuel(makeDeck(), makeDeck(), () => 0.9)
  assert.equal(state.firstPlayer, 1)
  assert.equal(state.currentPlayer, 1)

  const next = advanceToMain2(state)
  assert.equal(next.phase, 'main2')
  assert.equal(next.players[0].hand.length, 5)
  assert.equal(next.players[1].hand.length, 5)

  const afterAiTurn = playAiTurn(state)
  assert.equal(afterAiTurn.currentPlayer, 0)
  assert.equal(afterAiTurn.turn, 2)
  assert.equal(afterAiTurn.players[0].hand.length, 6)
  assert.equal(afterAiTurn.logs.some((entry) => entry.includes('attacks')), false)
})

test('Normal Summoning a level 5 monster needs one Tribute and frees its zone', () => {
  const state = createDuel(makeDeck(), makeDeck(), () => 0.5)
  state.phase = 'main1'
  const highLevel = { ...cards[1], id: 100 }
  const handCard = { uid: 'high-level', definition: highLevel }
  state.players[0].hand = [handCard]
  state.players[0].monsters = Array.from({ length: 5 }, (_, index) =>
    makeMonster(cards[2], `tribute-${index}`),
  )

  assert.throws(() => normalSummon(state, 0, handCard.uid), /requires exactly 1 Tribute/)
  const next = normalSummon(state, 0, handCard.uid, ['tribute-0'])
  assert.equal(next.players[0].monsters.length, 5)
  assert.equal(next.players[0].graveyard.length, 1)
  assert.equal(next.players[0].monsters.at(-1)?.definition.name, highLevel.name)
  assert.equal(next.normalSummonUsed, true)
  assert.equal(state.players[0].graveyard.length, 0)
})

test('attack-position combat destroys the weaker monster and inflicts the ATK difference', () => {
  const state = makeBattleState(cards[0], cards[1], 'attack')
  const next = attack(state, 0, 'attacker', 'defender')
  assert.equal(next.players[1].monsters.length, 0)
  assert.equal(next.players[1].graveyard.length, 1)
  assert.equal(next.players[1].lifePoints, 7300)
  assert.equal(state.players[1].lifePoints, 8000)
})

test('a stronger attack against Defense Position destroys the monster without battle damage', () => {
  const attacker = { ...cards[0], attack: 2400 }
  const defender = { ...cards[2], defense: 2000 }
  const state = makeBattleState(attacker, defender, 'defense')
  const next = attack(state, 0, 'attacker', 'defender')
  assert.equal(next.players[1].monsters.length, 0)
  assert.equal(next.players[1].lifePoints, 8000)
})

test('a weaker attack against Defense Position inflicts damage but does not destroy either monster', () => {
  const attacker = { ...cards[2], attack: 1700 }
  const defender = { ...cards[1], defense: 2100 }
  const state = makeBattleState(attacker, defender, 'defense')
  const next = attack(state, 0, 'attacker', 'defender')
  assert.equal(next.players[0].lifePoints, 7600)
  assert.equal(next.players[0].monsters.length, 1)
  assert.equal(next.players[1].monsters.length, 1)
})

test('the first player skips the opening draw and the next player draws at turn start', () => {
  const state = createDuel(makeDeck(), makeDeck(), () => 0.5)
  const next = endTurn(advanceToEnd(state))
  assert.equal(next.currentPlayer, 1)
  assert.equal(next.turn, 2)
  assert.equal(next.players[1].hand.length, 6)
  assert.equal(next.players[1].deck.length, 34)
  assert.equal(next.phase, 'draw')
})

test('the first player cannot enter the Battle Phase on the opening turn', () => {
  const state = createDuel(makeDeck(), makeDeck(), () => 0.5)
  const next = advanceToMain2(state)
  assert.equal(next.phase, 'main2')
  assert.match(next.logs[0], /Main Phase 2/)
  assert.throws(() => attack(state, 0, 'not-on-field'), /Battle Phase/)

  const invalidBattleState = makeBattleState(cards[0], cards[1], 'attack')
  invalidBattleState.playerTurns[0] = 0
  assert.throws(
    () => attack(invalidBattleState, 0, 'attacker', 'defender'),
    /opening turn/,
  )
})

test('direct attacks are blocked while an opponent monster remains', () => {
  const state = makeBattleState(cards[0], cards[1], 'attack')
  assert.throws(() => attack(state, 0, 'attacker'), /only legal while your opponent controls no monsters/)
})

test('direct battle damage ends the duel and awards the winner', () => {
  const state = createDuel(makeDeck(), makeDeck(), () => 0.5)
  state.phase = 'battle'
  state.playerTurns[0] = 1
  state.players[0].monsters = [makeMonster(cards[0], 'attacker')]
  state.players[1].lifePoints = 100
  const next = attack(state, 0, 'attacker')
  assert.equal(next.gameOver, true)
  assert.equal(next.phase, 'finished')
  assert.equal(next.winner, 0)
  assert.equal(next.players[1].lifePoints, 0)
})

test('the AI takes a legal turn and returns control to the player', () => {
  const started = createDuel(makeDeck(), makeDeck(), () => 0.5)
  const aiTurn = endTurn(advanceToEnd(started))
  const afterAi = playAiTurn(aiTurn)
  assert.equal(afterAi.currentPlayer, 0)
  assert.equal(afterAi.turn, 3)
  assert.equal(afterAi.players[0].hand.length, 6)
  assert.equal(afterAi.players[1].monsters.length, 1)
})

test('the tactical AI Sets a high-Defense monster when it can withstand the opponent', () => {
  const state = createDuel(makeDeck(), makeDeck(), () => 0.5)
  state.currentPlayer = 1
  state.firstPlayer = 0
  state.turn = 2
  state.playerTurns = [1, 0]
  state.players[0].monsters = [
    makeMonster({ ...cards[4], id: 104, attack: 2000 }, 'threat'),
  ]
  state.players[1].hand = [
    { uid: 'attacker', definition: { ...cards[5], id: 105, attack: 1800, defense: 1200 } },
    { uid: 'defender', definition: { ...cards[6], id: 106, attack: 1200, defense: 2400 } },
  ]

  const beginner = playAiTurn(state, 'beginner')
  const advanced = playAiTurn(state, 'advanced')
  assert.equal(beginner.players[1].monsters[0].uid, 'attacker')
  assert.equal(beginner.players[1].monsters[0].position, 'attack')
  assert.equal(advanced.players[1].monsters[0].uid, 'defender')
  assert.equal(advanced.players[1].monsters[0].position, 'set')
})

test('advanced AI avoids attacking an unknown face-down monster without a safe target', () => {
  const state = createDuel(makeDeck(), makeDeck(), () => 0.5)
  state.currentPlayer = 1
  state.firstPlayer = 0
  state.turn = 2
  state.playerTurns = [1, 1]
  state.players[1].hand = []
  state.players[1].monsters = [makeMonster(cards[0], 'ai-attacker')]
  state.players[0].monsters = [
    makeMonster({ ...cards[1], id: 107, defense: 2400 }, 'hidden-defender', 'set'),
  ]

  const beginner = playAiTurn(state, 'intermediate')
  const advanced = playAiTurn(state, 'advanced')
  assert.ok(beginner.logs.some((entry) => entry.includes('attacks')))
  assert.equal(advanced.logs.some((entry) => entry.includes('attacks')), false)
  assert.equal(advanced.players[0].monsters[0].position, 'set')
})

test('tactical AI changes a vulnerable attacker to Defense Position when it can survive', () => {
  const state = createDuel(makeDeck(), makeDeck(), () => 0.5)
  state.currentPlayer = 1
  state.firstPlayer = 0
  state.turn = 2
  state.playerTurns = [1, 0]
  state.players[1].hand = []
  state.players[1].monsters = [
    makeMonster({ ...cards[5], id: 108, attack: 1500, defense: 2300 }, 'ai-defender'),
  ]
  state.players[0].monsters = [
    makeMonster({ ...cards[6], id: 109, attack: 2000 }, 'visible-threat'),
  ]

  const beginner = playAiTurn(state, 'beginner')
  const advanced = playAiTurn(state, 'advanced')

  assert.equal(beginner.players[1].monsters[0].position, 'attack')
  assert.equal(advanced.players[1].monsters[0].position, 'defense')
  assert.ok(advanced.logs.some((entry) => entry.includes('changes to Defense Position')))
})

test('advanced AI clears a blocker with its weakest attacker and keeps the strongest for direct damage', () => {
  const state = createDuel(makeDeck(), makeDeck(), () => 0.5)
  state.currentPlayer = 1
  state.firstPlayer = 0
  state.turn = 2
  state.playerTurns = [1, 1]
  state.players[1].hand = []
  state.players[1].monsters = [
    makeMonster({ ...cards[3], id: 110, attack: 3000 }, 'ai-heavy'),
    makeMonster({ ...cards[4], id: 111, attack: 1500 }, 'ai-light'),
  ]
  state.players[0].lifePoints = 2500
  state.players[0].monsters = [
    makeMonster({ ...cards[5], id: 112, defense: 1000 }, 'wall', 'defense'),
  ]

  // Destroying a Defense Position monster deals no damage, so the order decides lethal.
  const intermediate = playAiTurn(state, 'intermediate')
  const advanced = playAiTurn(state, 'advanced')
  assert.equal(intermediate.gameOver, false)
  assert.equal(intermediate.players[0].lifePoints, 1000)
  assert.equal(advanced.winner, 1)
})

/** A small seeded generator so every simulated duel is reproducible. */
function seededRandom(seed: number): () => number {
  let value = seed
  return () => {
    value = (value * 1664525 + 1013904223) % 4294967296
    return value / 4294967296
  }
}

/** The human side: summon the first level 1-4 monster in hand, then end the turn. */
function playScriptedTurn(original: DuelState): DuelState {
  let state = original
  while (state.phase !== 'main1') state = advancePhase(state)
  const summonable = state.players[0].hand.find((card) => (card.definition.level ?? 0) <= 4)
  if (summonable && state.players[0].monsters.length < 5) state = normalSummon(state, 0, summonable.uid)
  return endTurn(advanceToEnd(state))
}

test('simulated duels against every AI level finish without losing or duplicating cards', () => {
  for (const difficulty of ['beginner', 'intermediate', 'advanced'] as const) {
    for (const seed of [1, 7, 42]) {
      let state = createDuel(makeDeck(), makeDeck(), seededRandom(seed))
      for (let turn = 0; turn < 200 && !state.gameOver; turn += 1) {
        state = state.currentPlayer === 1 ? playAiTurn(state, difficulty) : playScriptedTurn(state)
        for (const player of state.players) {
          const total = player.deck.length + player.hand.length +
            player.monsters.length + player.graveyard.length
          assert.equal(total, 40, `${difficulty} seed ${seed}: ${player.name} still owns 40 cards`)
          assert.ok(player.monsters.length <= 5)
        }
      }
      assert.equal(state.gameOver, true, `${difficulty} seed ${seed} reaches a result`)
    }
  }
})
