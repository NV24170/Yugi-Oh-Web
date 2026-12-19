import { useEffect, useState } from 'react'
import {
  ArrowRight,
  Clock,
  Flag,
  HandPalm,
  Shield,
  SignOut,
  Stack,
  Sword,
  Trophy,
} from '@phosphor-icons/react'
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
  /** Starts a new duel after this one ends. Omit when a rematch is not possible. */
  onRestart?: () => void
  onExit: () => void
}

const STARTING_LIFE_POINTS = 8000

const PHASES: { phase: DuelPhase; label: string }[] = [
  { phase: 'draw', label: 'Draw' },
  { phase: 'standby', label: 'Standby' },
  { phase: 'main1', label: 'Main 1' },
  { phase: 'battle', label: 'Battle' },
  { phase: 'main2', label: 'Main 2' },
  { phase: 'end', label: 'End' },
]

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

function nextPhaseLabel(state: DuelState): string {
  if (state.phase === 'draw') return 'Go to Standby Phase'
  if (state.phase === 'standby') return 'Go to Main Phase 1'
  if (state.phase === 'main1' && isFirstTurnBattleRestricted(state)) return 'Skip Battle Phase'
  if (state.phase === 'main1') return 'Go to Battle Phase'
  if (state.phase === 'main2') return 'Go to End Phase'
  return 'Go to Main Phase 2'
}

function attributeKey(definition: CardDefinition): string | undefined {
  return definition.attribute?.toLowerCase()
}

/** Original Aegis card face: level, attribute, name, race and battle stats. No artwork. */
function CardFace({ definition }: { definition: CardDefinition }) {
  return (
    <>
      <span className="card-face-top">
        <span className="card-level">LV {definition.level ?? '–'}</span>
        {definition.attribute && <span className="card-attribute">{definition.attribute}</span>}
      </span>
      <strong className="card-name">{definition.name}</strong>
      <span className="card-race">{definition.race ?? 'Monster'}</span>
      <span className="card-stats">
        <span><small>ATK</small>{definition.attack ?? 0}</span>
        <span><small>DEF</small>{definition.defense ?? 0}</span>
      </span>
    </>
  )
}

function MonsterCardView({
  monster,
  hidden,
  selected,
  selectable,
  targetable,
  tribute,
  onClick,
}: {
  monster: DuelMonster
  hidden: boolean
  selected: boolean
  selectable: boolean
  targetable: boolean
  tribute: boolean
  onClick: () => void
}) {
  const definition = monster.definition
  const faceDown = hidden && monster.position === 'set'
  const classes = [
    'field-card',
    `position-${monster.position}`,
    faceDown ? 'face-down' : '',
    selected ? 'selected' : '',
    selectable ? 'selectable' : '',
    targetable ? 'targetable' : '',
    tribute ? 'tribute' : '',
  ].filter(Boolean).join(' ')
  return (
    <button
      type="button"
      className={classes}
      data-attribute={faceDown ? undefined : attributeKey(definition)}
      disabled={!selectable}
      onClick={onClick}
      aria-pressed={selectable ? selected || tribute : undefined}
      aria-label={
        faceDown ? 'Opponent face-down monster' :
          monster.position === 'set' ? `${definition.name}, set face-down in Defense Position` :
            `${definition.name}, ${monster.position} position, ${definition.attack ?? 0} attack and ${definition.defense ?? 0} defense`
      }
    >
      {faceDown ? (
        <img className="card-back-art" src={cardBackUrl} alt="" />
      ) : (
        <>
          <CardFace definition={definition} />
          <span className="position-tag" aria-hidden="true">
            {monster.position === 'attack'
              ? <><Sword size={12} weight="bold" /> ATK</>
              : monster.position === 'defense'
                ? <><Shield size={12} weight="bold" /> DEF</>
                : 'SET'}
          </span>
        </>
      )}
    </button>
  )
}

function EmptyZone({ label, className = '' }: { label: string; className?: string }) {
  return <div className={`empty-zone ${className}`}><span>{label}</span></div>
}

