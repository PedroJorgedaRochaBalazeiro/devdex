import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { AREAS, focusArea } from './areas.ts'
import { rpc } from './rpc.ts'
import { useLoad } from './useLoad.ts'

const MAX_FILES = 50

const normalize = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

interface Item {
  id: string
  label: string
  hint?: string | undefined
  run: () => void
}

/** Ficheiros com todas as palavras no caminho; primeiro os que as têm no nome. */
function matchFiles(files: string[], query: string): string[] {
  const words = normalize(query).split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const score = (path: string): number => {
    const name = normalize(path.split('/').at(-1)!)
    return (name.startsWith(words[0]!) ? 0 : words.every((word) => name.includes(word)) ? 1 : 2) * 1000 + path.length
  }
  return files
    .filter((path) => words.every((word) => normalize(path).includes(word)))
    .sort((a, b) => score(a) - score(b))
    .slice(0, MAX_FILES)
}

interface Props {
  repository: string | null
  onOpenFile: (path: string) => void
  onClose: () => void
}

/** Procura rápida de áreas e de ficheiros do projeto atual. */
export function Palette({ repository, onOpenFile, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const load = useCallback(
    async () => (repository ? rpc('files.list', { repository }) : { ok: true as const, data: [] }),
    [repository],
  )
  const { result: files } = useLoad(load)
  const results = useMemo((): Item[] => {
    const areas = Object.values(AREAS).map(({ id, title, digit }) => ({
      id: `area-${id}`,
      label: `Ir para ${title}`,
      hint: digit && `Ctrl+${digit}`,
      run: () => focusArea(id),
    }))
    const paths = files?.ok ? matchFiles(files.data, query) : []
    return [
      ...paths.map((path) => ({ id: `file-${path}`, label: path, run: () => onOpenFile(path) })),
      ...areas.filter(({ label }) => normalize(label).includes(normalize(query.trim()))),
    ]
  }, [query, files, onOpenFile])

  useEffect(() => dialog.current?.showModal(), [])
  useEffect(() => {
    document.getElementById(`result-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  function choose(item: Item): void {
    // Fechar primeiro: um diálogo modal não deixa focar o que está por trás.
    dialog.current?.close()
    item.run()
  }

  function onKeyDown(event: KeyboardEvent): void {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (step && results.length) {
      event.preventDefault()
      setActive((active + step + results.length) % results.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const item = results[active]
      if (item) choose(item)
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
          aria-activedescendant={results[active] && `result-${active}`}
          placeholder={repository ? `Procurar ficheiros em ${repository}…` : 'Procurar…'}
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(0)
          }}
          onKeyDown={onKeyDown}
        />
        <ul id="palette-results" role="listbox" aria-label="Resultados">
          {results.map((item, index) => (
            <li
              key={item.id}
              id={`result-${index}`}
              role="option"
              aria-selected={index === active}
              onPointerMove={() => setActive(index)}
              onClick={() => choose(item)}
            >
              {item.label}
              {item.hint && <kbd>{item.hint}</kbd>}
            </li>
          ))}
        </ul>
        {files && !files.ok && <p role="alert">{files.error}</p>}
        {results.length === 0 && <p role="status">Nada encontrado.</p>}
      </div>
    </dialog>
  )
}
