import { isNormalMonster, type CardDefinition } from './cards.ts'
import { getDuelSupportIssues, validateDeck, type Deck } from './decks.ts'

export type PlayerId = 0 | 1
export type DuelPhase = 'draw' | 'standby' | 'main1' | 'battle' | 'main2' | 'end' | 'finished'
export type MonsterPosition = 'attack' | 'defense' | 'set'
export type AiDifficulty = 'beginner' | 'intermediate' | 'advanced'

export interface DuelCard {
  uid: string
  definition: CardDefinition
}

export interface DuelMonster extends DuelCard {
  position: MonsterPosition
  summonedTurn: number
  attackedTurn: number | null
  positionChangedTurn: number | null
}

export interface DuelPlayer {
  id: PlayerId
  name: string
  lifePoints: number
  deck: DuelCard[]
  hand: DuelCard[]
  monsters: DuelMonster[]
  graveyard: DuelCard[]
}

export interface DuelState {
  players: [DuelPlayer, DuelPlayer]
  currentPlayer: PlayerId
  firstPlayer: PlayerId
  playerTurns: [number, number]
  turn: number
  phase: DuelPhase
  normalSummonUsed: boolean
  gameOver: boolean
  winner: PlayerId | null
  logs: string[]
}

const STARTING_LIFE_POINTS = 8000
const INITIAL_HAND_SIZE = 5
const MAX_MONSTER_ZONES = 5

function assertDuelDeck(deck: Deck): void {
  const deckIssues = validateDeck(deck)
  const supportIssues = getDuelSupportIssues(deck)
  if (deckIssues.length > 0) throw new Error(deckIssues.join(' '))
  if (supportIssues.length > 0) throw new Error(supportIssues.join(' '))
  if (!deck.main.every(isNormalMonster)) {
    throw new Error('This duel mode supports Normal Monsters only.')
  }
}

function shuffle<T>(cards: T[], random: () => number): T[] {
  const shuffled = [...cards]
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1))
    ;[shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]]
  }
  return shuffled
}

function makePlayer(
  id: PlayerId,
  name: string,
  deck: Deck,
  random: () => number,
): DuelPlayer {
  const cards = deck.main.map((definition, index) => ({
    uid: `p${id}-card-${index}`,
    definition,
  }))
  return {
    id,
    name,
    lifePoints: STARTING_LIFE_POINTS,
    deck: shuffle(cards, random),
    hand: [],
    monsters: [],
    graveyard: [],
  }
}

/** Solo duels call the human player "You", which takes the plain verb ("You draw", not "You draws"). */
const YOU = 'You'

function says(name: string, thirdPerson: string, secondPerson: string): string {
  return `${name} ${name === YOU ? secondPerson : thirdPerson}`
}

function log(state: DuelState, message: string): void {
  state.logs = [message, ...state.logs].slice(0, 60)
}

function copyState(state: DuelState): DuelState {
  return structuredClone(state)
}

function assertActive(state: DuelState, playerId: PlayerId): void {
  if (state.gameOver) throw new Error('This duel has ended.')
  if (state.currentPlayer !== playerId) throw new Error('It is not your turn.')
}

function assertMainPhase(state: DuelState, playerId: PlayerId): void {
  assertActive(state, playerId)
  if (state.phase !== 'main1' && state.phase !== 'main2') {
    throw new Error('This action is only legal in a Main Phase.')
  }
}

function tributeCount(card: CardDefinition): number {
  const level = card.level ?? 0
  if (level >= 7) return 2
  if (level >= 5) return 1
  return 0
}

function drawOne(state: DuelState, playerId: PlayerId): void {
  const player = state.players[playerId]
  const card = player.deck.pop()
  if (!card) {
    state.gameOver = true
    state.phase = 'finished'
    state.winner = playerId === 0 ? 1 : 0
    log(state, says(player.name, 'could not draw and loses the duel.', 'could not draw and lose the duel.'))
    return
  }
  player.hand.push(card)
  log(state, says(player.name, 'draws a card.', 'draw a card.'))
}

export function createDuel(
  playerDeck: Deck,
  opponentDeck: Deck,
  random: () => number = Math.random,
): DuelState {
  assertDuelDeck(playerDeck)
  assertDuelDeck(opponentDeck)
  const players: [DuelPlayer, DuelPlayer] = [
    makePlayer(0, YOU, playerDeck, random),
    makePlayer(1, 'Training AI', opponentDeck, random),
  ]

  for (const player of players) {
    player.hand = player.deck.splice(-INITIAL_HAND_SIZE)
  }

  const firstPlayer: PlayerId = random() <= 0.5 ? 0 : 1
  return {
    players,
    currentPlayer: firstPlayer,
    firstPlayer,
    playerTurns: [0, 0],
    turn: 1,
    phase: 'draw',
    normalSummonUsed: false,
    gameOver: false,
    winner: null,
    logs: ['Duel started. Both players begin with 8000 LP and five cards.'],
  }
}

