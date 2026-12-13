import { useEffect, useState } from 'react'
import type { CardDefinition } from '../domain/cards.ts'
import {
  type DuelMonster,
  type DuelPhase,
  type DuelState,
  type AiDifficulty,
  type PlayerId,
} from '../domain/duel.ts'
import cardBackUrl from '../assets/svg/card-back-aegis.svg'

interface DuelBoardProps {
  state: DuelState
  selectedDeckName: string
  mode?: 'solo' | 'online' | 'spectator' | 'replay'
  replayMode?: 'solo' | 'online'
  actionsEnabled?: boolean
  turnDeadline?: number | null
  aiDifficulty?: AiDifficulty
  onSummon: (cardUid: string, tributeUids: string[]) => void
  onSet: (cardUid: string, tributeUids: string[]) => void
  onFlip: (monsterUid: string) => void
  onChangePosition: (monsterUid: string) => void
  onAttack: (attackerUid: string, targetUid?: string) => void
  onAdvancePhase: () => void
  onEndTurn: () => void
  onSurrender: () => void
  onExit: () => void
}

function isFirstTurnBattleRestricted(state: DuelState): boolean {
  return state.currentPlayer === state.firstPlayer &&
    state.playerTurns[state.currentPlayer] === 0
}

function getTributeCount(card: CardDefinition): number {
  if ((card.level ?? 0) >= 7) return 2
  if ((card.level ?? 0) >= 5) return 1
  return 0
}

function formatPhase(phase: DuelPhase): string {
  if (phase === 'draw') return 'Draw Phase'
  if (phase === 'standby') return 'Standby Phase'
  if (phase === 'main1') return 'Main Phase 1'
  if (phase === 'main2') return 'Main Phase 2'
  if (phase === 'battle') return 'Battle Phase'
  if (phase === 'end') return 'End Phase'
  return 'Duel complete'
}

function MonsterCardView({
  monster,
  hidden,
  selected,
  selectable,
  onClick,
}: {
  monster: DuelMonster
  hidden: boolean
  selected: boolean
  selectable: boolean
  onClick: () => void
}) {
  const definition = monster.definition
  const faceDown = hidden && monster.position === 'set'
  return (
    <button
      type="button"
      className={`field-card ${faceDown ? 'face-down' : ''} ${selected ? 'selected' : ''} ${selectable ? 'selectable' : ''}`}
      disabled={!selectable}
      onClick={onClick}
      aria-label={
        hidden ? 'Opponent face-down monster' :
          faceDown ? `${definition.name}, face-down Defense Position` :
            `${definition.name}, ${monster.position} position, ${definition.attack ?? 0} attack and ${definition.defense ?? 0} defense`
      }
    >
      {faceDown ? (
        <img className="card-back-art" src={cardBackUrl} alt="" />
      ) : (
        <>
          <span className="field-card-stars" aria-hidden="true">{'★'.repeat(Math.min(definition.level ?? 0, 8))}</span>
          <strong>{definition.name}</strong>
          <span className="field-card-type">{definition.attribute ?? 'NORMAL'} · {definition.race ?? 'MONSTER'}</span>
          <span className="field-card-stats">ATK {definition.attack ?? 0}<br />DEF {definition.defense ?? 0}</span>
          <span className="position-tag">{monster.position === 'attack' ? 'ATK' : 'DEF'}</span>
        </>
      )}
    </button>
  )
}

function EmptyZone({ label }: { label: string }) {
  return <div className="empty-zone"><span aria-hidden="true">◇</span><small>{label}</small></div>
}

