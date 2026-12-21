import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import {
  ArrowCounterClockwise,
  ArrowRight,
  ArrowSquareOut,
  Books,
  CheckCircle,
  CloudCheck,
  DownloadSimple,
  FilePlus,
  Funnel,
  Lightning,
  MagnifyingGlass,
  Minus,
  Plus,
  Stack,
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
  CARD_SORT_OPTIONS,
  cardKind,
  countActiveFilters,
  formatRelativeTime,
  groupDeckSection,
  kindLabel,
  levelLabel,
  officialCardUrl,
  sortCards,
  type CardSortKey,
} from '../domain/presentation.ts'
import { CardFace, CardThumb } from './CardVisual.tsx'
import { ConfirmDialog } from './ConfirmDialog.tsx'
import { useMediaQuery } from '../hooks/useMediaQuery.ts'
import cardBackUrl from '../assets/svg/card-back-aegis.svg'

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

const sectionLimit: Record<DeckSection, number> = { main: 60, extra: 15, side: 15 }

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
const RESULTS_PAGE_SIZE = 40

function cardCount(deck: Deck, cardId: number): number {
  return [...deck.main, ...deck.extra, ...deck.side].filter((card) => card.id === cardId).length
}

function banlistClass(card: CardDefinition): string {
  return card.tcgBanStatus ? card.tcgBanStatus.toLowerCase().replace('-', '') : ''
}

/** Why a card cannot be added to a section right now, or null when it can. */
function addBlockReason(deck: Deck, card: CardDefinition, section: DeckSection): string | null {
  const limit = getCardCopyLimit(card)
  if (limit === 0) return 'Forbidden on the TCG banlist'
  if (cardCount(deck, card.id) >= limit) return `Copy limit reached (${limit} of ${limit})`
  if (deck[section].length >= sectionLimit[section]) return `${sectionTitle[section]} is full (${sectionLimit[section]} cards)`
  return null
}

/** Moves focus between card rows with the arrow keys; on wide screens the preview follows. */
function moveRowFocus(event: KeyboardEvent<HTMLElement>, selectOnMove: boolean) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.archive-row-select')]
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
  if (index < 0) return
  event.preventDefault()
  const next = buttons[Math.min(buttons.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)))]
  next.focus()
  if (selectOnMove) next.click()
}

function ListHead() {
  return (
    <div className="archive-list-head" aria-hidden="true">
      <span>Card</span>
      <span>ATK / DEF</span>
      <span className="archive-counts-head"><span>Main</span><span>Extra</span><span>Side</span></span>
      <span />
    </div>
  )
}