function summonMonster(
  original: DuelState,
  playerId: PlayerId,
  cardUid: string,
  tributeUids: string[],
  position: MonsterPosition,
): DuelState {
  const state = copyState(original)
  assertMainPhase(state, playerId)
  if (state.normalSummonUsed) throw new Error('You have already Normal Summoned this turn.')

  const player = state.players[playerId]
  const cardIndex = player.hand.findIndex((card) => card.uid === cardUid)
  if (cardIndex < 0) throw new Error('That card is not in your hand.')
  const card = player.hand[cardIndex]
  if (!isNormalMonster(card.definition)) {
    throw new Error('This duel mode supports Normal Monsters only.')
  }

  const requiredTributes = tributeCount(card.definition)
  if (tributeUids.length !== requiredTributes) {
    throw new Error(
      requiredTributes === 0
        ? 'This monster does not require a Tribute.'
        : `This monster requires exactly ${requiredTributes} Tribute(s).`,
    )
  }
  if (new Set(tributeUids).size !== tributeUids.length) {
    throw new Error('A monster cannot be Tributed more than once.')
  }
  if (tributeUids.some((uid) => !player.monsters.some((monster) => monster.uid === uid))) {
    throw new Error('Choose your own monsters as Tributes.')
  }
  if (player.monsters.length - requiredTributes >= MAX_MONSTER_ZONES) {
    throw new Error('There is no open Monster Zone after Tributing.')
  }

  for (const uid of tributeUids) {
    const tributeIndex = player.monsters.findIndex((monster) => monster.uid === uid)
    const [tribute] = player.monsters.splice(tributeIndex, 1)
    player.graveyard.push(tribute)
    log(state, `${tribute.definition.name} is Tributed.`)
  }

  player.hand.splice(cardIndex, 1)
  player.monsters.push({
    ...card,
    position,
    summonedTurn: state.turn,
    attackedTurn: null,
    positionChangedTurn: null,
  })
  state.normalSummonUsed = true
  log(
    state,
    position === 'set'
      ? says(player.name, 'Sets a monster in Defense Position.', 'Set a monster in Defense Position.')
      : says(player.name, `Normal Summons ${card.definition.name}.`, `Normal Summon ${card.definition.name}.`),
  )
  return state
}

export function normalSummon(
  state: DuelState,
  playerId: PlayerId,
  cardUid: string,
  tributeUids: string[] = [],
): DuelState {
  return summonMonster(state, playerId, cardUid, tributeUids, 'attack')
}

export function setMonster(
  state: DuelState,
  playerId: PlayerId,
  cardUid: string,
  tributeUids: string[] = [],
): DuelState {
  return summonMonster(state, playerId, cardUid, tributeUids, 'set')
}

export function flipSummon(
  original: DuelState,
  playerId: PlayerId,
  monsterUid: string,
): DuelState {
  const state = copyState(original)
  assertMainPhase(state, playerId)
  const monster = state.players[playerId].monsters.find((card) => card.uid === monsterUid)
  if (!monster || monster.position !== 'set') {
    throw new Error('Choose one of your face-down Defense Position monsters.')
  }
  if (monster.summonedTurn === state.turn) {
    throw new Error('A monster cannot be Flip Summoned on the turn it was Set.')
  }
  monster.position = 'attack'
  log(state, `${monster.definition.name} is Flip Summoned.`)
  return state
}

export function changeBattlePosition(
  original: DuelState,
  playerId: PlayerId,
  monsterUid: string,
): DuelState {
  const state = copyState(original)
  assertMainPhase(state, playerId)
  const monster = state.players[playerId].monsters.find((card) => card.uid === monsterUid)
  if (!monster || monster.position === 'set') {
    throw new Error('Choose one of your face-up monsters.')
  }
  if (monster.summonedTurn === state.turn) {
    throw new Error('A monster cannot change battle position on the turn it was Summoned.')
  }
  if (monster.attackedTurn === state.turn) {
    throw new Error('A monster that attacked this turn cannot change battle position.')
  }
  if (monster.positionChangedTurn === state.turn) {
    throw new Error('A monster can only change battle position once per turn.')
  }

  monster.position = monster.position === 'attack' ? 'defense' : 'attack'
  monster.positionChangedTurn = state.turn
  log(state, `${monster.definition.name} changes to ${monster.position === 'attack' ? 'Attack' : 'Defense'} Position.`)
  return state
}

