import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import {
  ArrowCounterClockwise,
  ArrowRight,
  CheckCircle,
  CloudCheck,
  DownloadSimple,
  FilePlus,
  Funnel,
  Lightning,
  MagnifyingGlass,
  Minus,
  Plus,
  Trash,
  UploadSimple,
  WarningCircle,
  X,
} from '@phosphor-icons/react'
import {
  exportYdkDeck,
  getCardCopyLimit,
  getDuelSupportIssues,
  getDeckStatistics,
  validateDeck,
  type Deck,
  type DeckSection,
} from '../domain/decks.ts'
import type { CardDefinition, CardSearch } from '../domain/cards.ts'
import {
  cardKind,
  countActiveFilters,
  formatRelativeTime,
  groupDeckSection,
  isMonsterCard,
  kindLabel,
} from '../domain/presentation.ts'
import { CardEmblem } from './CardVisual.tsx'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { useMediaQuery } from '../hooks/useMediaQuery.ts'

interface DeckBuilderProps {
  decks: Deck[]
  deck: Deck
  results: CardDefinition[]
  searching: boolean
  searchError: string
  onSelectDeck: (deckId: string) => void
  onUpdateDeck: (deck: Deck) => void
  onCreateDeck: () => void
  onDeleteDeck: () => void
  onSearch: (query: CardSearch) => void
  onBuildPracticeDeck: () => void
  onImport: (file: File) => void
  onStartDuel: () => void
}

const sections: { key: DeckSection; title: string; limit: number }[] = [
  { key: 'main', title: 'Main', limit: 60 },
  { key: 'extra', title: 'Extra', limit: 15 },
  { key: 'side', title: 'Side', limit: 15 },
]

const sectionTitle: Record<DeckSection, string> = {
  main: 'Main Deck',
  extra: 'Extra Deck',
  side: 'Side Deck',
}

const cardTypes = [
  ['All types', ''],
  ['Normal Monster', 'Normal Monster'],
  ['Effect Monster', 'Effect Monster'],
  ['Spell Card', 'Spell Card'],
  ['Trap Card', 'Trap Card'],
  ['Fusion Monster', 'Fusion Monster'],
  ['Synchro Monster', 'Synchro Monster'],
  ['XYZ Monster', 'XYZ Monster'],
  ['Link Monster', 'Link Monster'],
]

const attributes = ['EARTH', 'WATER', 'FIRE', 'WIND', 'LIGHT', 'DARK', 'DIVINE']
const monsterRaces = [
  'Aqua', 'Beast', 'Beast-Warrior', 'Creator God', 'Cyberse', 'Dinosaur', 'Divine-Beast',
  'Dragon', 'Fairy', 'Fiend', 'Fish', 'Illusion', 'Insect', 'Machine', 'Plant', 'Psychic',
  'Pyro', 'Reptile', 'Rock', 'Sea Serpent', 'Spellcaster', 'Thunder', 'Warrior', 'Winged Beast',
  'Wyrm', 'Zombie',
]
const monsterLevels = Array.from({ length: 13 }, (_, index) => String(index + 1))

/** Matches the server and database limit for deck names. */
const DECK_NAME_MAX_LENGTH = 80
const RESULTS_PAGE_SIZE = 30

function cardCount(deck: Deck, cardId: number): number {
  return [...deck.main, ...deck.extra, ...deck.side].filter((card) => card.id === cardId).length
}

function banlistClass(card: CardDefinition): string {
  return card.tcgBanStatus ? card.tcgBanStatus.toLowerCase().replace('-', '') : ''
}

/** Why a card cannot be added to the active section right now, or null when it can. */
function addBlockReason(deck: Deck, card: CardDefinition, section: DeckSection, sectionLimit: number): string | null {
  const limit = getCardCopyLimit(card)
  if (limit === 0) return 'Forbidden on the TCG banlist'
  if (cardCount(deck, card.id) >= limit) return `Copy limit reached (${limit} of ${limit})`
  if (deck[section].length >= sectionLimit) return `${sectionTitle[section]} is full (${sectionLimit} cards)`
  return null
}

function CardStats({ card }: { card: CardDefinition }) {
  if (card.attack === undefined) return null
  return (
    <span className="card-stats">
      <span><small>ATK</small>{card.attack}</span>
      <span><small>DEF</small>{card.defense ?? '—'}</span>
    </span>
  )
}

