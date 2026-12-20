import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import {
  ArrowRight,
  Clock,
  Flag,
  Handshake,
  HandPalm,
  Info,
  Shield,
  SignOut,
  Skull,
  Stack,
  Star,
  Sword,
  Trophy,
} from '@phosphor-icons/react'
import type { CardDefinition } from '../domain/cards.ts'
import {
  type DuelCard,
  type DuelMonster,
  type DuelPhase,
  type DuelState,
  type AiDifficulty,
  type PlayerId,
} from '../domain/duel.ts'
import { attributeKey, cardKind } from '../domain/presentation.ts'
import { CardEmblem } from './CardVisual.tsx'
import { ConfirmDialog } from './ConfirmDialog.tsx'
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
  /** Optional controls rendered under the board header, such as replay playback. */
  toolbar?: ReactNode
}

const STARTING_LIFE_POINTS = 8000
/** Mirrors the engine's zone count; the engine still enforces it. */
const MONSTER_ZONES = 5
const LOW_LIFE_POINTS = 2000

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

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

/** Why the selected hand card cannot be summoned yet, using the engine's own rules. */
function summonBlockReason(
  state: DuelState,
  monsterCount: number,
  tributeRequired: number,
  tributesChosen: number,
): string | null {
  if (state.normalSummonUsed) return 'You have already Normal Summoned this turn.'
  if (tributeRequired > monsterCount) {
    return `Needs ${plural(tributeRequired, 'monster')} on your field to Tribute.`
  }
  if (monsterCount - tributeRequired >= MONSTER_ZONES) return 'All five of your Monster Zones are full.'
  if (tributesChosen !== tributeRequired) {
    return `Select ${plural(tributeRequired - tributesChosen, 'more Tribute')} on your field.`
  }
  return null
}

function positionBlockReason(monster: DuelMonster, turn: number): string | null {
  if (monster.summonedTurn === turn) return 'It was Summoned this turn.'
  if (monster.attackedTurn === turn) return 'It attacked this turn.'
  if (monster.positionChangedTurn === turn) return 'It already changed position this turn.'
  return null
}

/** Original Aegis card face: level, attribute, emblem, name and battle stats. */
function DuelCardFace({ definition }: { definition: CardDefinition }) {
  return (
    <>
      <span className="duel-card-top">
        <span className="duel-card-level">
          <Star aria-hidden="true" size={11} weight="fill" />
          {definition.level ?? '–'}
        </span>
        {definition.attribute && <span className="duel-card-attribute">{definition.attribute}</span>}
      </span>
      <CardEmblem card={definition} size={24} />
      <strong className="duel-card-name">{definition.name}</strong>
      <span className="card-stats duel-card-stats">
        <span><small>ATK</small>{definition.attack ?? 0}</span>
        <span><small>DEF</small>{definition.defense ?? 0}</span>
      </span>
    </>
  )
}

interface InspectHandlers {
  onHover: (uid: string | null) => void
}

