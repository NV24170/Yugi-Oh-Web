import type { CardDefinition } from './cards.ts'
import type { DuelCard, DuelMonster, DuelPlayer, DuelState } from './duel.ts'

export type ReplayMode = 'solo' | 'online'

export interface DuelReplay {
  id: string
  mode: ReplayMode
  deckName: string
  opponent: string
  completedAt: number
  states: DuelState[]
}

interface CompactCard {
  uid: string
  definitionIndex: number
}

interface CompactMonster extends CompactCard {
  position: DuelMonster['position']
  summonedTurn: number
  attackedTurn: number | null
  positionChangedTurn: number | null
}

interface CompactPlayer extends Omit<DuelPlayer, 'deck' | 'hand' | 'monsters' | 'graveyard'> {
  deck: CompactCard[]
  hand: CompactCard[]
  monsters: CompactMonster[]
  graveyard: CompactCard[]
}

interface CompactState extends Omit<DuelState, 'players' | 'logs'> {
  players: [CompactPlayer, CompactPlayer]
  logs: number[]
}

interface StoredReplay extends Omit<DuelReplay, 'states'> {
  definitions: CardDefinition[]
  logText: string[]
  states: CompactState[]
}

const STORAGE_KEY = 'aegis.duel-replays.v1'
const MAX_REPLAYS = 5
const MAX_REPLAY_STATES = 100

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value)
}

function isMonsterPosition(value: unknown): value is DuelMonster['position'] {
  return value === 'attack' || value === 'defense' || value === 'set'
}

function isCardDefinition(value: unknown): value is CardDefinition {
  if (!isRecord(value)) return false
  return isSafeInteger(value.id) &&
    typeof value.name === 'string' &&
    typeof value.type === 'string' &&
    typeof value.description === 'string' &&
    (value.attack === undefined || (typeof value.attack === 'number' && Number.isFinite(value.attack))) &&
    (value.defense === undefined || (typeof value.defense === 'number' && Number.isFinite(value.defense))) &&
    (value.level === undefined || (typeof value.level === 'number' && Number.isFinite(value.level))) &&
    (value.race === undefined || typeof value.race === 'string') &&
    (value.attribute === undefined || typeof value.attribute === 'string') &&
    (value.archetype === undefined || typeof value.archetype === 'string') &&
    (value.tcgBanStatus === undefined ||
      value.tcgBanStatus === 'Forbidden' ||
      value.tcgBanStatus === 'Limited' ||
      value.tcgBanStatus === 'Semi-Limited')
}

function compactStates(states: DuelState[]): DuelState[] {
  if (states.length <= MAX_REPLAY_STATES) return states
  return Array.from({ length: MAX_REPLAY_STATES }, (_, index) => {
    const sourceIndex = Math.round(
      index * (states.length - 1) / (MAX_REPLAY_STATES - 1),
    )
    return states[sourceIndex]
  })
}

export function appendReplayState(states: DuelState[], state: DuelState): DuelState[] {
  if (states.at(-1) === state) return states
  const updated = [...states, state]
  return updated.length <= MAX_REPLAY_STATES
    ? updated
    : compactStates(updated)
}

function compactReplay(replay: DuelReplay): StoredReplay {
  const definitions: CardDefinition[] = []
  const definitionIndexes = new Map<string, number>()
  const logText: string[] = []
  const logIndexes = new Map<string, number>()

  function compactCard(card: DuelCard): CompactCard {
    const key = JSON.stringify(card.definition)
    let definitionIndex = definitionIndexes.get(key)
    if (definitionIndex === undefined) {
      definitionIndex = definitions.length
      definitionIndexes.set(key, definitionIndex)
      definitions.push(card.definition)
    }
    return { uid: card.uid, definitionIndex }
  }

  function compactPlayer(player: DuelPlayer): CompactPlayer {
    const { deck, hand, monsters, graveyard, ...fields } = player
    return {
      ...fields,
      deck: deck.map(compactCard),
      hand: hand.map(compactCard),
      monsters: monsters.map((monster) => ({
        ...compactCard(monster),
        position: monster.position,
        summonedTurn: monster.summonedTurn,
        attackedTurn: monster.attackedTurn,
        positionChangedTurn: monster.positionChangedTurn,
      })),
      graveyard: graveyard.map(compactCard),
    }
  }

  function compactState(state: DuelState): CompactState {
    const { players, logs, ...fields } = state
    return {
      ...fields,
      players: [compactPlayer(players[0]), compactPlayer(players[1])],
      logs: logs.map((entry) => {
        let index = logIndexes.get(entry)
        if (index === undefined) {
          index = logText.length
          logIndexes.set(entry, index)
          logText.push(entry)
        }
        return index
      }),
    }
  }

  return {
    id: replay.id,
    mode: replay.mode,
    deckName: replay.deckName,
    opponent: replay.opponent,
    completedAt: replay.completedAt,
    definitions,
    logText,
    states: compactStates(replay.states).map(compactState),
  }
}