function MonsterRow({
  monsters,
  owner,
  state,
  actionsEnabled,
  hidden,
  selectedUid,
  onSelect,
}: {
  monsters: DuelMonster[]
  owner: PlayerId
  state: DuelState
  actionsEnabled: boolean
  hidden: boolean
  selectedUid: string | null
  onSelect: (monster: DuelMonster) => void
}) {
  return (
    <div className="monster-row" aria-label={`${state.players[owner].name} Monster Zones`}>
      {Array.from({ length: 5 }, (_, slot) => {
        const monster = monsters[slot]
        if (!monster) return <EmptyZone key={slot} label={`M${slot + 1}`} />
        const currentPlayerCanSelect = actionsEnabled &&
          state.currentPlayer === owner && !state.gameOver
        const opponentCanTarget = actionsEnabled &&
          state.currentPlayer !== owner &&
          state.phase === 'battle' && selectedUid !== null
        return (
          <MonsterCardView
            key={monster.uid}
            monster={monster}
            hidden={hidden}
            selected={monster.uid === selectedUid}
            selectable={currentPlayerCanSelect || opponentCanTarget}
            onClick={() => onSelect(monster)}
          />
        )
      })}
    </div>
  )
}

function PlayerStatus({
  name,
  lifePoints,
  deckCount,
  graveyardCount,
  handCount,
  active,
  isOpponent = false,
  isSpectator = false,
  opponentDescription = 'AUTONOMOUS OPPONENT',
}: {
  name: string
  lifePoints: number
  deckCount: number
  graveyardCount: number
  handCount: number
  active: boolean
  isOpponent?: boolean
  isSpectator?: boolean
  opponentDescription?: string
}) {
  return (
    <div className={`player-status ${active ? 'turn-active' : ''}`}>
      <div className="player-identity">
        <span className={`avatar ${isOpponent ? 'ai-avatar' : ''}`}>
          {isSpectator ? isOpponent ? 'P2' : 'P1' : isOpponent ? 'OPP' : 'YOU'}
        </span>
        <div>
          <strong>{name}</strong>
          <span>{isSpectator
            ? active ? 'ACTIVE DUELIST' : 'WAITING'
            : active ? isOpponent ? 'OPPONENT TURN' : 'YOUR TURN' : isOpponent ? opponentDescription : 'READY'}</span>
        </div>
      </div>
      <div className="life-counter" aria-label={`${lifePoints} life points`}>
        <span>LP</span>{lifePoints.toLocaleString()}
      </div>
      <div className="player-piles">
        <span><b>{deckCount}</b> Deck</span>
        <span><b>{handCount}</b> Hand</span>
        <span><b>{graveyardCount}</b> GY</span>
      </div>
    </div>
  )
}