function MonsterCardView({
  monster,
  hidden,
  selected,
  selectable,
  targetable,
  tribute,
  attackedThisTurn,
  onClick,
  onHover,
}: {
  monster: DuelMonster
  hidden: boolean
  selected: boolean
  selectable: boolean
  targetable: boolean
  tribute: boolean
  attackedThisTurn: boolean
  onClick: () => void
} & InspectHandlers) {
  const definition = monster.definition
  const faceDown = hidden && monster.position === 'set'
  const classes = [
    'field-card',
    `kind-${cardKind(definition)}`,
    `position-${monster.position}`,
    faceDown ? 'face-down' : '',
    selected ? 'is-selected' : '',
    selectable ? 'is-selectable' : '',
    targetable ? 'is-targetable' : '',
    tribute ? 'is-tribute' : '',
    attackedThisTurn ? 'has-attacked' : '',
  ].filter(Boolean).join(' ')
  const hover = faceDown ? undefined : () => onHover(monster.uid)
  const leave = faceDown ? undefined : () => onHover(null)
  return (
    <button
      type="button"
      className={classes}
      data-attribute={faceDown ? undefined : attributeKey(definition)}
      // Face-up cards stay focusable so their details can be read; only hidden cards with no action are inert.
      disabled={faceDown && !selectable}
      onClick={onClick}
      onPointerEnter={hover}
      onPointerLeave={leave}
      onFocus={hover}
      onBlur={leave}
      aria-pressed={selectable && !targetable ? selected || tribute : undefined}
      aria-label={
        faceDown
          ? targetable ? 'Attack the face-down Defense Position monster' : 'Opponent face-down monster'
          : `${targetable ? 'Attack ' : ''}${definition.name}, ${
            monster.position === 'set' ? 'set face-down in Defense Position' : `${monster.position} position`
          }, ${definition.attack ?? 0} attack and ${definition.defense ?? 0} defense${
            attackedThisTurn ? ', already attacked this turn' : ''
          }`
      }
    >
      {faceDown ? (
        <img className="card-back-art" src={cardBackUrl} alt="" draggable={false} />
      ) : (
        <>
          <DuelCardFace definition={definition} />
          <span className="position-tag" aria-hidden="true">
            {monster.position === 'attack'
              ? <><Sword size={12} weight="bold" /> ATK</>
              : monster.position === 'defense'
                ? <><Shield size={12} weight="bold" /> DEF</>
                : <><Shield size={12} weight="bold" /> Set</>}
          </span>
          {attackedThisTurn && <span className="attacked-tag" aria-hidden="true">Attacked</span>}
        </>
      )}
    </button>
  )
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
  onInspect,
  onHover,
}: {
  monsters: DuelMonster[]
  owner: PlayerId
  state: DuelState
  actionsEnabled: boolean
  hidden: boolean
  selectedUid: string | null
  tributeUids: string[]
  onSelect: (monster: DuelMonster) => void
  onInspect: (uid: string) => void
} & InspectHandlers) {
  return (
    <div className="monster-row" role="group" aria-label={`${state.players[owner].name} Monster Zones`}>
      {Array.from({ length: MONSTER_ZONES }, (_, slot) => {
        const monster = monsters[slot]
        if (!monster) {
          return (
            <div key={`empty-${slot}`} className="zone monster-zone is-empty">
              <span className="sr-only">Empty Monster Zone {slot + 1}</span>
            </div>
          )
        }
        const currentPlayerCanSelect = actionsEnabled &&
          state.currentPlayer === owner && !state.gameOver
        const opponentCanTarget = actionsEnabled &&
          state.currentPlayer !== owner &&
          state.phase === 'battle' && selectedUid !== null
        const selectable = currentPlayerCanSelect || opponentCanTarget
        return (
          <div key={monster.uid} className="zone monster-zone">
            <MonsterCardView
              monster={monster}
              hidden={hidden}
              selected={monster.uid === selectedUid}
              selectable={selectable}
              targetable={opponentCanTarget}
              tribute={tributeUids.includes(monster.uid)}
              attackedThisTurn={monster.attackedTurn === state.turn}
              onClick={() => selectable ? onSelect(monster) : onInspect(monster.uid)}
              onHover={onHover}
            />
          </div>
        )
      })}
    </div>
  )
}

function Piles({ deckCount, graveyard, label }: { deckCount: number; graveyard: DuelCard[]; label: string }) {
  const top = graveyard[graveyard.length - 1]
  return (
    <div className="pile-column" role="group" aria-label={`${label} piles`}>
      <div className="pile pile-deck">
        <img src={cardBackUrl} alt="" draggable={false} />
        <span className="pile-count tabular">{deckCount}</span>
        <span className="pile-label">Deck<span className="sr-only">: {plural(deckCount, 'card')}</span></span>
      </div>
      <div className={`pile pile-graveyard ${top ? 'has-cards' : ''}`} title={top ? `Last sent: ${top.definition.name}` : undefined}>
        {top && <CardEmblem card={top.definition} size={18} />}
        <span className="pile-count tabular">{graveyard.length}</span>
        <span className="pile-label">
          GY
          <span className="sr-only">: {plural(graveyard.length, 'card')}{top ? `, most recent ${top.definition.name}` : ''}</span>
        </span>
      </div>
    </div>
  )
}