function CardPreview({
  card,
  deck,
  section,
  blockReason,
  onAdd,
  onRemove,
  onClose,
  headingId,
}: {
  card: CardDefinition
  deck: Deck
  section: DeckSection
  blockReason: string | null
  onAdd: () => void
  onRemove: () => void
  onClose?: () => void
  headingId: string
}) {
  const inSection = deck[section].filter((item) => item.id === card.id).length
  const inDeck = cardCount(deck, card.id)
  const limit = getCardCopyLimit(card)
  return (
    <article className={`card-preview kind-${cardKind(card)}`} aria-labelledby={headingId}>
      <div className="card-preview-face">
        <CardEmblem card={card} size={56} />
        <div className="card-preview-title">
          <p className="eyebrow">{kindLabel(card)}</p>
          <h3 id={headingId}>{card.name}</h3>
          <p className="card-preview-type">{card.type}</p>
        </div>
        {onClose && (
          <button type="button" className="icon-button card-preview-close" aria-label="Close card preview" onClick={onClose}>
            <X aria-hidden="true" size={18} weight="bold" />
          </button>
        )}
      </div>
      <dl className="card-preview-facts">
        {card.attribute && <div><dt>Attribute</dt><dd>{card.attribute}</dd></div>}
        {card.level !== undefined && <div><dt>{card.type.includes('XYZ') ? 'Rank' : card.type.includes('Link') ? 'Link' : 'Level'}</dt><dd>{card.level}</dd></div>}
        {card.race && <div><dt>{isMonsterCard(card) ? 'Monster type' : 'Property'}</dt><dd>{card.race}</dd></div>}
        {card.archetype && <div><dt>Archetype</dt><dd>{card.archetype}</dd></div>}
        {card.attack !== undefined && <div><dt>ATK / DEF</dt><dd className="tabular">{card.attack} / {card.defense ?? '—'}</dd></div>}
        <div>
          <dt>TCG status</dt>
          <dd>
            {card.tcgBanStatus
              ? <span className={`badge banlist-tag ${banlistClass(card)}`}>{card.tcgBanStatus}</span>
              : 'Unlimited'}
          </dd>
        </div>
      </dl>
      {card.description && <p className="card-preview-text">{card.description}</p>}
      <div className="card-preview-footer">
        <p className="card-preview-count tabular">
          {inDeck} of {limit} {limit === 1 ? 'copy' : 'copies'} in this deck
          {inSection > 0 && inSection !== inDeck ? ` · ${inSection} in ${sectionTitle[section]}` : ''}
        </p>
        <div className="card-preview-actions">
          <button
            type="button"
            className="button button-quiet"
            disabled={inSection === 0}
            onClick={onRemove}
          >
            <Minus aria-hidden="true" size={18} weight="bold" /> Remove one
          </button>
          <button
            type="button"
            className="button button-primary"
            disabled={blockReason !== null}
            onClick={onAdd}
            aria-describedby={blockReason ? `${headingId}-block` : undefined}
          >
            <Plus aria-hidden="true" size={18} weight="bold" /> Add to {sectionTitle[section]}
          </button>
        </div>
        {blockReason && <p className="helper-text" id={`${headingId}-block`}>{blockReason}</p>}
      </div>
    </article>
  )
}