function ArchiveRow({
  card,
  deck,
  selected,
  onSelect,
  children,
}: {
  card: CardDefinition
  deck: Deck
  selected: boolean
  onSelect: () => void
  children: ReactNode
}) {
  const counts = sections.map((item) => deck[item.key].filter((entry) => entry.id === card.id).length)
  const total = counts[0] + counts[1] + counts[2]
  const meta = [card.attribute, levelLabel(card), card.race].filter(Boolean).join(' · ') || card.type
  return (
    <li className={`archive-row kind-${cardKind(card)}${selected ? ' is-selected' : ''}`}>
      <button type="button" className="archive-row-select" aria-pressed={selected} onClick={onSelect}>
        <CardThumb card={card} />
        <span className="archive-row-main">
          <span className="archive-row-name">
            {card.name}
            {card.tcgBanStatus && <span className={`badge banlist-tag ${banlistClass(card)}`}>{card.tcgBanStatus}</span>}
          </span>
          <span className="archive-row-meta">{meta}</span>
        </span>
        <span className="archive-row-stats tabular">
          {card.attack !== undefined
            ? <>{card.attack}<small>/</small>{card.defense ?? '—'}</>
            : <small>{kindLabel(card)}</small>}
        </span>
      </button>
      <span className="archive-row-counts tabular">
        <span className="sr-only">In this deck: {counts[0]} Main, {counts[1]} Extra, {counts[2]} Side.</span>
        {counts.map((count, index) => (
          <span key={sections[index].key} className={count > 0 ? 'has-copies' : undefined} aria-hidden="true">{count}</span>
        ))}
        {total > 0 && <span className="archive-row-total" aria-hidden="true">×{total}</span>}
      </span>
      <span className="archive-row-actions">{children}</span>
    </li>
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
    <article className="card-preview" aria-labelledby={headingId}>
      {onClose && (
        <button type="button" className="icon-button card-preview-close" aria-label="Close card details" onClick={onClose}>
          <X aria-hidden="true" size={18} weight="bold" />
        </button>
      )}
      <CardFace card={card} headingId={headingId} />
      <dl className="card-preview-facts">
        <div>
          <dt>In this deck</dt>
          <dd className="tabular">{inDeck} of {limit} {limit === 1 ? 'copy' : 'copies'}</dd>
        </div>
        <div>
          <dt>TCG status</dt>
          <dd>
            {card.tcgBanStatus
              ? <span className={`badge banlist-tag ${banlistClass(card)}`}>{card.tcgBanStatus}</span>
              : 'Unlimited'}
          </dd>
        </div>
        {card.archetype && <div><dt>Archetype</dt><dd>{card.archetype}</dd></div>}
        <div><dt>Card ID</dt><dd className="tabular">{card.id}</dd></div>
      </dl>
      <a className="button button-quiet card-official-link" href={officialCardUrl(card)} target="_blank" rel="noopener noreferrer">
        View official card <ArrowSquareOut aria-hidden="true" size={16} weight="bold" />
        <span className="sr-only">(opens YGOPRODeck in a new tab)</span>
      </a>
      {card.description && (
        <div className="card-lore" tabIndex={0} role="region" aria-label={`${card.name} card text`}>
          {card.description}
        </div>
      )}
      <div className="card-preview-actions">
        <button type="button" className="button button-quiet" disabled={inSection === 0} onClick={onRemove}>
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
  const [listView, setListView] = useState<'catalog' | 'deck'>('catalog')
  const [sortKey, setSortKey] = useState<CardSortKey>('database')
  const sortedResults = useMemo(() => sortCards(results, sortKey), [results, sortKey])
  // Render results in pages; the limit resets whenever a new result list arrives.
  const [resultLimit, setResultLimit] = useState({ source: results, count: RESULTS_PAGE_SIZE })
  const visibleCount = resultLimit.source === results ? resultLimit.count : RESULTS_PAGE_SIZE
  const visibleResults = sortedResults.slice(0, visibleCount)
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
  const sectionRefs = useRef<Partial<Record<DeckSection, HTMLButtonElement | null>>>({})
  const previewDialogRef = useRef<HTMLDialogElement>(null)
  const previewHeadingId = useId()
  const wideLayout = useMediaQuery('(min-width: 1024px)')
  const validationIssues = validateDeck(deck)
  const supportIssues = getDuelSupportIssues(deck)
  const statistics = getDeckStatistics(deck)
  const canDuel = validationIssues.length === 0 && supportIssues.length === 0
  const issueCount = validationIssues.length + supportIssues.length
  const deckSize = deck.main.length + deck.extra.length + deck.side.length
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

  // On narrow layouts the card details open as a modal sheet; on wide layouts they have their own panel.
  useEffect(() => {
    const dialog = previewDialogRef.current
    if (!dialog) return
    const shouldOpen = previewCard !== null && !wideLayout
    if (shouldOpen && !dialog.open) dialog.showModal()
    if (!shouldOpen && dialog.open) dialog.close()
  }, [previewCard, wideLayout])

  function runSearch(query: CardSearch) {
    setHasSearched(true)
    setListView('catalog')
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

  function addCard(card: CardDefinition, target: DeckSection = section) {
    const reason = addBlockReason(deck, card, target)
    if (reason) {
      setAnnouncement(`${card.name} was not added. ${reason}.`)
      return
    }
    onUpdateDeck({
      ...deck,
      [target]: [...deck[target], card],
      updatedAt: Date.now(),
    })
    setAnnouncement(`Added ${card.name} to the ${sectionTitle[target]}. ${cardCount(deck, card.id) + 1} in deck.`)
  }

  function removeCard(index: number, target: DeckSection = section) {
    const removed = deck[target][index]
    onUpdateDeck({
      ...deck,
      [target]: deck[target].filter((_, cardIndex) => cardIndex !== index),
      updatedAt: Date.now(),
    })
    if (removed) setAnnouncement(`Removed one ${removed.name} from the ${sectionTitle[target]}.`)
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

  function handleSectionKey(event: KeyboardEvent<HTMLButtonElement>) {
    const index = sections.findIndex((item) => item.key === section)
    let next = -1
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % sections.length
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + sections.length) % sections.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = sections.length - 1
    if (next < 0) return
    event.preventDefault()
    const key = sections[next].key
    setSection(key)
    sectionRefs.current[key]?.focus()
  }

  const preview = previewCard && (
    <CardPreview
      card={previewCard}
      deck={deck}
      section={section}
      blockReason={addBlockReason(deck, previewCard, section)}
      onAdd={() => addCard(previewCard)}
      onRemove={() => removeOne(previewCard)}
      onClose={wideLayout ? undefined : () => setPreviewCard(null)}
      headingId={previewHeadingId}
    />
  )

  return (
    <div className="archive page page-wide">
      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>

      <header className="archive-bar" aria-labelledby="archive-heading">
        <div className="archive-bar-deck">
          <h1 id="archive-heading" className="archive-title">Deck Studio</h1>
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

        <div className="archive-bar-sections">
          <span className="field-label" id="section-picker-label">Add cards to</span>
          <div className="section-picker" role="radiogroup" aria-labelledby="section-picker-label">
            {sections.map((item) => (
              <button
                key={item.key}
                ref={(element) => { sectionRefs.current[item.key] = element }}
                type="button"
                role="radio"
                aria-checked={section === item.key}
                tabIndex={section === item.key ? 0 : -1}
                className={`section-counter tab-${item.key}`}
                onClick={() => setSection(item.key)}
                onKeyDown={handleSectionKey}
              >
                <span className="section-counter-label">{item.title}</span>
                <span className="section-counter-value tabular">
                  {deck[item.key].length}<small>/{item.limit}</small>
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="archive-bar-actions">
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
          <div className="archive-bar-status">
            <span className={`validation-chip ${canDuel ? 'is-valid' : 'is-invalid'}`} role="status">
              {canDuel
                ? <><CheckCircle aria-hidden="true" size={18} weight="fill" /> Ready to duel</>
                : <><WarningCircle aria-hidden="true" size={18} weight="fill" /> {issueCount} issue{issueCount === 1 ? '' : 's'} to fix</>}
            </span>
            <span className="save-status">
              <CloudCheck aria-hidden="true" size={16} />
              Saved on this device · <time dateTime={new Date(deck.updatedAt).toISOString()}>{formatRelativeTime(deck.updatedAt, clock)}</time>
            </span>
            <button
              type="button"
              className="button button-primary duel-button"
              disabled={!canDuel}
              onClick={onStartDuel}
              aria-describedby={!canDuel ? 'deck-duel-hint' : undefined}
            >
              Practice duel <ArrowRight aria-hidden="true" size={18} weight="bold" />
            </button>
            {!canDuel && <span id="deck-duel-hint" className="sr-only">Fix the deck issues in the deck list to start a duel.</span>}
          </div>
        </div>
      </header>

      <div className="archive-layout">
        {wideLayout && (
          <aside className="archive-preview" aria-labelledby="selected-card-heading">
            <h2 id="selected-card-heading" className="sr-only">Selected card</h2>
            {preview ?? (
              <div className="archive-preview-empty">
                <img src={cardBackUrl} alt="" width={180} height={261} />
                <p>Select a card to read it here.</p>
                <small>In a list, the up and down arrow keys move between cards.</small>
              </div>
            )}
          </aside>
        )}

        <section className="archive-collection" aria-label="Card lists">
          <div className="archive-tabs" role="tablist" aria-label="Card lists">
            <button
              type="button"
              role="tab"
              id="archive-tab-catalog"
              aria-selected={listView === 'catalog'}
              aria-controls="archive-catalog"
              tabIndex={listView === 'catalog' ? 0 : -1}
              onClick={() => setListView('catalog')}
              onKeyDown={(event) => {
                if (event.key === 'ArrowRight') {
                  setListView('deck')
                  document.getElementById('archive-tab-deck')?.focus()
                }
              }}
            >
              <Books aria-hidden="true" size={18} /> Card catalog
              <span className="count tabular">{results.length.toLocaleString()}</span>
            </button>
            <button
              type="button"
              role="tab"
              id="archive-tab-deck"
              aria-selected={listView === 'deck'}
              aria-controls="archive-deck"
              tabIndex={listView === 'deck' ? 0 : -1}
              onClick={() => setListView('deck')}
              onKeyDown={(event) => {
                if (event.key === 'ArrowLeft') {
                  setListView('catalog')
                  document.getElementById('archive-tab-catalog')?.focus()
                }
              }}
            >
              <Stack aria-hidden="true" size={18} /> Deck list
              <span className="count tabular">{deckSize}</span>
            </button>
          </div>

          <div
            id="archive-catalog"
            className="archive-view archive-catalog"
            role="tabpanel"
            aria-labelledby="archive-tab-catalog"
            hidden={listView !== 'catalog'}
          >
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
                <span className="tabular"><b>{results.length.toLocaleString()}</b> cards · adding to <b>{sectionTitle[section]}</b></span>
                <label className="results-sort" htmlFor="card-sort">
                  <span>Sort</span>
                  <select id="card-sort" value={sortKey} onChange={(event) => setSortKey(event.target.value as CardSortKey)}>
                    {CARD_SORT_OPTIONS.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
                  </select>
                </label>
              </div>
            )}

            {(results.length > 0 || searching) && <ListHead />}
            <ul
              className="archive-list"
              aria-busy={searching}
              aria-label="Search results"
              onKeyDown={(event) => moveRowFocus(event, wideLayout)}
            >
              {searching && results.length === 0 && Array.from({ length: 8 }, (_, index) => (
                <li className="archive-row skeleton" key={index} aria-hidden="true" />
              ))}
              {visibleResults.map((card) => {
                const blockReason = addBlockReason(deck, card, section)
                return (
                  <ArchiveRow
                    key={card.id}
                    card={card}
                    deck={deck}
                    selected={previewCard?.id === card.id}
                    onSelect={() => setPreviewCard(card)}
                  >
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Add ${card.name} to the ${sectionTitle[section]}`}
                      title={blockReason ?? `Add to ${sectionTitle[section]}`}
                      disabled={blockReason !== null}
                      onClick={() => addCard(card)}
                    >
                      <Plus aria-hidden="true" size={18} weight="bold" />
                    </button>
                  </ArchiveRow>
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
              Results are cached on this device. The card data includes no artwork, so each card shows an original pattern generated from its ID.
            </p>
          </div>

          <div
            id="archive-deck"
            className="archive-view archive-decklist"
            role="tabpanel"
            aria-labelledby="archive-tab-deck"
            hidden={listView !== 'deck'}
          >
            <dl className="deck-statistics" aria-label="Deck statistics">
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

            <div onKeyDown={(event) => moveRowFocus(event, wideLayout)}>
              {sections.map((item) => {
                const groups = groupDeckSection(deck[item.key])
                return (
                  <section className={`archive-deck-section tab-${item.key}`} key={item.key} aria-labelledby={`deck-section-${item.key}`}>
                    <h2 id={`deck-section-${item.key}`} className="archive-section-title">
                      {sectionTitle[item.key]}
                      <span className="tabular">{deck[item.key].length} / {item.limit}</span>
                    </h2>
                    {groups.length > 0 ? (
                      <>
                        <ListHead />
                        <ul className="archive-list">
                          {groups.map(({ card, lastIndex }) => {
                            const blockReason = addBlockReason(deck, card, item.key)
                            return (
                              <ArchiveRow
                                key={card.id}
                                card={card}
                                deck={deck}
                                selected={previewCard?.id === card.id}
                                onSelect={() => setPreviewCard(card)}
                              >
                                <button
                                  type="button"
                                  className="icon-button"
                                  aria-label={`Remove one ${card.name} from the ${sectionTitle[item.key]}`}
                                  onClick={() => removeCard(lastIndex, item.key)}
                                >
                                  <Minus aria-hidden="true" size={16} weight="bold" />
                                </button>
                                <button
                                  type="button"
                                  className="icon-button"
                                  aria-label={`Add another ${card.name} to the ${sectionTitle[item.key]}`}
                                  title={blockReason ?? undefined}
                                  disabled={blockReason !== null}
                                  onClick={() => addCard(card, item.key)}
                                >
                                  <Plus aria-hidden="true" size={16} weight="bold" />
                                </button>
                              </ArchiveRow>
                            )
                          })}
                        </ul>
                      </>
                    ) : (
                      <p className="archive-section-empty">
                        Empty. Choose {item.title} under “Add cards to”, then add cards from the catalog.
                      </p>
                    )}
                  </section>
                )
              })}
            </div>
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