/** Life Points with a floating delta whenever the value changes. */
function LifeCounter({ name, lifePoints }: { name: string; lifePoints: number }) {
  const [shown, setShown] = useState(lifePoints)
  const [delta, setDelta] = useState<{ value: number; id: number } | null>(null)
  if (shown !== lifePoints) {
    // Adjusting state while rendering when a prop changes (no effect, no extra paint).
    setDelta({ value: lifePoints - shown, id: (delta?.id ?? 0) + 1 })
    setShown(lifePoints)
  }
  const share = Math.max(0, Math.min(1, lifePoints / STARTING_LIFE_POINTS))
  return (
    <div className={`life-counter ${lifePoints <= LOW_LIFE_POINTS ? 'is-low' : ''}`}>
      <span className="life-value tabular" aria-label={`${name}: ${lifePoints} life points`}>
        <small aria-hidden="true">LP</small>
        <span key={delta?.id ?? 0} className={delta ? 'life-number is-changed' : 'life-number'}>
          {lifePoints.toLocaleString()}
        </span>
        {delta && (
          <span key={`delta-${delta.id}`} className={`life-delta ${delta.value < 0 ? 'is-loss' : 'is-gain'}`} aria-hidden="true">
            {delta.value < 0 ? '−' : '+'}{Math.abs(delta.value).toLocaleString()}
          </span>
        )}
      </span>
      <span className="life-bar" aria-hidden="true"><i style={{ transform: `scaleX(${share})` }} /></span>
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
  showHandBacks = false,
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
  showHandBacks?: boolean
}) {
  const status = isSpectator
    ? active ? 'Active duelist' : 'Waiting'
    : active ? isOpponent ? 'Opponent’s turn' : 'Your turn' : isOpponent ? opponentDescription : 'Waiting'
  const initials = isSpectator ? isOpponent ? 'P2' : 'P1' : isOpponent ? name.trim().charAt(0).toUpperCase() || '?' : 'You'
  return (
    <div className={`player-status ${isOpponent ? 'is-opponent' : 'is-you'} ${active ? 'turn-active' : ''}`}>
      <div className="player-identity">
        <span className="avatar" aria-hidden="true">{initials}</span>
        <div>
          <strong>{name}</strong>
          <span className="player-turn-state">
            {active && <span className="turn-pip" aria-hidden="true" />}
            {status}
          </span>
        </div>
      </div>
      <LifeCounter name={name} lifePoints={lifePoints} />
      <div className="player-piles">
        <span className="pile-stat-deck" title="Cards left in Deck"><Stack aria-hidden="true" size={16} /><b className="tabular">{deckCount}</b><span className="pile-word">Deck</span></span>
        <span className="pile-stat-hand" title="Cards in hand"><HandPalm aria-hidden="true" size={16} /><b className="tabular">{handCount}</b><span className="pile-word">Hand</span></span>
        <span className="pile-stat-gy" title="Cards in Graveyard"><Skull aria-hidden="true" size={16} /><b className="tabular">{graveyardCount}</b><span className="pile-word">GY</span></span>
      </div>
      {showHandBacks && handCount > 0 && (
        <div className="opponent-hand" aria-hidden="true">
          {Array.from({ length: Math.min(handCount, 7) }, (_, index) => (
            <img key={index} className="hand-back" src={cardBackUrl} alt="" draggable={false} />
          ))}
        </div>
      )}
    </div>
  )
}

