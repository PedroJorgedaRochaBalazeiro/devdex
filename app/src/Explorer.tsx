import { useCallback, useMemo, useState } from 'react'
import type { ChangedFile, ChangeScope, RpcResult, SearchResult } from '../shared/rpc.ts'
import { rpc } from './rpc.ts'
import { useLoad } from './useLoad.ts'
import { usePolling } from './usePolling.ts'

const POLL = 5000

function Problem({ result, loading }: { result: RpcResult<unknown> | null; loading: string }) {
  if (!result) return <p className="notice muted">{loading}</p>
  if (result.ok) return null
  return (
    <p className="notice error" role="alert">
      {result.error}
    </p>
  )
}

interface Folder {
  folders: Map<string, Folder>
  files: { name: string; path: string }[]
}

function buildTree(paths: string[]): Folder {
  const root: Folder = { folders: new Map(), files: [] }
  for (const path of paths) {
    const parts = path.split('/')
    const name = parts.pop()!
    let folder = root
    for (const part of parts) {
      let next = folder.folders.get(part)
      if (!next) folder.folders.set(part, (next = { folders: new Map(), files: [] }))
      folder = next
    }
    folder.files.push({ name, path })
  }
  return root
}

function FolderItems({ folder, onOpen }: { folder: Folder; onOpen: (path: string) => void }) {
  return (
    <ul>
      {[...folder.folders].map(([name, child]) => (
        <FolderItem key={`${name}/`} name={name} folder={child} onOpen={onOpen} />
      ))}
      {folder.files.map(({ name, path }) => (
        <li key={name}>
          <button type="button" title={path} onClick={() => onOpen(path)}>
            {name}
          </button>
        </li>
      ))}
    </ul>
  )
}

function FolderItem({ name, folder, onOpen }: { name: string; folder: Folder; onOpen: (path: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span> {name}
      </button>
      {open && <FolderItems folder={folder} onOpen={onOpen} />}
    </li>
  )
}

export function FileTree({ repository, onOpen }: { repository: string; onOpen: (path: string) => void }) {
  const load = useCallback(() => rpc('files.list', { repository }), [repository])
  const { result, reload } = useLoad(load)
  usePolling(reload, POLL, true)
  const tree = useMemo(() => (result?.ok ? buildTree(result.data) : null), [result])
  return (
    <div className="scroll tree">
      <Problem result={result} loading="A ler os ficheiros…" />
      {tree && <FolderItems folder={tree} onOpen={onOpen} />}
    </div>
  )
}

const STATUS: Record<ChangedFile['status'], { letter: string; text: string }> = {
  added: { letter: 'N', text: 'novo' },
  modified: { letter: 'M', text: 'modificado' },
  deleted: { letter: 'A', text: 'apagado' },
}

export function Changes({ repository, onOpen }: { repository: string; onOpen: (path: string, scope: ChangeScope) => void }) {
  const [scope, setScope] = useState<ChangeScope>('uncommitted')
  const load = useCallback(() => rpc('changes.list', { repository, scope }), [repository, scope])
  const { result, reload } = useLoad(load)
  usePolling(reload, POLL, true)
  return (
    <>
      <div className="toolbar">
        <select aria-label="Comparar" value={scope} onChange={(event) => setScope(event.target.value as ChangeScope)}>
          <option value="uncommitted">Por guardar em commit</option>
          <option value="task">Toda a branch, face à main</option>
        </select>
      </div>
      <div className="scroll tree">
        <Problem result={result} loading="A comparar…" />
        {result?.ok && result.data.length === 0 && <p className="notice muted">Sem alterações.</p>}
        {result?.ok && (
          <ul>
            {result.data.map(({ path, status }) => (
              <li key={path}>
                <button type="button" title={`${path} (${STATUS[status].text})`} onClick={() => onOpen(path, scope)}>
                  <span className="change" data-status={status} aria-label={STATUS[status].text}>
                    {STATUS[status].letter}
                  </span>{' '}
                  {path}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  )
}

export const SEARCH_INPUT = 'search-text'

export function Search({ repository, onOpen }: { repository: string; onOpen: (path: string, line: number) => void }) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<RpcResult<SearchResult> | null>(null)
  const [searching, setSearching] = useState(false)
  const groups = result?.ok ? [...Map.groupBy(result.data.matches, ({ path }) => path)] : []

  async function search(): Promise<void> {
    setSearching(true)
    setResult(await rpc('files.search', { repository, query }))
    setSearching(false)
  }

  return (
    <>
      <form
        className="toolbar"
        role="search"
        onSubmit={(event) => {
          event.preventDefault()
          void search()
        }}
      >
        <input
          id={SEARCH_INPUT}
          type="search"
          autoFocus
          aria-label="Texto a procurar"
          placeholder="Procurar no projeto…"
          spellCheck={false}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </form>
      <div className="scroll tree">
        {searching ? <p className="notice muted">A procurar…</p> : result && <Problem result={result} loading="" />}
        {!searching && result?.ok && (
          <p className="notice muted" role="status">
            {groups.length === 0 ? 'Nada encontrado.' : `${result.data.matches.length} linhas em ${groups.length} ficheiros`}
            {result.data.truncated && '. Há mais: escreve um texto mais específico.'}
          </p>
        )}
        {groups.map(([path, matches]) => (
          <section key={path} aria-label={path}>
            <h3>{path}</h3>
            <ul>
              {matches.map(({ line, text }) => (
                <li key={line}>
                  <button type="button" onClick={() => onOpen(path, line)}>
                    <span className="muted">{line}</span> <code>{text}</code>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  )
}