export function surrender(original: DuelState, playerId: PlayerId): DuelState {
  const state = copyState(original)
  if (state.gameOver) throw new Error('This duel has ended.')
  state.gameOver = true
  state.phase = 'finished'
  state.winner = playerId === 0 ? 1 : 0
  log(state, says(state.players[playerId].name, 'surrenders.', 'surrender.'))
  return state
}

export function advancePhase(original: DuelState): DuelState {
  const state = copyState(original)
  assertActive(state, state.currentPlayer)
  if (state.phase === 'draw') {
    state.phase = 'standby'
  } else if (state.phase === 'standby') {
    state.phase = 'main1'
  } else if (state.phase === 'main1') {
    const firstTurn = state.currentPlayer === state.firstPlayer &&
      state.playerTurns[state.currentPlayer] === 0
    state.phase = firstTurn ? 'main2' : 'battle'
  } else if (state.phase === 'battle') {
    state.phase = 'main2'
  } else if (state.phase === 'main2') {
    state.phase = 'end'
  } else {
    throw new Error('There is no next phase. End your turn from the End Phase.')
  }
  const phaseName: Record<DuelPhase, string> = {
    draw: 'the Draw Phase',
    standby: 'the Standby Phase',
    main1: 'Main Phase 1',
    battle: 'the Battle Phase',
    main2: 'Main Phase 2',
    end: 'the End Phase',
    finished: 'the end of the Duel',
  }
  log(state, says(state.players[state.currentPlayer].name, `enters ${phaseName[state.phase]}.`, `enter ${phaseName[state.phase]}.`))
  return state
}

function removeMonsterToGraveyard(
  state: DuelState,
  playerId: PlayerId,
  monsterUid: string,
): void {
  const player = state.players[playerId]
  const index = player.monsters.findIndex((monster) => monster.uid === monsterUid)
  if (index < 0) return
  const [monster] = player.monsters.splice(index, 1)
  player.graveyard.push(monster)
  log(state, `${monster.definition.name} is destroyed and sent to the Graveyard.`)
}

function applyBattleDamage(state: DuelState, playerId: PlayerId, damage: number): void {
  if (damage <= 0) return
  const player = state.players[playerId]
  player.lifePoints = Math.max(0, player.lifePoints - damage)
  log(state, says(player.name, `takes ${damage.toLocaleString()} battle damage.`, `take ${damage.toLocaleString()} battle damage.`))
  if (player.lifePoints === 0) {
    const opposingPlayer = playerId === 0 ? 1 : 0
    const opposingLifePoints = state.players[opposingPlayer].lifePoints
    state.gameOver = true
    state.phase = 'finished'
    state.winner = opposingLifePoints === 0 ? null : opposingPlayer
    log(state, state.winner === null ? 'The duel ends in a draw.' : says(state.players[opposingPlayer].name, 'wins the duel.', 'win the duel.'))
  }
}

