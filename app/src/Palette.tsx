import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { AREAS, focusArea, type AreaId } from './areas.ts'

const normalize = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** Procura rápida. Por agora só leva às áreas; os ficheiros juntam-se com o editor. */
export function Palette({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const results = useMemo(
    () => Object.values(AREAS).filter((area) => normalize(`Ir para ${area.title}`).includes(normalize(query.trim()))),
    [query],
  )

  useEffect(() => dialog.current?.showModal(), [])

  function choose(id: AreaId): void {
    // Fechar primeiro: um diálogo modal não deixa focar o que está por trás.
    dialog.current?.close()
    focusArea(id)
  }

  function onKeyDown(event: KeyboardEvent): void {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (step && results.length) {
      event.preventDefault()
      setActive((active + step + results.length) % results.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const area = results[active]
      if (area) choose(area.id)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="palette"
      aria-label="Procura"
      onClose={onClose}
      onClick={(event) => event.target === dialog.current && dialog.current.close()}
    >
      <div className="palette-body">
        <input
          autoFocus
          role="combobox"
          aria-label="Procurar"
          aria-expanded="true"
          aria-controls="palette-results"
          aria-activedescendant={results[active] && `result-${results[active].id}`}
          placeholder="Procurar…"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(0)
          }}
          onKeyDown={onKeyDown}
        />
        <ul id="palette-results" role="listbox" aria-label="Resultados">
          {results.map((area, index) => (
            <li
              key={area.id}
              id={`result-${area.id}`}
              role="option"
              aria-selected={index === active}
              onPointerMove={() => setActive(index)}
              onClick={() => choose(area.id)}
            >
              Ir para {area.title}
              {area.digit && <kbd>Ctrl+{area.digit}</kbd>}
            </li>
          ))}
        </ul>
        {results.length === 0 && <p role="status">Nada encontrado.</p>}
      </div>
    </dialog>
  )
}