function expandReplay(value: unknown): DuelReplay {
  if (!isRecord(value) ||
      typeof value.id !== 'string' ||
      (value.mode !== 'solo' && value.mode !== 'online') ||
      typeof value.deckName !== 'string' ||
      typeof value.opponent !== 'string' ||
      !isSafeInteger(value.completedAt) ||
      !Array.isArray(value.definitions) ||
      !value.definitions.every(isCardDefinition) ||
      !Array.isArray(value.logText) ||
      !value.logText.every((entry) => typeof entry === 'string') ||
      !Array.isArray(value.states) ||
      value.states.length === 0) {
    throw new Error('Saved duel replay has an invalid format.')
  }

  const definitions = value.definitions
  const logText = value.logText

  function expandCard(cardValue: unknown): DuelCard {
    if (!isRecord(cardValue) ||
        typeof cardValue.uid !== 'string' ||
        !isSafeInteger(cardValue.definitionIndex) ||
        cardValue.definitionIndex < 0 ||
        cardValue.definitionIndex >= definitions.length) {
      throw new Error('Saved duel replay contains an invalid card reference.')
    }
    const definition = definitions[cardValue.definitionIndex]
    if (!isCardDefinition(definition)) {
      throw new Error('Saved duel replay contains invalid card data.')
    }
    return { uid: cardValue.uid, definition }
  }

  function expandPlayer(playerValue: unknown): DuelPlayer {
    if (!isRecord(playerValue) ||
        (playerValue.id !== 0 && playerValue.id !== 1) ||
        typeof playerValue.name !== 'string' ||
        typeof playerValue.lifePoints !== 'number' ||
        !Number.isFinite(playerValue.lifePoints)) {
      throw new Error('Saved duel replay contains an invalid player.')
    }
    if (
      !Array.isArray(playerValue.deck) ||
      !Array.isArray(playerValue.hand) ||
      !Array.isArray(playerValue.monsters) ||
      !Array.isArray(playerValue.graveyard)
    ) {
      throw new Error('Saved duel replay contains an invalid card zone.')
    }
    const monsters = playerValue.monsters.map((monsterValue) => {
      if (!isRecord(monsterValue)) {
        throw new Error('Saved duel replay contains an invalid monster.')
      }
      const position = monsterValue.position
      if (!isMonsterPosition(position) ||
          !isSafeInteger(monsterValue.summonedTurn) ||
          !(monsterValue.attackedTurn === null || isSafeInteger(monsterValue.attackedTurn)) ||
          !(monsterValue.positionChangedTurn === null ||
            isSafeInteger(monsterValue.positionChangedTurn))) {
        throw new Error('Saved duel replay contains an invalid monster.')
      }
      return {
        ...expandCard(monsterValue),
        position,
        summonedTurn: monsterValue.summonedTurn,
        attackedTurn: monsterValue.attackedTurn,
        positionChangedTurn: monsterValue.positionChangedTurn,
      }
    })
    return {
      id: playerValue.id,
      name: playerValue.name,
      lifePoints: playerValue.lifePoints,
      deck: playerValue.deck.map(expandCard),
      hand: playerValue.hand.map(expandCard),
      monsters,
      graveyard: playerValue.graveyard.map(expandCard),
    }
  }

  const states = value.states.map((stateValue): DuelState => {
    if (!isRecord(stateValue) ||
        !Array.isArray(stateValue.players) ||
        stateValue.players.length !== 2 ||
        !Array.isArray(stateValue.logs) ||
        !stateValue.logs.every((index) =>
          isSafeInteger(index) && index >= 0 && index < logText.length,
        ) ||
        (stateValue.currentPlayer !== 0 && stateValue.currentPlayer !== 1) ||
        (stateValue.firstPlayer !== 0 && stateValue.firstPlayer !== 1) ||
        !Array.isArray(stateValue.playerTurns) ||
        stateValue.playerTurns.length !== 2 ||
        !isSafeInteger(stateValue.playerTurns[0]) ||
        !isSafeInteger(stateValue.playerTurns[1]) ||
        !isSafeInteger(stateValue.turn) ||
        (stateValue.phase !== 'draw' &&
          stateValue.phase !== 'standby' &&
          stateValue.phase !== 'main1' &&
          stateValue.phase !== 'battle' &&
          stateValue.phase !== 'main2' &&
          stateValue.phase !== 'end' &&
          stateValue.phase !== 'finished') ||
        typeof stateValue.normalSummonUsed !== 'boolean' ||
        typeof stateValue.gameOver !== 'boolean' ||
        !(stateValue.winner === null || stateValue.winner === 0 || stateValue.winner === 1)) {
      throw new Error('Saved duel replay contains an invalid state.')
    }
    const players = stateValue.players
    const logs = stateValue.logs
    return {
      players: [expandPlayer(players[0]), expandPlayer(players[1])],
      currentPlayer: stateValue.currentPlayer,
      firstPlayer: stateValue.firstPlayer,
      playerTurns: [stateValue.playerTurns[0], stateValue.playerTurns[1]],
      turn: stateValue.turn,
      phase: stateValue.phase,
      normalSummonUsed: stateValue.normalSummonUsed,
      gameOver: stateValue.gameOver,
      winner: stateValue.winner,
      logs: logs.map((index) => logText[index]),
    }
  })

  return {
    id: value.id,
    mode: value.mode,
    deckName: value.deckName,
    opponent: value.opponent,
    completedAt: value.completedAt,
    states,
  }
}