export function DeckBuilder({
  decks,
  deck,
  results,
  searching,
  searchError,
  onSelectDeck,
  onUpdateDeck,
  onCreateDeck,
  onDeleteDeck,
  onSearch,
  onBuildPracticeDeck,
  onImport,
  onStartDuel,
}: DeckBuilderProps) {
  const [section, setSection] = useState<DeckSection>('main')
  // Render results in pages; the limit resets whenever a new result list arrives.
  const [resultLimit, setResultLimit] = useState({ source: results, count: RESULTS_PAGE_SIZE })
  const visibleCount = resultLimit.source === results ? resultLimit.count : RESULTS_PAGE_SIZE
  const visibleResults = results.slice(0, visibleCount)
  const [searchText, setSearchText] = useState('')
  const [typeFilter, setTypeFilter] = useState('')
  const [attributeFilter, setAttributeFilter] = useState('')
  const [levelFilter, setLevelFilter] = useState('')
  const [raceFilter, setRaceFilter] = useState('')
  const [archetypeFilter, setArchetypeFilter] = useState('')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [hasSearched, setHasSearched] = useState(false)
  const [previewCard, setPreviewCard] = useState<CardDefinition | null>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const [clock, setClock] = useState(() => Date.now())
  const importRef = useRef<HTMLInputElement>(null)
  const tabRefs = useRef<Partial<Record<DeckSection, HTMLButtonElement | null>>>({})
  const previewDialogRef = useRef<HTMLDialogElement>(null)
  const previewHeadingId = useId()
  const wideLayout = useMediaQuery('(min-width: 1180px)')
  const validationIssues = validateDeck(deck)
  const supportIssues = getDuelSupportIssues(deck)
  const statistics = getDeckStatistics(deck)
  const canDuel = validationIssues.length === 0 && supportIssues.length === 0
  const issueCount = validationIssues.length + supportIssues.length
  const sectionLimit = sections.find((item) => item.key === section)!.limit
  const groupedCards = groupDeckSection(deck[section])
  const activeFilters = countActiveFilters({
    type: typeFilter,
    attribute: attributeFilter,
    level: levelFilter,
    race: raceFilter,
    archetype: archetypeFilter,
  })

  // Keeps the "saved" timestamp current without re-rendering more than once a minute.
  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  // On narrow layouts the preview opens as a modal sheet; on wide layouts it has its own column.
  useEffect(() => {
    const dialog = previewDialogRef.current
    if (!dialog) return
    const shouldOpen = previewCard !== null && !wideLayout
    if (shouldOpen && !dialog.open) dialog.showModal()
    if (!shouldOpen && dialog.open) dialog.close()
  }, [previewCard, wideLayout])

  function runSearch(query: CardSearch) {
    setHasSearched(true)
    onSearch(query)
  }

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    runSearch({
      name: searchText,
      type: typeFilter,
      attribute: attributeFilter,
      level: levelFilter,
      race: raceFilter,
      archetype: archetypeFilter,
    })
  }

  function resetFilters() {
    setSearchText('')
    setTypeFilter('')
    setAttributeFilter('')
    setLevelFilter('')
    setRaceFilter('')
    setArchetypeFilter('')
  }

  function updateName(name: string) {
    onUpdateDeck({ ...deck, name: name.slice(0, DECK_NAME_MAX_LENGTH), updatedAt: Date.now() })
  }

  function addCard(card: CardDefinition) {
    const reason = addBlockReason(deck, card, section, sectionLimit)
    if (reason) {
      setAnnouncement(`${card.name} was not added. ${reason}.`)
      return
    }
    onUpdateDeck({
      ...deck,
      [section]: [...deck[section], card],
      updatedAt: Date.now(),
    })
    setAnnouncement(`Added ${card.name} to the ${sectionTitle[section]}. ${cardCount(deck, card.id) + 1} in deck.`)
  }

  function removeCard(index: number) {
    const removed = deck[section][index]
    onUpdateDeck({
      ...deck,
      [section]: deck[section].filter((_, cardIndex) => cardIndex !== index),
      updatedAt: Date.now(),
    })
    if (removed) setAnnouncement(`Removed one ${removed.name} from the ${sectionTitle[section]}.`)
  }

  function removeOne(card: CardDefinition) {
    const index = deck[section].map((item) => item.id).lastIndexOf(card.id)
    if (index >= 0) removeCard(index)
  }

  function exportDeck(format: 'json' | 'ydk') {
    const contents = format === 'ydk' ? exportYdkDeck(deck) : JSON.stringify(deck, null, 2)
    const mimeType = format === 'ydk' ? 'text/plain' : 'application/json'
    const blob = new Blob([contents], { type: mimeType })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${deck.name.trim().replace(/[^a-z0-9-_]+/gi, '-') || 'deck'}.${format}`
    link.click()
    URL.revokeObjectURL(url)
    setAnnouncement(`Exported ${deck.name || 'deck'} as ${format.toUpperCase()}.`)
  }

  function handleTabKey(event: KeyboardEvent<HTMLButtonElement>) {
    const index = sections.findIndex((item) => item.key === section)
    let next = -1
    if (event.key === 'ArrowRight') next = (index + 1) % sections.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + sections.length) % sections.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = sections.length - 1
    if (next < 0) return
    event.preventDefault()
    const key = sections[next].key
    setSection(key)
    tabRefs.current[key]?.focus()
  }

  const preview = previewCard && (
    <CardPreview
      card={previewCard}
      deck={deck}
      section={section}
      blockReason={addBlockReason(deck, previewCard, section, sectionLimit)}
      onAdd={() => addCard(previewCard)}
      onRemove={() => removeOne(previewCard)}
      onClose={wideLayout ? undefined : () => setPreviewCard(null)}
      headingId={previewHeadingId}
    />
  )

  return (
    <div className="studio page page-wide">
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>

      <div className="studio-layout">
        <section className="panel library-panel" aria-labelledby="card-search-heading">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Card library</p>
              <h2 id="card-search-heading">Find cards</h2>
            </div>
            <span className="source-tag">TCG data via YGOPRODeck</span>
          </div>

          <form className="search-form" onSubmit={submitSearch} role="search" aria-label="Card database">
            <div className="search-primary">
              <label className="field field-grow" htmlFor="card-search">
                <span className="field-label">Card name</span>
                <span className="input-with-icon">
                  <MagnifyingGlass aria-hidden="true" size={18} />
                  <input
                    id="card-search"
                    type="search"
                    value={searchText}
                    onChange={(event) => setSearchText(event.target.value)}
                    placeholder="e.g. Dragon"
                    enterKeyHint="search"
                  />
                </span>
              </label>
              <label className="field search-type" htmlFor="card-type">
                <span className="field-label">Card type</span>
                <select id="card-type" value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}>
                  {cardTypes.map(([label, value]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <button className="button button-primary search-button" type="submit" disabled={searching}>
                {searching
                  ? <><span className="spinner" aria-hidden="true" /> Searching…</>
                  : <><MagnifyingGlass aria-hidden="true" size={18} weight="bold" /> Search</>}
              </button>
            </div>

            <div className="filter-bar">
              <button
                type="button"
                className="button button-quiet button-sm filter-toggle"
                aria-expanded={filtersOpen}
                aria-controls="search-filters"
                onClick={() => setFiltersOpen((open) => !open)}
              >
                <Funnel aria-hidden="true" size={16} /> More filters
                {activeFilters > 0 && <span className="filter-count tabular">{activeFilters}</span>}
              </button>
              {(activeFilters > 0 || searchText) && (
                <button type="button" className="text-button reset-filters" onClick={resetFilters}>
                  <ArrowCounterClockwise aria-hidden="true" size={16} /> Reset filters
                </button>
              )}
            </div>

            <div id="search-filters" className={`search-filters ${filtersOpen ? 'is-open' : ''}`}>
              <label className="field" htmlFor="card-attribute">
                <span className="field-label">Attribute</span>
                <select id="card-attribute" value={attributeFilter} onChange={(event) => setAttributeFilter(event.target.value)}>
                  <option value="">Any</option>
                  {attributes.map((attribute) => <option key={attribute} value={attribute}>{attribute}</option>)}
                </select>
              </label>
              <label className="field" htmlFor="card-level">
                <span className="field-label">Level / Rank</span>
                <select id="card-level" value={levelFilter} onChange={(event) => setLevelFilter(event.target.value)}>
                  <option value="">Any</option>
                  {monsterLevels.map((level) => <option key={level} value={level}>{level}</option>)}
                </select>
              </label>
              <label className="field" htmlFor="card-race">
                <span className="field-label">Monster type</span>
                <select id="card-race" value={raceFilter} onChange={(event) => setRaceFilter(event.target.value)}>
                  <option value="">Any</option>
                  {monsterRaces.map((race) => <option key={race} value={race}>{race}</option>)}
                </select>
              </label>
              <label className="field" htmlFor="card-archetype">
                <span className="field-label">Archetype</span>
                <input
                  id="card-archetype"
                  value={archetypeFilter}
                  onChange={(event) => setArchetypeFilter(event.target.value)}
                  placeholder="Any"
                />
              </label>
            </div>
          </form>

          {searchError && (
            <p className="inline-error" role="alert">
              <WarningCircle aria-hidden="true" size={18} weight="fill" />
              <span>{searchError} Check your connection and search again.</span>
            </p>
          )}

          {results.length > 0 && (
            <div className="results-header">
              <span className="tabular"><b>{results.length.toLocaleString()}</b> cards</span>
              <span>Adding to <b>{sectionTitle[section]}</b></span>
            </div>
          )}

          <ul className="card-results" aria-busy={searching} aria-label="Search results">
            {searching && results.length === 0 && Array.from({ length: 8 }, (_, index) => (
              <li className="card-tile skeleton" key={index} aria-hidden="true" />
            ))}
            {visibleResults.map((card) => {
              const copies = cardCount(deck, card.id)
              const blockReason = addBlockReason(deck, card, section, sectionLimit)
              const selected = previewCard?.id === card.id
              return (
                <li className={`card-tile kind-${cardKind(card)} ${selected ? 'is-selected' : ''}`} key={card.id}>
                  <button
                    type="button"
                    className="card-tile-select"
                    aria-pressed={selected}
                    onClick={() => setPreviewCard(card)}
                    title={card.name}
                  >
                    <CardEmblem card={card} size={30} />
                    <span className="card-tile-name">{card.name}</span>
                    <span className="card-tile-type">
                      {[card.attribute, card.level !== undefined ? `LV ${card.level}` : null, card.race]
                        .filter(Boolean).join(' · ') || card.type}
                    </span>
                    <CardStats card={card} />
                    <span className="sr-only">{card.type}. Show details.</span>
                  </button>
                  <span className="card-tile-badges">
                    {card.tcgBanStatus && (
                      <span className={`badge banlist-tag ${banlistClass(card)}`}>{card.tcgBanStatus}</span>
                    )}
                    {copies > 0 && <span className="badge badge-owned tabular">×{copies}</span>}
                  </span>
                  <button
                    type="button"
                    className="icon-button card-tile-add"
                    aria-label={`Add ${card.name} to the ${sectionTitle[section]}`}
                    title={blockReason ?? `Add to ${sectionTitle[section]}`}
                    disabled={blockReason !== null}
                    onClick={() => addCard(card)}
                  >
                    <Plus aria-hidden="true" size={18} weight="bold" />
                  </button>
                </li>
              )
            })}
          </ul>

          {results.length > visibleCount && (
            <div className="results-more">
              <span className="tabular">Showing {visibleCount} of {results.length.toLocaleString()} cards</span>
              <button
                type="button"
                className="button button-quiet button-sm"
                onClick={() => setResultLimit({ source: results, count: visibleCount + RESULTS_PAGE_SIZE })}
              >
                Show {Math.min(RESULTS_PAGE_SIZE, results.length - visibleCount)} more
              </button>
            </div>
          )}

          {!searching && results.length === 0 && !searchError && (
            hasSearched ? (
              <div className="empty-state compact">
                <span className="empty-icon" aria-hidden="true"><MagnifyingGlass size={28} /></span>
                <p>No cards match this search.</p>
                <small>Try a shorter name or fewer filters. Names match partially, so “drag” finds every Dragon.</small>
                {(activeFilters > 0 || searchText) && (
                  <button type="button" className="button button-quiet" onClick={resetFilters}>
                    <ArrowCounterClockwise aria-hidden="true" size={18} /> Reset filters
                  </button>
                )}
              </div>
            ) : (
              <div className="empty-state compact">
                <span className="empty-icon" aria-hidden="true"><MagnifyingGlass size={28} /></span>
                <p>Search the TCG card database to begin.</p>
                <small>Practice duels use Normal Monsters, so that is a good place to start.</small>
                <button
                  type="button"
                  className="button button-quiet"
                  onClick={() => runSearch({ name: '', type: 'Normal Monster' })}
                >
                  Browse Normal Monsters
                </button>
              </div>
            )
          )}

          <p className="source-note">
            Card names and data provided by <a href="https://ygoprodeck.com/" target="_blank" rel="noreferrer">YGOPRODeck</a>.
            Results are cached on this device. Card artwork is not part of the card data, so cards show Aegis emblems instead.
          </p>
        </section>

        {wideLayout && (
          <aside className="panel preview-panel" aria-label="Card preview">
            {preview ?? (
              <div className="empty-state compact">
                <span className="empty-icon" aria-hidden="true"><Plus size={28} /></span>
                <p>Select a card to see its full text.</p>
                <small>Use the plus button on a card to add it straight to your deck.</small>
              </div>
            )}
          </aside>
        )}

        <section className="panel deck-panel" aria-labelledby="deck-editor-heading">
          <div className="deck-heading">
            <div className="deck-heading-title">
              <p className="eyebrow">Deck Studio</p>
              <h2 id="deck-editor-heading">Your deck</h2>
            </div>
            <div className="deck-toolbar" role="toolbar" aria-label="Deck actions">
              <button type="button" className="button button-quiet button-sm" onClick={onCreateDeck}>
                <FilePlus aria-hidden="true" size={18} /> New
              </button>
              <button type="button" className="button button-quiet button-sm" onClick={onBuildPracticeDeck} disabled={searching}>
                <Lightning aria-hidden="true" size={18} /> Quickstart
              </button>
              <button type="button" className="button button-quiet button-sm" onClick={() => importRef.current?.click()}>
                <UploadSimple aria-hidden="true" size={18} /> Import
              </button>
              <input
                ref={importRef}
                className="sr-only"
                type="file"
                tabIndex={-1}
                accept=".json,.ydk,application/json,text/plain"
                aria-label="Import JSON or YDK deck"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file) onImport(file)
                  event.target.value = ''
                }}
              />
              <button type="button" className="button button-quiet button-sm" onClick={() => exportDeck('ydk')}>
                <DownloadSimple aria-hidden="true" size={18} /> YDK
              </button>
              <button type="button" className="button button-quiet button-sm" onClick={() => exportDeck('json')}>
                <DownloadSimple aria-hidden="true" size={18} /> JSON
              </button>
              {decks.length > 1 && (
                <button type="button" className="button button-danger-quiet button-sm" onClick={() => setConfirmingDelete(true)}>
                  <Trash aria-hidden="true" size={18} /> Delete
                </button>
              )}
            </div>
          </div>

          <div className="deck-name-row">
            <label className="field" htmlFor="deck-select">
              <span className="field-label">Deck</span>
              <select id="deck-select" value={deck.id} onChange={(event) => onSelectDeck(event.target.value)}>
                {decks.map((item) => <option key={item.id} value={item.id}>{item.name || 'Untitled deck'}</option>)}
              </select>
            </label>
            <label className="field field-grow" htmlFor="deck-name">
              <span className="field-label">Name</span>
              <input
                id="deck-name"
                value={deck.name}
                maxLength={DECK_NAME_MAX_LENGTH}
                onChange={(event) => updateName(event.target.value)}
              />
            </label>
          </div>

          <div className="deck-status-row">
            <span className={`validation-chip ${canDuel ? 'is-valid' : 'is-invalid'}`} role="status">
              {canDuel
                ? <><CheckCircle aria-hidden="true" size={18} weight="fill" /> Ready for a practice duel</>
                : <><WarningCircle aria-hidden="true" size={18} weight="fill" /> {issueCount} issue{issueCount === 1 ? '' : 's'} to fix</>}
            </span>
            <span className="save-status">
              <CloudCheck aria-hidden="true" size={16} />
              Saved on this device · <time dateTime={new Date(deck.updatedAt).toISOString()}>{formatRelativeTime(deck.updatedAt, clock)}</time>
            </span>
          </div>

          <dl className="deck-statistics" aria-label="Deck statistics">
            <div><dt>Main</dt><dd className="tabular">{statistics.mainCount}<small>/60</small></dd></div>
            <div><dt>Extra</dt><dd className="tabular">{statistics.extraCount}<small>/15</small></dd></div>
            <div><dt>Side</dt><dd className="tabular">{statistics.sideCount}<small>/15</small></dd></div>
            <div><dt>Monster · Spell · Trap</dt><dd className="tabular">{statistics.monsters} · {statistics.spells} · {statistics.traps}</dd></div>
            <div><dt>Avg. level</dt><dd className="tabular">{statistics.averageLevel ?? '—'}</dd></div>
            <div><dt>Avg. ATK</dt><dd className="tabular">{statistics.averageAttack?.toLocaleString() ?? '—'}</dd></div>
          </dl>

          {issueCount > 0 && (
            <div className="validation-notice">
              <ul>
                {validationIssues.map((issue) => <li key={issue}>{issue}</li>)}
                {supportIssues.map((issue) => <li key={issue}>{issue}</li>)}
              </ul>
              <p className="muted">
                The practice engine accepts 40–60 Main Deck Normal Monsters. Copy limits follow the TCG banlist data from the card database.
              </p>
            </div>
          )}

          <div className="segmented deck-tabs" role="tablist" aria-label="Deck sections">
            {sections.map((item) => (
              <button
                key={item.key}
                ref={(element) => { tabRefs.current[item.key] = element }}
                id={`deck-tab-${item.key}`}
                type="button"
                role="tab"
                aria-selected={section === item.key}
                aria-controls="deck-section-panel"
                tabIndex={section === item.key ? 0 : -1}
                className={`deck-tab tab-${item.key}`}
                onClick={() => setSection(item.key)}
                onKeyDown={handleTabKey}
              >
                {item.title}
                <span className="count">{deck[item.key].length}<span className="sr-only"> of {item.limit}</span></span>
              </button>
            ))}
          </div>

          <div
            className="deck-list"
            id="deck-section-panel"
            role="tabpanel"
            aria-labelledby={`deck-tab-${section}`}
          >
            {groupedCards.length > 0 && (
              <ul>
                {groupedCards.map(({ card, count, lastIndex }) => {
                  const blockReason = addBlockReason(deck, card, section, sectionLimit)
                  return (
                    <li className={`deck-row kind-${cardKind(card)} ${previewCard?.id === card.id ? 'is-selected' : ''}`} key={card.id}>
                      <span className="deck-row-count tabular" aria-label={`${count} ${count === 1 ? 'copy' : 'copies'}`}>{count}×</span>
                      <button type="button" className="deck-row-name" onClick={() => setPreviewCard(card)}>
                        {card.name}
                        <small>
                          {card.type}
                          {card.tcgBanStatus ? ` · TCG ${card.tcgBanStatus}` : ''}
                        </small>
                      </button>
                      {card.attack !== undefined && (
                        <span className="deck-row-stat tabular">{card.attack}<small>/</small>{card.defense ?? '—'}</span>
                      )}
                      <span className="deck-row-actions">
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`Remove one ${card.name} from the ${sectionTitle[section]}`}
                          onClick={() => removeCard(lastIndex)}
                        >
                          <Minus aria-hidden="true" size={16} weight="bold" />
                        </button>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`Add another ${card.name} to the ${sectionTitle[section]}`}
                          title={blockReason ?? undefined}
                          disabled={blockReason !== null}
                          onClick={() => addCard(card)}
                        >
                          <Plus aria-hidden="true" size={16} weight="bold" />
                        </button>
                      </span>
                    </li>
                  )
                })}
              </ul>
            )}
            {deck[section].length === 0 && (
              <div className="empty-state">
                <span className="empty-icon" aria-hidden="true"><Plus size={28} /></span>
                <p>The {sectionTitle[section]} is empty.</p>
                <small>While this tab is open, cards you add from the library go to the {sectionTitle[section]}.</small>
              </div>
            )}
          </div>

          <div className="deck-footer">
            <span className="tabular">{deck.main.length} main · {deck.extra.length} extra · {deck.side.length} side</span>
            <button
              type="button"
              className="button button-primary duel-button"
              disabled={!canDuel}
              onClick={onStartDuel}
              aria-describedby={!canDuel ? 'deck-duel-hint' : undefined}
            >
              Enter practice duel <ArrowRight aria-hidden="true" size={18} weight="bold" />
            </button>
            {!canDuel && <span id="deck-duel-hint" className="sr-only">Fix the deck issues listed above to start a duel.</span>}
          </div>
        </section>
      </div>

      {!wideLayout && (
        <dialog
          ref={previewDialogRef}
          className="preview-sheet"
          aria-labelledby={previewHeadingId}
          onCancel={(event) => {
            event.preventDefault()
            setPreviewCard(null)
          }}
          onClick={(event) => {
            if (event.target === event.currentTarget) setPreviewCard(null)
          }}
        >
          {preview}
        </dialog>
      )}

      <ConfirmDialog
        open={confirmingDelete}
        title="Delete this deck?"
        description={`“${deck.name || 'Untitled deck'}” will be removed from this device. This cannot be undone.`}
        confirmLabel="Delete deck"
        tone="danger"
        onCancel={() => setConfirmingDelete(false)}
        onConfirm={() => {
          setConfirmingDelete(false)
          onDeleteDeck()
        }}
      />
    </div>
  )
}