export function attack(
  original: DuelState,
  playerId: PlayerId,
  attackerUid: string,
  targetUid?: string,
): DuelState {
  const state = copyState(original)
  assertActive(state, playerId)
  if (state.phase !== 'battle') throw new Error('Attacks can only be declared in the Battle Phase.')
  if (
    playerId === state.firstPlayer &&
    state.playerTurns[playerId] === 0
  ) {
    throw new Error('The first player cannot attack during the opening turn.')
  }

  const attacker = state.players[playerId].monsters.find((card) => card.uid === attackerUid)
  if (!attacker || attacker.position !== 'attack') {
    throw new Error('Choose one of your face-up Attack Position monsters.')
  }
  if (attacker.attackedTurn === state.turn) {
    throw new Error('That monster has already attacked this turn.')
  }

  const defendingPlayerId = playerId === 0 ? 1 : 0
  const defendingPlayer = state.players[defendingPlayerId]
  if (targetUid === undefined) {
    if (defendingPlayer.monsters.length > 0) {
      throw new Error('Direct attacks are only legal while your opponent controls no monsters.')
    }
    attacker.attackedTurn = state.turn
    log(state, `${attacker.definition.name} attacks directly.`)
    applyBattleDamage(state, defendingPlayerId, attacker.definition.attack ?? 0)
    return state
  }

  const defender = defendingPlayer.monsters.find((card) => card.uid === targetUid)
  if (!defender) throw new Error('Choose a monster your opponent controls.')
  attacker.attackedTurn = state.turn
  const attackPoints = attacker.definition.attack ?? 0
  const defensePoints = defender.position === 'attack'
    ? defender.definition.attack ?? 0
    : defender.definition.defense ?? 0

  if (defender.position === 'set') {
    defender.position = 'defense'
    log(state, `${defender.definition.name} is revealed in Defense Position.`)
  }
  log(state, `${attacker.definition.name} attacks ${defender.definition.name}.`)

  if (defender.position === 'attack') {
    if (attackPoints > defensePoints) {
      removeMonsterToGraveyard(state, defendingPlayerId, defender.uid)
      applyBattleDamage(state, defendingPlayerId, attackPoints - defensePoints)
    } else if (attackPoints < defensePoints) {
      removeMonsterToGraveyard(state, playerId, attacker.uid)
      applyBattleDamage(state, playerId, defensePoints - attackPoints)
    } else {
      removeMonsterToGraveyard(state, playerId, attacker.uid)
      removeMonsterToGraveyard(state, defendingPlayerId, defender.uid)
    }
  } else if (attackPoints > defensePoints) {
    removeMonsterToGraveyard(state, defendingPlayerId, defender.uid)
  } else if (attackPoints < defensePoints) {
    applyBattleDamage(state, playerId, defensePoints - attackPoints)
  }
  return state
}

