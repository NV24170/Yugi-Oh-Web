import { useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import {
  ArrowRight,
  CheckCircle,
  DownloadSimple,
  FilePlus,
  Lightning,
  MagnifyingGlass,
  Minus,
  Plus,
  Trash,
  UploadSimple,
  WarningCircle,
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
  { key: 'main', title: 'Main Deck', limit: 60 },
  { key: 'extra', title: 'Extra Deck', limit: 15 },
  { key: 'side', title: 'Side Deck', limit: 15 },
]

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

function sectionCount(deck: Deck, section: DeckSection): number {
  return deck[section].length
}

/** Groups a card into the broad kind used for its colour stripe (never colour alone: the type is also printed). */
function cardKind(card: CardDefinition): 'spell' | 'trap' | 'extra' | 'monster' {
  if (card.type.includes('Spell')) return 'spell'
  if (card.type.includes('Trap')) return 'trap'
  if (/Fusion|Synchro|XYZ|Link/.test(card.type)) return 'extra'
  return 'monster'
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
  const importRef = useRef<HTMLInputElement>(null)
  const tabRefs = useRef<Partial<Record<DeckSection, HTMLButtonElement | null>>>({})
  const validationIssues = validateDeck(deck)
  const supportIssues = getDuelSupportIssues(deck)
  const statistics = getDeckStatistics(deck)
  const canDuel = validationIssues.length === 0 && supportIssues.length === 0
  const sectionLimit = sections.find((item) => item.key === section)!.limit

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    onSearch({
      name: searchText,
      type: typeFilter,
      attribute: attributeFilter,
      level: levelFilter,
      race: raceFilter,
      archetype: archetypeFilter,
    })
  }

  function updateName(name: string) {
    onUpdateDeck({ ...deck, name: name.slice(0, DECK_NAME_MAX_LENGTH), updatedAt: Date.now() })
  }

  function addCard(card: CardDefinition) {
    if (
      cardCount(deck, card.id) >= getCardCopyLimit(card) ||
      sectionCount(deck, section) >= sectionLimit
    ) {
      return
    }
    onUpdateDeck({
      ...deck,
      [section]: [...deck[section], card],
      updatedAt: Date.now(),
    })
  }

  function removeCard(index: number) {
    onUpdateDeck({
      ...deck,
      [section]: deck[section].filter((_, cardIndex) => cardIndex !== index),
      updatedAt: Date.now(),
    })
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
  }

  function confirmDelete() {
    if (window.confirm(`Delete “${deck.name || 'Untitled deck'}”? This removes it from this device.`)) onDeleteDeck()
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

  return (
    <div className="studio-layout page page-wide">
      <section className="panel library-panel" aria-labelledby="card-search-heading">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Card database</p>
            <h2 id="card-search-heading">Card search</h2>
          </div>
          <span className="source-tag">via YGOPRODeck</span>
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
            <label className="field" htmlFor="card-type">
              <span className="field-label">Card type</span>
              <select id="card-type" value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)}>
                {cardTypes.map(([label, value]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>
          <div className="search-filters">
            <label className="field" htmlFor="card-attribute">
              <span className="field-label">Attribute</span>
              <select id="card-attribute" value={attributeFilter} onChange={(event) => setAttributeFilter(event.target.value)}>
                <option value="">Any</option>
                {attributes.map((attribute) => <option key={attribute} value={attribute}>{attribute}</option>)}
              </select>
            </label>
            <label className="field" htmlFor="card-level">
              <span className="field-label">Level</span>
              <select id="card-level" value={levelFilter} onChange={(event) => setLevelFilter(event.target.value)}>
                <option value="">Any</option>
                {monsterLevels.map((level) => <option key={level} value={level}>Level {level}</option>)}
              </select>
            </label>
            <label className="field" htmlFor="card-race">
              <span className="field-label">Race</span>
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
          <button className="button button-primary search-button" type="submit" disabled={searching}>
            {searching
              ? <><span className="spinner" aria-hidden="true" /> Searching…</>
              : <><MagnifyingGlass aria-hidden="true" size={18} weight="bold" /> Search</>}
          </button>
        </form>
        {searchError && (
          <p className="inline-error" role="alert">
            <WarningCircle aria-hidden="true" size={18} weight="fill" />
            {searchError} Check your connection and search again.
          </p>
        )}
        <div className="card-results" aria-busy={searching} aria-label="Search results">
          {searching && results.length === 0 && Array.from({ length: 4 }, (_, index) => (
            <div className="result-card skeleton" key={index} aria-hidden="true" />
          ))}
          {visibleResults.map((card) => {
            const copies = cardCount(deck, card.id)
            const atLimit =
              copies >= getCardCopyLimit(card) ||
              sectionCount(deck, section) >= sectionLimit
            return (
              <article className={`result-card kind-${cardKind(card)}`} key={card.id}>
                <div className="result-copy">
                  <h3>{card.name}</h3>
                  <p className="result-type">{card.type}</p>
                  <div className="result-badges">
                    {card.attribute && <span className="badge">{card.attribute}</span>}
                    {card.level !== undefined && <span className="badge">LV {card.level}</span>}
                    {card.race && <span className="badge">{card.race}</span>}
                    {card.tcgBanStatus && (
                      <span className={`badge banlist-tag ${card.tcgBanStatus.toLowerCase().replace('-', '')}`}>
                        TCG {card.tcgBanStatus}
                      </span>
                    )}
                    {copies > 0 && <span className="badge badge-owned">{copies} in deck</span>}
                  </div>
                  <p className="result-description">{card.description}</p>
                  {card.attack !== undefined && (
                    <p className="card-stats">
                      <span><small>ATK</small>{card.attack}</span>
                      <span><small>DEF</small>{card.defense ?? '—'}</span>
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  className="icon-button add-button"
                  aria-label={`Add ${card.name} to the ${section} deck`}
                  title={atLimit ? 'Copy limit or section limit reached' : `Add to ${section} deck`}
                  disabled={atLimit}
                  onClick={() => addCard(card)}
                >
                  <Plus aria-hidden="true" size={20} weight="bold" />
                </button>
              </article>
            )
          })}
          {results.length > visibleCount && (
            <div className="results-more">
              <span>Showing {visibleCount} of {results.length.toLocaleString()} cards</span>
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
            <div className="empty-state compact">
              <span className="empty-icon" aria-hidden="true"><MagnifyingGlass size={28} /></span>
              <p>Search the TCG card database to begin.</p>
              <button
                type="button"
                className="button button-quiet"
                onClick={() => onSearch({ name: '', type: 'Normal Monster' })}
              >
                Browse Normal Monsters
              </button>
            </div>
          )}
        </div>
        <p className="source-note">
          Card names and data provided by <a href="https://ygoprodeck.com/" target="_blank" rel="noreferrer">YGOPRODeck</a>.
          Results are cached on this device; artwork is not shown. Card artwork and trademarks remain with their respective owners.
        </p>
      </section>

      <section className="panel deck-panel" aria-labelledby="deck-editor-heading">
        <div className="panel-heading deck-heading">
          <div>
            <p className="eyebrow">Deck Studio</p>
            <h2 id="deck-editor-heading">Build your deck</h2>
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
            <button type="button" className="button button-quiet button-sm" onClick={() => exportDeck('json')}>
              <DownloadSimple aria-hidden="true" size={18} /> JSON
            </button>
            <button type="button" className="button button-quiet button-sm" onClick={() => exportDeck('ydk')}>
              <DownloadSimple aria-hidden="true" size={18} /> YDK
            </button>
            {decks.length > 1 && (
              <button type="button" className="button button-danger-quiet button-sm" onClick={confirmDelete}>
                <Trash aria-hidden="true" size={18} /> Delete
              </button>
            )}
          </div>
        </div>
        <div className="deck-name-row">
          <label className="field" htmlFor="deck-select">
            <span className="field-label">Current deck</span>
            <select id="deck-select" value={deck.id} onChange={(event) => onSelectDeck(event.target.value)}>
              {decks.map((item) => <option key={item.id} value={item.id}>{item.name || 'Untitled deck'}</option>)}
            </select>
          </label>
          <label className="field field-grow" htmlFor="deck-name">
            <span className="field-label">Deck name</span>
            <input
              id="deck-name"
              value={deck.name}
              maxLength={DECK_NAME_MAX_LENGTH}
              onChange={(event) => updateName(event.target.value)}
            />
          </label>
          <span className={`validation-chip ${canDuel ? 'is-valid' : 'is-invalid'}`} role="status">
            {canDuel
              ? <><CheckCircle aria-hidden="true" size={18} weight="fill" /> Ready for a practice duel</>
              : <><WarningCircle aria-hidden="true" size={18} weight="fill" /> Deck needs attention</>}
          </span>
        </div>
        <dl className="deck-statistics" aria-label="Deck statistics">
          <div><dt>Main · unique</dt><dd>{statistics.mainCount} · {statistics.uniqueMainCards}</dd></div>
          <div><dt>Extra</dt><dd>{statistics.extraCount}<small>/15</small></dd></div>
          <div><dt>Side</dt><dd>{statistics.sideCount}<small>/15</small></dd></div>
          <div><dt>Monster · Spell · Trap</dt><dd>{statistics.monsters} · {statistics.spells} · {statistics.traps}</dd></div>
          <div><dt>Average level</dt><dd>{statistics.averageLevel ?? '—'}</dd></div>
          <div><dt>Average ATK</dt><dd>{statistics.averageAttack?.toLocaleString() ?? '—'}</dd></div>
        </dl>
        {(validationIssues.length > 0 || supportIssues.length > 0) && (
          <div className="validation-notice">
            <ul>
              {validationIssues.map((issue) => <li key={issue}>{issue}</li>)}
              {supportIssues.map((issue) => <li key={issue}>{issue}</li>)}
            </ul>
            <p className="muted">
              The practice engine accepts only 40–60 Main Deck Normal Monsters.
              Copy limits use the TCG banlist data returned by the card database.
            </p>
          </div>
        )}
        <div className="deck-tabs" role="tablist" aria-label="Deck sections">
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
              className={`deck-tab ${section === item.key ? 'active' : ''}`}
              onClick={() => setSection(item.key)}
              onKeyDown={handleTabKey}
            >
              {item.title}<span>{deck[item.key].length}/{item.limit}</span>
            </button>
          ))}
        </div>
        <div
          className="deck-list"
          id="deck-section-panel"
          role="tabpanel"
          aria-labelledby={`deck-tab-${section}`}
        >
          {deck[section].map((card, index) => (
            <div className={`deck-row kind-${cardKind(card)}`} key={`${card.id}-${index}`}>
              <span className="deck-row-index">{String(index + 1).padStart(2, '0')}</span>
              <span className="deck-row-name">
                {card.name}
                <small>{card.type}{card.tcgBanStatus ? ` · TCG ${card.tcgBanStatus}` : ''}</small>
              </span>
              {card.attack !== undefined && <span className="deck-row-stat">{card.attack} / {card.defense ?? '—'}</span>}
              <button
                type="button"
                className="icon-button remove-button"
                aria-label={`Remove ${card.name} from the ${section} deck`}
                onClick={() => removeCard(index)}
              >
                <Minus aria-hidden="true" size={18} weight="bold" />
              </button>
            </div>
          ))}
          {deck[section].length === 0 && (
            <div className="empty-state">
              <span className="empty-icon" aria-hidden="true"><Plus size={28} /></span>
              <p>This section is empty.</p>
              <span>Search for cards and use the add button to put them here.</span>
            </div>
          )}
        </div>
        <div className="deck-footer">
          <span>{deck.main.length} main · {deck.extra.length} extra · {deck.side.length} side</span>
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
  )
}