function PhaseTracker({ phase }: { phase: DuelPhase }) {
  const currentIndex = PHASES.findIndex((item) => item.phase === phase)
  return (
    <ol className="phase-tracker" aria-label="Turn phases">
      {PHASES.map((item, index) => {
        const current = index === currentIndex
        return (
          <li
            key={item.phase}
            className={current ? 'is-current' : index < currentIndex ? 'is-done' : ''}
            aria-current={current ? 'step' : undefined}
          >
            {item.label}
          </li>
        )
      })}
    </ol>
  )
}

function CardInspector({ definition, caption }: { definition: CardDefinition; caption: string }) {
  return (
    <div className={`card-inspector kind-${cardKind(definition)}`}>
      <CardEmblem card={definition} size={30} />
      <div className="inspector-body">
        <p className="eyebrow">{caption}</p>
        <strong>{definition.name}</strong>
        <span className="inspector-meta">
          Level {definition.level ?? '–'}
          {definition.attribute ? ` · ${definition.attribute}` : ''}
          {definition.race ? ` · ${definition.race}` : ''}
        </span>
        <span className="card-stats inspector-stats">
          <span><small>ATK</small>{definition.attack ?? 0}</span>
          <span><small>DEF</small>{definition.defense ?? 0}</span>
        </span>
      </div>
      {definition.description && <p className="inspector-text">{definition.description}</p>}
    </div>
  )
}