export function DuelBoard({
  state,
  selectedDeckName,
  mode = 'solo',
  replayMode = 'solo',
  actionsEnabled = true,
  turnDeadline = null,
  aiDifficulty = 'intermediate',
  onSummon,
  onSet,
  onFlip,
  onChangePosition,
  onAttack,
  onAdvancePhase,
  onEndTurn,
  onSurrender,
  onExit,
}: DuelBoardProps) {
  const [selectedHandUid, setSelectedHandUid] = useState<string | null>(null)
  const [selectedMonsterUid, setSelectedMonsterUid] = useState<string | null>(null)
  const [tributeUids, setTributeUids] = useState<string[]>([])
  const [clockNow, setClockNow] = useState(() => Date.now())

  useEffect(() => {
    if (mode !== 'online' || turnDeadline === null) return
    const timer = setInterval(() => setClockNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [mode, turnDeadline])

  const human = state.players[0]
  const opponent = state.players[1]
  const selectedHandCard = human.hand.find((card) => card.uid === selectedHandUid)
  const tributeRequired = selectedHandCard ? getTributeCount(selectedHandCard.definition) : 0
  const canAct = actionsEnabled && state.currentPlayer === 0 && !state.gameOver
  const canMainAct = canAct && (state.phase === 'main1' || state.phase === 'main2')
  const canSurrender = actionsEnabled && !state.gameOver
  const selectedMonster = human.monsters.find((monster) => monster.uid === selectedMonsterUid)
  const canAdvance = canAct && state.phase !== 'end'
  const canEndTurn = canAct && state.phase === 'end'
  const tributeSelectionActive = selectedHandCard !== undefined && tributeRequired > 0
  const remainingSeconds = turnDeadline === null
    ? null
    : Math.max(0, Math.ceil((turnDeadline - clockNow) / 1000))

  function chooseOwnMonster(monster: DuelMonster) {
    if (tributeSelectionActive) {
      setTributeUids((current) =>
        current.includes(monster.uid)
          ? current.filter((uid) => uid !== monster.uid)
          : current.length < tributeRequired ? [...current, monster.uid] : current,
      )
      return
    }
    setSelectedMonsterUid(monster.uid)
  }

  function chooseOpponentMonster(monster: DuelMonster) {
    if (!selectedMonsterUid || state.phase !== 'battle') return
    onAttack(selectedMonsterUid, monster.uid)
    setSelectedMonsterUid(null)
  }

  function selectHandCard(uid: string) {
    setSelectedHandUid((current) => current === uid ? null : uid)
    setTributeUids([])
    setSelectedMonsterUid(null)
  }

  function actionSummon(set = false) {
    if (!selectedHandUid || tributeUids.length !== tributeRequired) return
    if (set) onSet(selectedHandUid, tributeUids)
    else onSummon(selectedHandUid, tributeUids)
    setSelectedHandUid(null)
    setTributeUids([])
    setSelectedMonsterUid(null)
  }

  function advance() {
    onAdvancePhase()
    setSelectedMonsterUid(null)
    setSelectedHandUid(null)
    setTributeUids([])
  }

  function finishTurn() {
    onEndTurn()
    setSelectedMonsterUid(null)
    setSelectedHandUid(null)
    setTributeUids([])
  }

  const resultMessage = state.gameOver
    ? state.winner === null
      ? 'Draw game'
      : mode === 'spectator'
        ? `${state.players[state.winner].name} wins`
        : state.winner === 0 ? 'You win' : mode === 'online' ? 'Opponent wins' : 'AI wins'
    : null
  const opponentTurnDescription = mode === 'online'
    ? 'PLAYER · ONLINE'
    : mode === 'spectator'
      ? 'LIVE DUELIST'
      : mode === 'replay' ? 'REPLAY VIEW' : 'AUTONOMOUS OPPONENT'

  return (
    <div className="duel-page">
      <div className="duel-topbar">
        <div>
          <p className="eyebrow">
            {mode === 'online' || mode === 'spectator'
              ? `${mode === 'spectator' ? 'LIVE SPECTATOR' : 'ONLINE DUEL'} · NORMAL MONSTER PRACTICE`
              : mode === 'replay'
                ? `${replayMode.toUpperCase()} DUEL · READ-ONLY REPLAY`
                : `SOLO DUEL · ${aiDifficulty.toUpperCase()} AI · NORMAL MONSTER PRACTICE`}
          </p>
          <h1>{selectedDeckName}</h1>
        </div>
        <button type="button" className="button button-quiet" onClick={onExit}>
          {mode === 'spectator' ? 'Leave spectating' : 'Leave duel'}
        </button>
      </div>
      <div className="duel-table">
        <div className={`duel-side opponent-side ${state.currentPlayer === 1 ? 'side-active' : ''}`}>
          <PlayerStatus
            name={opponent.name}
            lifePoints={opponent.lifePoints}
            deckCount={opponent.deck.length}
            graveyardCount={opponent.graveyard.length}
            handCount={opponent.hand.length}
            active={state.currentPlayer === 1}
            isOpponent
            isSpectator={mode === 'spectator'}
            opponentDescription={opponentTurnDescription}
          />
          <div className="opponent-hand" aria-label={`${opponent.hand.length} hidden cards in opponent's hand`}>
            {Array.from({ length: Math.min(opponent.hand.length, 8) }, (_, index) => (
              <span className="hand-back" key={index}><i /></span>
            ))}
          </div>
          <div className="field-row">
            <div className="field-zone-label">MONSTER ZONES</div>
            <MonsterRow
              monsters={opponent.monsters}
              owner={1}
              state={state}
              actionsEnabled={actionsEnabled}
              hidden
              selectedUid={selectedMonsterUid}
              onSelect={chooseOpponentMonster}
            />
          </div>
          <div className="backrow-row">
            <EmptyZone label="SPELL / TRAP ZONES · NOT IN THIS MODE" />
            <EmptyZone label="FIELD ZONE" />
            <EmptyZone label="EXTRA DECK" />
          </div>
        </div>

        <div className="duel-center-line">
          <span>TURN {state.turn}</span>
          <span className="center-divider" />
          <span>{formatPhase(state.phase)}</span>
          {mode === 'online' && (
            <span className={`turn-clock ${remainingSeconds !== null && remainingSeconds <= 30 ? 'urgent' : ''}`}>
              {state.gameOver
                ? 'CLOCK STOPPED'
                : remainingSeconds === null
                  ? 'CLOCK PAUSED'
                  : `CLOCK ${Math.floor(remainingSeconds / 60)}:${String(remainingSeconds % 60).padStart(2, '0')}`}
            </span>
          )}
        </div>

        <div className={`duel-side player-side ${state.currentPlayer === 0 ? 'side-active' : ''}`}>
          <div className="backrow-row own-backrow">
            <EmptyZone label="EXTRA DECK" />
            <EmptyZone label="FIELD ZONE" />
            <EmptyZone label="SPELL / TRAP ZONES · NOT IN THIS MODE" />
          </div>
          <div className="field-row">
            <div className="field-zone-label">MONSTER ZONES</div>
            <MonsterRow
              monsters={human.monsters}
              owner={0}
              state={state}
              actionsEnabled={actionsEnabled}
              hidden={false}
              selectedUid={tributeSelectionActive ? null : selectedMonsterUid}
              onSelect={chooseOwnMonster}
            />
          </div>
          <div className="hand-header">
            <span>YOUR HAND <b>{human.hand.length}</b></span>
            <span>{selectedDeckName}</span>
          </div>
          <div className="player-hand" aria-label="Your hand">
            {human.hand.map((card) => (
              <button
                type="button"
                key={card.uid}
                className={`hand-card ${selectedHandUid === card.uid ? 'hand-selected' : ''}`}
                disabled={!canMainAct}
                onClick={() => selectHandCard(card.uid)}
                aria-pressed={selectedHandUid === card.uid}
              >
                <span className="hand-card-stars">{'★'.repeat(Math.min(card.definition.level ?? 0, 8))}</span>
                <strong>{card.definition.name}</strong>
                <span>{card.definition.race ?? 'Normal Monster'}</span>
                <span className="hand-card-stats">ATK {card.definition.attack ?? 0} · DEF {card.definition.defense ?? 0}</span>
              </button>
            ))}
            {human.hand.length === 0 && <span className="muted hand-empty">No cards in hand</span>}
          </div>
          <PlayerStatus
            name={human.name}
            lifePoints={human.lifePoints}
            deckCount={human.deck.length}
            graveyardCount={human.graveyard.length}
            handCount={human.hand.length}
            active={state.currentPlayer === 0}
            isSpectator={mode === 'spectator'}
          />
        </div>
      </div>

      <div className="duel-control-panel">
        <div className="phase-summary">
          <span className={`phase-dot ${canAct ? 'live' : ''}`} />
          <div>
            <strong>{resultMessage ?? (canAct
              ? 'Your move'
              : mode === 'online'
                ? actionsEnabled ? 'Opponent turn' : 'Waiting for opponent'
                : mode === 'replay'
                  ? 'Replay · read-only'
                  : mode === 'spectator' ? 'Spectating · read-only' : 'AI turn')}</strong>
            <span>{resultMessage ?? `${formatPhase(state.phase)} · ${state.normalSummonUsed ? 'Normal Summon used' : 'Normal Summon available'}`}</span>
          </div>
        </div>
        <div className="duel-actions">
          {selectedHandCard && (
            <div className="selected-card-actions">
              <span className="selected-card-label">{selectedHandCard.definition.name}</span>
              {tributeRequired > 0 && (
                <span className="tribute-hint">Select {tributeRequired} Tribute(s) on your field ({tributeUids.length}/{tributeRequired})</span>
              )}
              <button
                type="button"
                className="button button-primary"
                disabled={!canMainAct || state.normalSummonUsed || tributeUids.length !== tributeRequired}
                onClick={() => actionSummon()}
              >
                Normal Summon{tributeRequired > 0 ? ` · ${tributeRequired} Tribute` : ''}
              </button>
              <button
                type="button"
                className="button button-quiet"
                disabled={!canMainAct || state.normalSummonUsed || tributeUids.length !== tributeRequired}
                onClick={() => actionSummon(true)}
              >
                Set Monster
              </button>
            </div>
          )}
          {selectedMonster && state.phase !== 'battle' && selectedMonster.position === 'set' && (
            <button type="button" className="button button-primary" disabled={!canMainAct} onClick={() => {
              onFlip(selectedMonster.uid)
              setSelectedMonsterUid(null)
            }}>
              Flip Summon
            </button>
          )}
          {selectedMonster && state.phase !== 'battle' && selectedMonster.position !== 'set' && (
            <button
              type="button"
              className="button button-quiet"
              disabled={
                !canMainAct ||
                selectedMonster.summonedTurn === state.turn ||
                selectedMonster.attackedTurn === state.turn ||
                selectedMonster.positionChangedTurn === state.turn
              }
              onClick={() => onChangePosition(selectedMonster.uid)}
            >
              Change to {selectedMonster.position === 'attack' ? 'Defense' : 'Attack'} Position
            </button>
          )}
          {state.phase === 'battle' && selectedMonster && selectedMonster.position === 'attack' && (
            <>
              <span className="selected-card-label">Attacker: {selectedMonster.definition.name}</span>
              {opponent.monsters.length === 0 && (
                <button
                  type="button"
                  className="button button-primary"
                  disabled={!canAct || selectedMonster.attackedTurn === state.turn}
                  onClick={() => {
                    onAttack(selectedMonster.uid)
                    setSelectedMonsterUid(null)
                  }}
                >
                  Direct attack
                </button>
              )}
              {opponent.monsters.length > 0 && <span className="helper-text">Select an opponent monster to attack.</span>}
            </>
          )}
          {canAdvance && (
            <button type="button" className="button button-quiet" onClick={advance}>
              {state.phase === 'draw'
                ? 'Standby Phase'
                : state.phase === 'standby'
                  ? 'Main Phase 1'
                  : state.phase === 'main1' && isFirstTurnBattleRestricted(state)
                    ? 'Skip Battle Phase'
                    : state.phase === 'main1'
                      ? 'Battle Phase'
                      : state.phase === 'main2'
                        ? 'End Phase'
                      : 'Main Phase 2'}
              <span aria-hidden="true"> →</span>
            </button>
          )}
          {canEndTurn && (
            <button type="button" className="button button-quiet end-turn-button" onClick={finishTurn}>
              End turn
            </button>
          )}
          {canSurrender && (
            <button
              type="button"
              className="button button-quiet"
              onClick={() => {
                if (window.confirm('Surrender this duel?')) onSurrender()
              }}
            >
              Surrender
            </button>
          )}
          {!canAct && !state.gameOver && (
            <span className="ai-thinking">
              <i /> {mode === 'online'
                ? actionsEnabled
                  ? 'Waiting for the other duelist…'
                  : 'Opponent connection paused'
                : mode === 'replay'
                  ? 'Replay · actions disabled'
                  : mode === 'spectator'
                    ? 'Spectating · actions disabled'
                    : 'AI is taking its turn…'}
            </span>
          )}
          {state.gameOver && <span className="result-banner">{resultMessage}</span>}
        </div>
      </div>

      <section className="duel-log" aria-label="Duel log">
        <div className="log-heading"><span className="eyebrow">DUEL LOG</span><span>latest actions</span></div>
        <ol>
          {state.logs.slice(0, 6).map((entry, index) => <li key={`${state.turn}-${index}`}>{entry}</li>)}
        </ol>
      </section>
    </div>
  )
}