export function compactDuelReplay(replay: DuelReplay): unknown {
  const compact = compactReplay(replay)
  expandReplay(compact)
  return compact
}

export function expandDuelReplay(value: unknown): DuelReplay {
  return expandReplay(value)
}

export function loadDuelReplays(): DuelReplay[] {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    if (stored === null) return []
    const parsed: unknown = JSON.parse(stored)
    if (!Array.isArray(parsed)) throw new Error('Saved replay collection is not an array.')
    return parsed.map(expandReplay)
  } catch (error) {
    throw new Error('Could not load duel replays from this browser.', { cause: error })
  }
}

export function storeDuelReplays(replays: DuelReplay[]): DuelReplay[] {
  try {
    const recordsById = new Map<string, DuelReplay>()
    for (const replay of replays) {
      if (
        replay.id.length === 0 ||
        (replay.mode !== 'solo' && replay.mode !== 'online') ||
        !isSafeInteger(replay.completedAt) ||
        replay.states.length === 0
      ) {
        throw new Error('Cannot save an invalid duel replay.')
      }
      recordsById.set(replay.id, expandReplay(compactReplay(replay)))
    }
    const records = [...recordsById.values()]
      .sort((a, b) => b.completedAt - a.completedAt)
      .slice(0, MAX_REPLAYS)
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(records.map(compactReplay)),
    )
    return records
  } catch (error) {
    throw new Error('Could not save duel replays in the browser.', { cause: error })
  }
}

export function saveDuelReplay(replay: DuelReplay): DuelReplay[] {
  try {
    const current = loadDuelReplays().filter((item) => item.id !== replay.id)
    return storeDuelReplays([replay, ...current])
  } catch (error) {
    throw new Error('Could not save this duel replay in the browser.', { cause: error })
  }
}