function ActionReason({ children }: { children: string }) {
  return (
    <p className="action-reason">
      <Info aria-hidden="true" size={16} />
      <span>{children}</span>
    </p>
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
  toolbar,
}: DuelBoardProps) {
  const [selectedHandUid, setSelectedHandUid] = useState<string | null>(null)
  const [selectedMonsterUid, setSelectedMonsterUid] = useState<string | null>(null)
  const [tributeUids, setTributeUids] = useState<string[]>([])
  const [hoverUid, setHoverUid] = useState<string | null>(null)
  const [pinnedUid, setPinnedUid] = useState<string | null>(null)
  const [confirmingSurrender, setConfirmingSurrender] = useState(false)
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

  // Cards whose faces this player can see, for the inspector.
  const visibleCards = new Map<string, CardDefinition>()
  for (const card of human.hand) visibleCards.set(card.uid, card.definition)
  for (const monster of human.monsters) visibleCards.set(monster.uid, monster.definition)
  for (const monster of opponent.monsters) {
    if (monster.position !== 'set') visibleCards.set(monster.uid, monster.definition)
  }
  const inspectCandidates: [string | null, string][] = [
    [hoverUid, 'Card details'],
    [selectedHandUid, 'Selected from your hand'],
    [selectedMonsterUid, 'Selected on your field'],
    [pinnedUid, 'Card details'],
  ]
  const inspected = inspectCandidates
    .map(([uid, caption]) => {
      const definition = uid ? visibleCards.get(uid) : undefined
      return definition ? { definition, caption } : null
    })
    .find((item) => item !== null)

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

  function hover(uid: string | null) {
    setHoverUid(uid)
  }

  const resultMessage = state.gameOver
    ? state.winner === null
      ? 'Draw game'
      : mode === 'spectator'
        ? `${state.players[state.winner].name} wins`
        : state.winner === 0 ? 'You win' : mode === 'online' ? 'Opponent wins' : 'AI wins'
    : null
  const resultTone = !state.gameOver
    ? null
    : state.winner === null ? 'draw' : mode === 'spectator' ? 'neutral' : state.winner === 0 ? 'win' : 'loss'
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
  const summonReason = selectedHandCard
    ? summonBlockReason(state, human.monsters.length, tributeRequired, tributeUids.length)
    : null
  const flipReason = selectedMonster?.position === 'set' && selectedMonster.summonedTurn === state.turn
    ? 'It was Set this turn. Flip it on a later turn.'
    : null
  const positionReason = selectedMonster && selectedMonster.position !== 'set'
    ? positionBlockReason(selectedMonster, state.turn)
    : null
  const attackReason = selectedMonster?.attackedTurn === state.turn
    ? 'This monster has already attacked this turn.'
    : null
  const activeSide = state.currentPlayer === 0 ? 'you' : 'opponent'
  // Once the duel is over neither side has the turn.
  const opponentActive = !state.gameOver && state.currentPlayer === 1
  const humanActive = !state.gameOver && state.currentPlayer === 0

  function canSummonCard(definition: CardDefinition): boolean {
    const tributes = getTributeCount(definition)
    return canMainAct && !state.normalSummonUsed &&
      tributes <= human.monsters.length && human.monsters.length - tributes < MONSTER_ZONES
  }

  return (
    <div className={`duel-page duel-mode-${mode} active-${activeSide} ${state.gameOver ? 'is-over' : ''}`}>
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

      {toolbar}

      <div className="duel-layout">
        <section className="duel-arena" aria-label="Duel field">
          <p className="sr-only">
            This mode uses Normal Monster rules. Spell, Trap, Field and Extra Deck zones are not in play.
          </p>
          <div className={`duel-side opponent-side ${opponentActive ? 'side-active' : ''}`}>
            <PlayerStatus
              name={opponent.name}
              lifePoints={opponent.lifePoints}
              deckCount={opponent.deck.length}
              graveyardCount={opponent.graveyard.length}
              handCount={opponent.hand.length}
              active={opponentActive}
              isOpponent
              isSpectator={mode === 'spectator'}
              opponentDescription={opponentTurnDescription}
              showHandBacks
            />
            <div className="field-grid">
              <Piles deckCount={opponent.deck.length} graveyard={opponent.graveyard} label={opponent.name} />
              <div className="field-rows">
                <div className="inactive-zones" aria-hidden="true">Spell &amp; Trap Zones · not used in Normal Monster rules</div>
                <MonsterRow
                  monsters={opponent.monsters}
                  owner={1}
                  state={state}
                  actionsEnabled={actionsEnabled}
                  hidden
                  selectedUid={selectedMonsterUid}
                  tributeUids={[]}
                  onSelect={chooseOpponentMonster}
                  onInspect={setPinnedUid}
                  onHover={hover}
                />
              </div>
            </div>
          </div>

          <div className={`duel-center-line ${resultTone ? `tone-${resultTone}` : ''}`}>
            {state.gameOver ? (
              <div className="duel-result" role="status">
                <span className="result-icon" aria-hidden="true">
                  {resultTone === 'win' ? <Trophy size={28} weight="fill" />
                    : resultTone === 'loss' ? <Skull size={28} weight="fill" />
                      : resultTone === 'draw' ? <Handshake size={28} weight="fill" /> : <Flag size={28} weight="fill" />}
                </span>
                <div className="result-copy">
                  <strong className="result-banner">{resultMessage}</strong>
                  <span>The duel ended on turn {state.turn}.</span>
                </div>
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
              <span key={`${state.turn}-${state.phase}`} className="phase-banner" aria-hidden="true">
                <b>Turn {state.turn}</b>
                <span>{formatPhase(state.phase)}</span>
              </span>
            )}
          </div>

          <div className={`duel-side player-side ${humanActive ? 'side-active' : ''}`}>
            <div className="field-grid">
              <div className="field-rows">
                <MonsterRow
                  monsters={human.monsters}
                  owner={0}
                  state={state}
                  actionsEnabled={actionsEnabled}
                  hidden={false}
                  selectedUid={tributeSelectionActive ? null : selectedMonsterUid}
                  tributeUids={tributeUids}
                  onSelect={chooseOwnMonster}
                  onInspect={setPinnedUid}
                  onHover={hover}
                />
                <div className="inactive-zones" aria-hidden="true">Spell &amp; Trap Zones · not used in Normal Monster rules</div>
              </div>
              <Piles deckCount={human.deck.length} graveyard={human.graveyard} label={human.name} />
            </div>
            <PlayerStatus
              name={human.name}
              lifePoints={human.lifePoints}
              deckCount={human.deck.length}
              graveyardCount={human.graveyard.length}
              handCount={human.hand.length}
              active={humanActive}
              isSpectator={mode === 'spectator'}
            />
            <div className="hand-zone">
              <div className="hand-header">
                <span>{mode === 'spectator' ? `${human.name}’s hand` : 'Your hand'} <b className="tabular">{human.hand.length}</b></span>
                {canMainAct && !selectedHandCard && <span className="hand-hint">Select a card to Summon or Set it</span>}
                {canAct && !canMainAct && <span className="hand-hint">Cards can be played in a Main Phase</span>}
              </div>
              <div className="player-hand" role="group" aria-label="Your hand">
                {human.hand.map((card, index) => {
                  const selected = selectedHandUid === card.uid
                  const playable = canSummonCard(card.definition)
                  return (
                    <button
                      type="button"
                      key={card.uid}
                      className={[
                        'hand-card',
                        `kind-${cardKind(card.definition)}`,
                        selected ? 'is-selected' : '',
                        playable ? 'is-playable' : '',
                      ].filter(Boolean).join(' ')}
                      style={{ '--i': index } as CSSProperties}
                      data-attribute={attributeKey(card.definition)}
                      onClick={() => canMainAct ? selectHandCard(card.uid) : setPinnedUid(card.uid)}
                      onPointerEnter={() => hover(card.uid)}
                      onPointerLeave={() => hover(null)}
                      onFocus={() => hover(card.uid)}
                      onBlur={() => hover(null)}
                      aria-label={[
                        card.definition.name,
                        card.definition.level ? `Level ${card.definition.level}` : null,
                        card.definition.attribute ?? null,
                        `${card.definition.attack ?? '?'} attack and ${card.definition.defense ?? '?'} defense`,
                        getTributeCount(card.definition) > 0 ? `needs ${plural(getTributeCount(card.definition), 'Tribute')}` : null,
                      ].filter(Boolean).join(', ')}
                      aria-pressed={canMainAct ? selected : undefined}
                      aria-description={canMainAct ? playable ? 'Can be Normal Summoned or Set now.' : 'Cannot be Summoned right now.' : undefined}
                    >
                      <DuelCardFace definition={card.definition} />
                      {getTributeCount(card.definition) > 0 && (
                        <span className="tribute-tag">{plural(getTributeCount(card.definition), 'Tribute')}</span>
                      )}
                    </button>
                  )
                })}
                {human.hand.length === 0 && <span className="hand-empty">No cards in hand</span>}
              </div>
            </div>
          </div>
        </section>

        <section className="duel-turn panel" aria-label="Turn status">
          <div className="phase-summary">
            <span className={`phase-dot ${canAct ? 'live' : ''}`} aria-hidden="true" />
            <div>
              <strong>{headline}</strong>
              <span>{resultMessage ? `Turn ${state.turn}` : `Turn ${state.turn} · ${formatPhase(state.phase)}`}</span>
            </div>
            {mode === 'online' && (
              <span className={`turn-clock tabular ${remainingSeconds !== null && remainingSeconds <= 30 && !state.gameOver ? 'urgent' : ''}`}>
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
            <p className={`summon-status ${state.normalSummonUsed ? 'is-used' : ''}`}>
              {state.normalSummonUsed ? 'Normal Summon used this turn' : 'Normal Summon available'}
            </p>
          )}
        </section>

        {!state.gameOver && (
          <section className="duel-controls panel" aria-label="Duel actions">
            {inspected ? (
              <CardInspector definition={inspected.definition} caption={inspected.caption} />
            ) : (
              <p className="inspector-empty">Point at, focus or tap a face-up card to read it here.</p>
            )}

            <div className="duel-actions">
              {selectedHandCard && (
                <>
                  {tributeRequired > 0 && (
                    <p className="tribute-hint" role="status">
                      Tribute {tributeRequired} monster{tributeRequired > 1 ? 's' : ''} from your field
                      <b className="tabular"> ({tributeUids.length}/{tributeRequired})</b>
                    </p>
                  )}
                  <div className="action-pair">
                    <button
                      type="button"
                      className="button button-primary"
                      disabled={!canMainAct || summonReason !== null}
                      onClick={() => actionSummon()}
                    >
                      <Sword aria-hidden="true" size={18} weight="bold" />
                      Normal Summon{tributeRequired > 0 ? ` · ${tributeRequired} Tribute` : ''}
                    </button>
                    <button
                      type="button"
                      className="button button-outline"
                      disabled={!canMainAct || summonReason !== null}
                      onClick={() => actionSummon(true)}
                    >
                      <Shield aria-hidden="true" size={18} /> Set face-down
                    </button>
                  </div>
                  {summonReason && <ActionReason>{summonReason}</ActionReason>}
                </>
              )}
              {selectedMonster && state.phase !== 'battle' && selectedMonster.position === 'set' && (
                <>
                  <button
                    type="button"
                    className="button button-primary"
                    disabled={!canMainAct || flipReason !== null}
                    onClick={() => {
                      onFlip(selectedMonster.uid)
                      setSelectedMonsterUid(null)
                    }}
                  >
                    Flip Summon
                  </button>
                  {flipReason && <ActionReason>{flipReason}</ActionReason>}
                </>
              )}
              {selectedMonster && state.phase !== 'battle' && selectedMonster.position !== 'set' && (
                <>
                  <button
                    type="button"
                    className="button button-outline"
                    disabled={!canMainAct || positionReason !== null}
                    onClick={() => onChangePosition(selectedMonster.uid)}
                  >
                    Change to {selectedMonster.position === 'attack' ? 'Defense' : 'Attack'} Position
                  </button>
                  {positionReason && <ActionReason>{`Position can’t change: ${positionReason}`}</ActionReason>}
                </>
              )}
              {state.phase === 'battle' && selectedMonster && selectedMonster.position !== 'attack' && (
                <ActionReason>Only Attack Position monsters can attack.</ActionReason>
              )}
              {state.phase === 'battle' && selectedMonster && selectedMonster.position === 'attack' && (
                opponent.monsters.length === 0 ? (
                  <>
                    <button
                      type="button"
                      className="button button-attack"
                      disabled={!canAct || attackReason !== null}
                      onClick={() => {
                        onAttack(selectedMonster.uid)
                        setSelectedMonsterUid(null)
                      }}
                    >
                      <Sword aria-hidden="true" size={18} weight="bold" /> Direct attack
                    </button>
                    {attackReason && <ActionReason>{attackReason}</ActionReason>}
                  </>
                ) : attackReason ? (
                  <ActionReason>{attackReason}</ActionReason>
                ) : (
                  <p className="helper-text attack-hint" role="status">
                    <Sword aria-hidden="true" size={16} weight="bold" /> Now select an opponent monster to attack it.
                  </p>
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
                className="button button-danger-quiet button-sm surrender-button"
                onClick={() => setConfirmingSurrender(true)}
              >
                <Flag aria-hidden="true" size={16} /> Surrender
              </button>
            )}
          </section>
        )}

        <section className="duel-log panel" aria-labelledby="duel-log-heading">
          <h2 id="duel-log-heading" className="log-heading">Duel log</h2>
          <ol role="log">
            {state.logs.slice(0, 8).map((entry, index) => <li key={`${state.turn}-${index}`}>{entry}</li>)}
          </ol>
        </section>
      </div>

      <ConfirmDialog
        open={confirmingSurrender && canSurrender}
        title="Surrender this duel?"
        description="Your opponent will be awarded the win. This cannot be undone."
        confirmLabel="Surrender"
        tone="danger"
        onCancel={() => setConfirmingSurrender(false)}
        onConfirm={() => {
          setConfirmingSurrender(false)
          onSurrender()
        }}
      />
    </div>
  )
}