function MonsterRow({
  monsters,
  owner,
  state,
  actionsEnabled,
  hidden,
  selectedUid,
  tributeUids,
  onSelect,
}: {
  monsters: DuelMonster[]
  owner: PlayerId
  state: DuelState
  actionsEnabled: boolean
  hidden: boolean
  selectedUid: string | null
  tributeUids: string[]
  onSelect: (monster: DuelMonster) => void
}) {
  return (
    <div className="monster-row" role="group" aria-label={`${state.players[owner].name} Monster Zones`}>
      {Array.from({ length: 5 }, (_, slot) => {
        const monster = monsters[slot]
        if (!monster) return <EmptyZone key={slot} label={`Zone ${slot + 1}`} className="monster-zone" />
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
            targetable={opponentCanTarget}
            tribute={tributeUids.includes(monster.uid)}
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
  opponentDescription = 'AI opponent',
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
  const lifeShare = Math.max(0, Math.min(1, lifePoints / STARTING_LIFE_POINTS))
  const status = isSpectator
    ? active ? 'Active duelist' : 'Waiting'
    : active ? isOpponent ? 'Opponent’s turn' : 'Your turn' : isOpponent ? opponentDescription : 'Ready'
  return (
    <div className={`player-status ${isOpponent ? 'is-opponent' : 'is-you'} ${active ? 'turn-active' : ''}`}>
      <div className="player-identity">
        <span className="avatar" aria-hidden="true">
          {isSpectator ? isOpponent ? 'P2' : 'P1' : isOpponent ? 'OPP' : 'YOU'}
        </span>
        <div>
          <strong>{name}</strong>
          <span>{status}</span>
        </div>
      </div>
      <div className="life-counter">
        <span className="life-value" aria-label={`${name}: ${lifePoints} life points`}>
          <small aria-hidden="true">LP</small>{lifePoints.toLocaleString()}
        </span>
        <span className="life-bar" aria-hidden="true"><i style={{ transform: `scaleX(${lifeShare})` }} /></span>
      </div>
      <div className="player-piles">
        <span><Stack aria-hidden="true" size={16} /><b>{deckCount}</b> Deck</span>
        <span><HandPalm aria-hidden="true" size={16} /><b>{handCount}</b> Hand</span>
        <span><b>{graveyardCount}</b> GY</span>
      </div>
    </div>
  )
}

function PhaseTracker({ phase }: { phase: DuelPhase }) {
  return (
    <ol className="phase-tracker" aria-label="Turn phases">
      {PHASES.map((item) => {
        const current = item.phase === phase
        return (
          <li key={item.phase} className={current ? 'current' : ''} aria-current={current ? 'step' : undefined}>
            {item.label}
          </li>
        )
      })}
    </ol>
  )
}

function CardInspector({ definition, caption }: { definition: CardDefinition; caption: string }) {
  return (
    <div className="card-inspector" data-attribute={attributeKey(definition)}>
      <p className="eyebrow">{caption}</p>
      <strong>{definition.name}</strong>
      <span className="inspector-meta">
        LV {definition.level ?? '–'}
        {definition.attribute ? ` · ${definition.attribute}` : ''}
        {definition.race ? ` · ${definition.race}` : ''}
      </span>
      <span className="inspector-stats">
        <span><small>ATK</small>{definition.attack ?? 0}</span>
        <span><small>DEF</small>{definition.defense ?? 0}</span>
      </span>
      {definition.description && <p className="inspector-text">{definition.description}</p>}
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
  onRestart,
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
    setSelectedMonsterUid((current) => current === monster.uid ? null : monster.uid)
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
    ? 'Online player'
    : mode === 'spectator'
      ? 'Live duelist'
      : mode === 'replay' ? 'Replay view' : `${aiDifficulty[0].toUpperCase()}${aiDifficulty.slice(1)} AI`
  const headline = resultMessage ?? (canAct
    ? 'Your move'
    : mode === 'online'
      ? actionsEnabled ? 'Opponent’s turn' : 'Waiting for opponent'
      : mode === 'replay'
        ? 'Replay · read-only'
        : mode === 'spectator' ? 'Spectating · read-only' : 'AI’s turn')
  const waitingText = mode === 'online'
    ? actionsEnabled
      ? 'Waiting for the other duelist…'
      : 'Opponent connection paused'
    : mode === 'replay'
      ? 'Use the step controls to move through the replay.'
      : mode === 'spectator'
        ? 'You are watching. Actions are disabled.'
        : 'The AI is taking its turn…'
  const selectionActive = selectedHandCard !== undefined || selectedMonster !== undefined
  const eyebrow = mode === 'online' || mode === 'spectator'
    ? `${mode === 'spectator' ? 'Live spectator' : 'Online duel'} · Normal Monster rules`
    : mode === 'replay'
      ? `${replayMode === 'online' ? 'Online' : 'Solo'} duel · Read-only replay`
      : `Solo duel · ${aiDifficulty} AI · Normal Monster rules`

  return (
    <div className={`duel-page duel-mode-${mode}`}>
      <header className="duel-topbar">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h1>{selectedDeckName}</h1>
        </div>
        <button type="button" className="button button-quiet" onClick={onExit}>
          <SignOut aria-hidden="true" size={18} />
          {mode === 'spectator' ? 'Leave spectating' : mode === 'replay' ? 'Close replay' : 'Leave duel'}
        </button>
      </header>

      <div className="duel-layout">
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
            <div className="opponent-hand" aria-label={`${opponent.hand.length} hidden cards in the opponent's hand`}>
              {Array.from({ length: Math.min(opponent.hand.length, 8) }, (_, index) => (
                <span className="hand-back" key={index} />
              ))}
            </div>
            <div className="backrow-row" aria-hidden="true">
              <EmptyZone label="Extra Deck" />
              <EmptyZone label="Spell & Trap zones · not used in this mode" className="zone-wide" />
              <EmptyZone label="Field" />
            </div>
            <MonsterRow
              monsters={opponent.monsters}
              owner={1}
              state={state}
              actionsEnabled={actionsEnabled}
              hidden
              selectedUid={selectedMonsterUid}
              tributeUids={[]}
              onSelect={chooseOpponentMonster}
            />
          </div>

          <div className="duel-center-line" aria-hidden="true">
            <span>Turn {state.turn}</span>
          </div>

          <div className={`duel-side player-side ${state.currentPlayer === 0 ? 'side-active' : ''}`}>
            <MonsterRow
              monsters={human.monsters}
              owner={0}
              state={state}
              actionsEnabled={actionsEnabled}
              hidden={false}
              selectedUid={tributeSelectionActive ? null : selectedMonsterUid}
              tributeUids={tributeUids}
              onSelect={chooseOwnMonster}
            />
            <div className="backrow-row" aria-hidden="true">
              <EmptyZone label="Field" />
              <EmptyZone label="Spell & Trap zones · not used in this mode" className="zone-wide" />
              <EmptyZone label="Extra Deck" />
            </div>
            <div className="hand-zone">
              <div className="hand-header">
                <span>Your hand <b>{human.hand.length}</b></span>
                {canMainAct && !selectedHandCard && <span className="hand-hint">Select a card to summon or set it</span>}
              </div>
              <div className="player-hand" role="group" aria-label="Your hand">
                {human.hand.map((card) => (
                  <button
                    type="button"
                    key={card.uid}
                    className={`hand-card ${selectedHandUid === card.uid ? 'hand-selected' : ''}`}
                    data-attribute={attributeKey(card.definition)}
                    disabled={!canMainAct}
                    onClick={() => selectHandCard(card.uid)}
                    aria-pressed={selectedHandUid === card.uid}
                  >
                    <CardFace definition={card.definition} />
                  </button>
                ))}
                {human.hand.length === 0 && <span className="hand-empty">No cards in hand</span>}
              </div>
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

        <section className="duel-turn panel" aria-label="Turn status">
          <div className="phase-summary">
            <span className={`phase-dot ${canAct ? 'live' : ''}`} aria-hidden="true" />
            <div>
              <strong>{headline}</strong>
              <span>{resultMessage ? `Turn ${state.turn}` : `Turn ${state.turn} · ${formatPhase(state.phase)}`}</span>
            </div>
            {mode === 'online' && (
              <span className={`turn-clock ${remainingSeconds !== null && remainingSeconds <= 30 && !state.gameOver ? 'urgent' : ''}`}>
                <Clock aria-hidden="true" size={16} weight="bold" />
                {state.gameOver
                  ? 'Stopped'
                  : remainingSeconds === null
                    ? 'Paused'
                    : `${Math.floor(remainingSeconds / 60)}:${String(remainingSeconds % 60).padStart(2, '0')}`}
                <span className="sr-only"> on the turn clock</span>
              </span>
            )}
          </div>
          {!state.gameOver && <PhaseTracker phase={state.phase} />}
          {!state.gameOver && (
            <p className="summon-status">
              {state.normalSummonUsed ? 'Normal Summon used this turn' : 'Normal Summon available'}
            </p>
          )}
        </section>

        <section className="duel-controls panel" aria-label="Duel actions">
          {state.gameOver ? (
            <div className="result-panel" role="status">
              <Trophy aria-hidden="true" size={32} weight="fill" />
              <strong className="result-banner">{resultMessage}</strong>
              <span>The duel ended on turn {state.turn}.</span>
              <div className="result-actions">
                {onRestart && mode === 'solo' && (
                  <button type="button" className="button button-primary" onClick={onRestart}>
                    Play again <ArrowRight aria-hidden="true" size={18} weight="bold" />
                  </button>
                )}
                <button type="button" className="button button-quiet" onClick={onExit}>
                  {mode === 'replay' ? 'Close replay' : mode === 'spectator' ? 'Leave spectating' : 'Back to decks'}
                </button>
              </div>
            </div>
          ) : (
            <>
              {selectedHandCard && <CardInspector definition={selectedHandCard.definition} caption="Selected from hand" />}
              {!selectedHandCard && selectedMonster && <CardInspector definition={selectedMonster.definition} caption="Selected on field" />}

              <div className="duel-actions">
                {selectedHandCard && (
                  <>
                    {tributeRequired > 0 && (
                      <p className="tribute-hint" role="status">
                        Select {tributeRequired} monster{tributeRequired > 1 ? 's' : ''} on your field to Tribute
                        ({tributeUids.length}/{tributeRequired})
                      </p>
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
                      Set face-down
                    </button>
                  </>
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
                  opponent.monsters.length === 0 ? (
                    <button
                      type="button"
                      className="button button-attack"
                      disabled={!canAct || selectedMonster.attackedTurn === state.turn}
                      onClick={() => {
                        onAttack(selectedMonster.uid)
                        setSelectedMonsterUid(null)
                      }}
                    >
                      <Sword aria-hidden="true" size={18} weight="bold" /> Direct attack
                    </button>
                  ) : (
                    <p className="helper-text" role="status">Select an opponent monster to attack it.</p>
                  )
                )}
                {canMainAct && !selectionActive && (
                  <p className="helper-text">Select a card in your hand or a monster on your field.</p>
                )}
                {state.phase === 'battle' && canAct && !selectedMonster && (
                  <p className="helper-text">Select one of your Attack Position monsters to attack.</p>
                )}
              </div>

              {(canAdvance || canEndTurn) && (
                <div className="turn-actions">
                  {canAdvance && (
                    <button
                      type="button"
                      className={`button ${selectionActive ? 'button-quiet' : 'button-primary'}`}
                      onClick={advance}
                    >
                      {nextPhaseLabel(state)} <ArrowRight aria-hidden="true" size={18} weight="bold" />
                    </button>
                  )}
                  {canEndTurn && (
                    <button type="button" className="button button-primary end-turn-button" onClick={finishTurn}>
                      End turn <ArrowRight aria-hidden="true" size={18} weight="bold" />
                    </button>
                  )}
                </div>
              )}

              {!canAct && (
                <p className="ai-thinking" role="status">
                  {mode === 'solo' || (mode === 'online' && actionsEnabled)
                    ? <span className="spinner" aria-hidden="true" />
                    : null}
                  {waitingText}
                </p>
              )}

              {canSurrender && (
                <button
                  type="button"
                  className="button button-danger-quiet surrender-button"
                  onClick={() => {
                    if (window.confirm('Surrender this duel? Your opponent will be awarded the win.')) onSurrender()
                  }}
                >
                  <Flag aria-hidden="true" size={16} /> Surrender
                </button>
              )}
            </>
          )}
        </section>

        <section className="duel-log panel" aria-labelledby="duel-log-heading">
          <h2 id="duel-log-heading" className="log-heading">Duel log</h2>
          <ol role="log">
            {state.logs.slice(0, 8).map((entry, index) => <li key={`${state.turn}-${index}`}>{entry}</li>)}
          </ol>
        </section>
      </div>
    </div>
  )
}