export function endTurn(original: DuelState): DuelState {
  const state = copyState(original)
  assertActive(state, state.currentPlayer)
  if (state.phase !== 'end') {
    throw new Error('End your turn from the End Phase.')
  }
  state.playerTurns[state.currentPlayer] += 1
  state.currentPlayer = state.currentPlayer === 0 ? 1 : 0
  state.turn += 1
  state.phase = 'draw'
  state.normalSummonUsed = false
  const turnOwner = state.players[state.currentPlayer].name
  log(state, `${turnOwner === YOU ? 'Your' : `${turnOwner}'s`} turn begins.`)
  drawOne(state, state.currentPlayer)
  return state
}

function aiSummonCandidates(state: DuelState): DuelCard[] {
  const ai = state.players[1]
  return ai.hand.filter((card) => {
    if (!isNormalMonster(card.definition)) return false
    const required = tributeCount(card.definition)
    return ai.monsters.length >= required &&
      ai.monsters.length - required < MAX_MONSTER_ZONES
  })
}

function chooseAiTributes(state: DuelState, required: number): string[] {
  return [...state.players[1].monsters]
    .sort((a, b) => (a.definition.attack ?? 0) - (b.definition.attack ?? 0))
    .slice(0, required)
    .map((monster) => monster.uid)
}

function chooseAiSummon(
  state: DuelState,
  difficulty: AiDifficulty,
  candidates: DuelCard[],
): DuelCard | undefined {
  if (difficulty === 'beginner') return candidates[0]

  const strongestVisibleThreat = Math.max(
    0,
    ...state.players[0].monsters
      .filter((monster) => monster.position === 'attack')
      .map((monster) => monster.definition.attack ?? 0),
  )

  return [...candidates].sort((a, b) => {
    const attackA = a.definition.attack ?? 0
    const attackB = b.definition.attack ?? 0
    if (difficulty === 'advanced') {
      const scoreA = attackA + (attackA > strongestVisibleThreat ? 1000 : 0) -
        tributeCount(a.definition) * 300
      const scoreB = attackB + (attackB > strongestVisibleThreat ? 1000 : 0) -
        tributeCount(b.definition) * 300
      if (scoreA !== scoreB) return scoreB - scoreA
    }
    return attackB - attackA
  })[0]
}

function chooseAiBattleTarget(
  attacker: DuelMonster,
  opponents: DuelMonster[],
  difficulty: AiDifficulty,
): DuelMonster | undefined {
  const attackPoints = attacker.definition.attack ?? 0
  const safeTargets = opponents.filter((monster) => {
    if (monster.position === 'set') return false
    const targetPoints = monster.position === 'attack'
      ? monster.definition.attack ?? 0
      : monster.definition.defense ?? 0
    return attackPoints > targetPoints
  })

  if (safeTargets.length > 0) {
    return safeTargets.sort((a, b) => {
      if (difficulty === 'advanced') {
        const valueA = (a.definition.attack ?? 0) + (a.definition.defense ?? 0)
        const valueB = (b.definition.attack ?? 0) + (b.definition.defense ?? 0)
        return valueB - valueA
      }
      const pointsA = a.position === 'attack'
        ? a.definition.attack ?? 0
        : a.definition.defense ?? 0
      const pointsB = b.position === 'attack'
        ? b.definition.attack ?? 0
        : b.definition.defense ?? 0
      return difficulty === 'beginner' ? 0 : pointsA - pointsB
    })[0]
  }

  if (difficulty !== 'advanced') return opponents.find((monster) => monster.position === 'set')
  return undefined
}

function adjustAiBattlePositions(
  original: DuelState,
  difficulty: AiDifficulty,
): DuelState {
  if (difficulty === 'beginner') return original
  const strongestThreat = Math.max(
    0,
    ...original.players[0].monsters
      .filter((monster) => monster.position === 'attack')
      .map((monster) => monster.definition.attack ?? 0),
  )
  if (strongestThreat === 0) return original

  let state = original
  for (const monster of [...state.players[1].monsters]) {
    if (
      monster.position !== 'attack' ||
      monster.summonedTurn === state.turn ||
      monster.attackedTurn === state.turn ||
      monster.positionChangedTurn === state.turn ||
      (monster.definition.attack ?? 0) >= strongestThreat ||
      (monster.definition.defense ?? 0) <= strongestThreat
    ) {
      continue
    }
    state = changeBattlePosition(state, 1, monster.uid)
  }
  return state
}

export function playAiTurn(
  original: DuelState,
  difficulty: AiDifficulty = 'intermediate',
): DuelState {
  if (original.currentPlayer !== 1) throw new Error('The AI cannot act during your turn.')
  if (original.gameOver) throw new Error('This duel has ended.')

  let state = copyState(original)
  if (state.phase === 'draw') state = advancePhase(state)
  if (state.phase === 'standby') state = advancePhase(state)
  if (state.phase !== 'main1') {
    throw new Error('The AI turn must begin before Main Phase 1.')
  }
  const candidates = aiSummonCandidates(state)
  const candidate = chooseAiSummon(state, difficulty, candidates)

  if (candidate) {
    const strongestVisibleThreat = Math.max(
      0,
      ...state.players[0].monsters
        .filter((monster) => monster.position === 'attack')
        .map((monster) => monster.definition.attack ?? 0),
    )
    const bestDefender = candidates
      .filter((card) => (card.definition.defense ?? 0) >= strongestVisibleThreat)
      .sort((a, b) => (b.definition.defense ?? 0) - (a.definition.defense ?? 0))[0]
    const shouldSet = difficulty !== 'beginner' &&
      strongestVisibleThreat > 0 &&
      (candidate.definition.attack ?? 0) <= strongestVisibleThreat &&
      bestDefender !== undefined &&
      (difficulty !== 'advanced' || (bestDefender.definition.defense ?? 0) > strongestVisibleThreat)
    const selected = shouldSet ? bestDefender : candidate
    const tributes = chooseAiTributes(state, tributeCount(selected.definition))
    state = shouldSet
      ? setMonster(state, 1, selected.uid, tributes)
      : normalSummon(state, 1, selected.uid, tributes)
  }

  state = adjustAiBattlePositions(state, difficulty)

  const mayBattle = state.playerTurns[1] > 0 || state.firstPlayer !== 1
  if (mayBattle) {
    state = advancePhase(state)
    // Advanced AI attacks weakest first: a weak attacker clears a blocker (destroying a
    // Defense Position monster deals no damage) and the strongest is left for direct damage.
    const order = difficulty === 'advanced' ? 1 : -1
    const attackers = [...state.players[1].monsters]
      .filter((monster) => monster.position === 'attack')
      .sort((a, b) => order * ((a.definition.attack ?? 0) - (b.definition.attack ?? 0)))

    for (const attacker of attackers) {
      if (state.gameOver) break
      const currentAttacker = state.players[1].monsters.find((card) => card.uid === attacker.uid)
      if (!currentAttacker || currentAttacker.position !== 'attack') continue
      const opponents = state.players[0].monsters
      const target = chooseAiBattleTarget(currentAttacker, opponents, difficulty)
      if (!target && opponents.length > 0) continue
      state = attack(state, 1, attacker.uid, target?.uid)
    }
  }

  if (!state.gameOver && state.phase === 'main1') state = advancePhase(state)
  if (!state.gameOver && state.phase === 'battle') state = advancePhase(state)
  if (!state.gameOver && state.phase === 'main2') state = advancePhase(state)
  if (!state.gameOver) state = endTurn(state)
  return state
}
