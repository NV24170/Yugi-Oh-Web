import { useRef, useState, type FormEvent } from 'react'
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

function cardCount(deck: Deck, cardId: number): number {
  return [...deck.main, ...deck.extra, ...deck.side].filter((card) => card.id === cardId).length
}

function sectionCount(deck: Deck, section: DeckSection): number {
  return deck[section].length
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
  const [searchText, setSearchText] = useState('')
  const [typeFilter, setTypeFilter] = useState('')
  const [attributeFilter, setAttributeFilter] = useState('')
  const [levelFilter, setLevelFilter] = useState('')
  const [raceFilter, setRaceFilter] = useState('')
  const [archetypeFilter, setArchetypeFilter] = useState('')
  const importRef = useRef<HTMLInputElement>(null)
  const validationIssues = validateDeck(deck)
  const supportIssues = getDuelSupportIssues(deck)
  const statistics = getDeckStatistics(deck)
  const canDuel = validationIssues.length === 0 && supportIssues.length === 0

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
    onUpdateDeck({ ...deck, name, updatedAt: Date.now() })
  }

  function addCard(card: CardDefinition) {
    if (
      cardCount(deck, card.id) >= getCardCopyLimit(card) ||
      sectionCount(deck, section) >= sections.find((item) => item.key === section)!.limit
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

  return (
    <div className="studio-layout">
      <section className="panel library-panel" aria-label="Card database">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">DATABASE</p>
            <h2>Card search</h2>
          </div>
          <span className="source-tag">YGOPRODeck</span>
        </div>
        <form className="search-form" onSubmit={submitSearch}>
          <label className="sr-only" htmlFor="card-search">Search card names</label>
          <input
            id="card-search"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            placeholder="Search a card name"
            enterKeyHint="search"
          />
          <label className="sr-only" htmlFor="card-type">Card type</label>
          <select
            id="card-type"
            value={typeFilter}
            onChange={(event) => setTypeFilter(event.target.value)}
          >
            {cardTypes.map(([label, value]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <button className="button button-primary search-button" type="submit" disabled={searching}>
            {searching ? 'Searching…' : 'Search'}
          </button>
          <div className="search-filters">
            <label className="sr-only" htmlFor="card-attribute">Attribute</label>
            <select id="card-attribute" value={attributeFilter} onChange={(event) => setAttributeFilter(event.target.value)}>
              <option value="">All attributes</option>
              {attributes.map((attribute) => <option key={attribute} value={attribute}>{attribute}</option>)}
            </select>
            <label className="sr-only" htmlFor="card-level">Monster level</label>
            <select id="card-level" value={levelFilter} onChange={(event) => setLevelFilter(event.target.value)}>
              <option value="">Any level</option>
              {monsterLevels.map((level) => <option key={level} value={level}>Level {level}</option>)}
            </select>
            <label className="sr-only" htmlFor="card-race">Monster race</label>
            <select id="card-race" value={raceFilter} onChange={(event) => setRaceFilter(event.target.value)}>
              <option value="">All races</option>
              {monsterRaces.map((race) => <option key={race} value={race}>{race}</option>)}
            </select>
            <label className="sr-only" htmlFor="card-archetype">Archetype</label>
            <input
              id="card-archetype"
              value={archetypeFilter}
              onChange={(event) => setArchetypeFilter(event.target.value)}
              placeholder="Archetype"
            />
          </div>
        </form>
        <p className="helper-text">
          Filter by attribute, level, race, or archetype. Results are cached on this device; artwork is omitted.
        </p>
        {searchError && <p className="inline-error" role="alert">{searchError}</p>}
        <div className="card-results" aria-live="polite">
          {results.map((card) => {
            const copies = cardCount(deck, card.id)
            const atLimit =
              copies >= getCardCopyLimit(card) ||
              sectionCount(deck, section) >= sections.find((item) => item.key === section)!.limit
            return (
              <article className="result-card" key={card.id}>
                <div className="card-mark" aria-hidden="true">
                  {card.type.includes('Monster') ? '✦' : card.type.includes('Spell') ? '◇' : '◈'}
                </div>
                <div className="result-copy">
                  <h3>{card.name}</h3>
                  <p>{card.type}{card.attribute ? ` · ${card.attribute}` : ''}</p>
                  {card.tcgBanStatus && (
                    <span className={`banlist-tag ${card.tcgBanStatus.toLowerCase().replace('-', '')}`}>
                      TCG {card.tcgBanStatus}
                    </span>
                  )}
                  <p className="result-description">{card.description}</p>
                  {card.attack !== undefined && (
                    <p className="card-stats">
                      {card.level !== undefined && `★ ${card.level}　`}
                      ATK {card.attack} / DEF {card.defense ?? '—'}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  className="icon-button add-button"
                  aria-label={`Add ${card.name} to ${section} deck`}
                  title={atLimit ? 'Copy limit or section limit reached' : `Add to ${section} deck`}
                  disabled={atLimit}
                  onClick={() => addCard(card)}
                >+</button>
              </article>
            )
          })}
          {!searching && results.length === 0 && !searchError && (
            <div className="empty-state compact">
              <span className="empty-symbol">⌕</span>
              <p>Search the TCG card database to begin.</p>
              <button
                type="button"
                className="text-button"
                onClick={() => onSearch({ name: '', type: 'Normal Monster' })}
              >
                Browse Normal Monsters
              </button>
            </div>
          )}
        </div>
        <p className="source-note">
          Card names and data provided by <a href="https://ygoprodeck.com/" target="_blank" rel="noreferrer">YGOPRODeck</a>.
          Card artwork and trademarks remain with their respective owners.
        </p>
      </section>

      <section className="panel deck-panel" aria-label="Deck editor">
        <div className="panel-heading deck-heading">
          <div>
            <p className="eyebrow">DECK STUDIO</p>
            <h2>Build your deck</h2>
          </div>
          <div className="deck-toolbar">
            <button type="button" className="button button-quiet" onClick={onCreateDeck}>New deck</button>
            <button type="button" className="button button-quiet" onClick={onBuildPracticeDeck}>Quickstart deck</button>
            <button type="button" className="button button-quiet" onClick={() => importRef.current?.click()}>Import</button>
            <input
              ref={importRef}
              className="sr-only"
              type="file"
              accept=".json,.ydk,application/json,text/plain"
              aria-label="Import JSON or YDK deck"
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) onImport(file)
                event.target.value = ''
              }}
            />
            <button type="button" className="button button-quiet" onClick={() => exportDeck('json')}>Export JSON</button>
            <button type="button" className="button button-quiet" onClick={() => exportDeck('ydk')}>Export YDK</button>
            {decks.length > 1 && (
              <button type="button" className="button button-quiet danger-text" onClick={onDeleteDeck}>Delete</button>
            )}
          </div>
        </div>
        <div className="deck-name-row">
          <label className="sr-only" htmlFor="deck-select">Current deck</label>
          <select id="deck-select" value={deck.id} onChange={(event) => onSelectDeck(event.target.value)}>
            {decks.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <label className="sr-only" htmlFor="deck-name">Deck name</label>
          <input id="deck-name" maxLength={80} value={deck.name} onChange={(event) => updateName(event.target.value)} />
          <span className={`validation-chip ${canDuel ? 'is-valid' : 'is-invalid'}`}>
            {canDuel ? 'Ready for practice duel' : 'Deck needs attention'}
          </span>
        </div>
        <div className="deck-statistics" aria-label="Deck statistics">
          <div><strong>{statistics.mainCount} · {statistics.uniqueMainCards}</strong><span>Main cards · unique</span></div>
          <div><strong>{statistics.extraCount}</strong><span>Extra / 15</span></div>
          <div><strong>{statistics.sideCount}</strong><span>Side / 15</span></div>
          <div><strong>{statistics.monsters} · {statistics.spells} · {statistics.traps}</strong><span>Monsters · Spells · Traps</span></div>
          <div><strong>{statistics.averageLevel ?? '—'}</strong><span>Average Level</span></div>
          <div><strong>{statistics.averageAttack?.toLocaleString() ?? '—'}</strong><span>Average ATK</span></div>
        </div>
        <div className="deck-tabs" role="tablist" aria-label="Deck sections">
          {sections.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={section === item.key}
              className={`deck-tab ${section === item.key ? 'active' : ''}`}
              onClick={() => setSection(item.key)}
            >
              {item.title}<span>{deck[item.key].length}{item.key === 'main' ? '/60' : '/15'}</span>
            </button>
          ))}
        </div>
        {(validationIssues.length > 0 || supportIssues.length > 0) && (
          <div className="validation-notice" role="status">
            {validationIssues.map((issue) => <p key={issue}>• {issue}</p>)}
            {supportIssues.map((issue) => <p key={issue}>• {issue}</p>)}
            <p className="muted">
              The current practice engine accepts only 40–60 Main Deck Normal Monsters.
              Card copy restrictions use the TCG banlist metadata returned by the card database.
            </p>
          </div>
        )}
        <div className="deck-list">
          {deck[section].map((card, index) => (
            <div className="deck-row" key={`${card.id}-${index}`}>
              <span className="deck-row-index">{String(index + 1).padStart(2, '0')}</span>
              <span className="deck-row-name">{card.name}</span>
              <span className="deck-row-kind">
                {card.type}{card.tcgBanStatus ? ` · ${card.tcgBanStatus}` : ''}
              </span>
              {card.attack !== undefined && <span className="deck-row-stat">{card.attack} / {card.defense ?? '—'}</span>}
              <button
                type="button"
                className="icon-button remove-button"
                aria-label={`Remove ${card.name} from ${section} deck`}
                onClick={() => removeCard(index)}
              >−</button>
            </div>
          ))}
          {deck[section].length === 0 && (
            <div className="empty-state">
              <span className="empty-symbol">▤</span>
              <p>This section is empty.</p>
              <span>Search for cards and use the + button to add them.</span>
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
            title={!canDuel ? 'Fix deck validation issues to start a duel' : undefined}
          >
            Enter practice duel <span aria-hidden="true">→</span>
          </button>
        </div>
      </section>
    </div>
  )
}
