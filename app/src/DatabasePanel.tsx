import { EditorState, Prec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { basicSetup } from 'codemirror'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { DatabaseConnection, DatabaseTable, QueryResult } from '../shared/rpc.ts'
import { appearance, languageFor } from './codeMirror.ts'
import { rpc } from './rpc.ts'
import { useLoad } from './useLoad.ts'

const TONES: Record<DatabaseConnection['environment'], string> = { DEV: 'good', TEST: 'wait', PROD: 'bad' }

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`
const plural = (total: number, one: string, many: string): string => `${total} ${total === 1 ? one : many}`

function summarize({ rows, truncated, command, affected, duration }: QueryResult): string {
  if (affected !== null) return `${command ?? 'Concluído'}: ${plural(affected, 'linha alterada', 'linhas alteradas')}, em ${duration} ms`
  return `${truncated ? `Primeiras ${rows.length} linhas` : plural(rows.length, 'linha', 'linhas')}, em ${duration} ms`
}

interface Props {
  repository: string
  hasEnv: boolean
  onRefresh: () => void
  /** Escolha do projeto, parada enquanto corre uma consulta. */
  picker: (disabled: boolean) => ReactNode
}

export function DatabasePanel({ repository, hasEnv, onRefresh, picker }: Props) {
  const load = useCallback(() => rpc('database.connections', { repository }), [repository])
  const { result: loaded, reload } = useLoad(load)
  const connections = loaded?.ok ? loaded.data : []
  const [chosen, setChosen] = useState<string | null>(null)
  const connection = connections.find(({ name }) => name === chosen) ?? connections[0]
  const [write, setWrite] = useState(false)
  const [busy, setBusy] = useState<'query' | 'tables' | null>(null)
  const [tables, setTables] = useState<DatabaseTable[] | null>(null)
  const [result, setResult] = useState<QueryResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const container = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView>(null)
  const execute = useRef<() => void>(() => undefined)
  const hasConnection = connection !== undefined

  useEffect(() => {
    if (!hasConnection) return
    const editor = new EditorView({
      parent: container.current!,
      state: EditorState.create({
        extensions: [
          Prec.highest(
            keymap.of([
              {
                key: 'Mod-Enter',
                run: () => {
                  execute.current()
                  return true
                },
              },
            ]),
          ),
          basicSetup,
          languageFor('consola.sql'),
          appearance,
          EditorView.contentAttributes.of({ 'aria-label': 'SQL' }),
        ],
      }),
    })
    view.current = editor
    return () => {
      editor.destroy()
      view.current = null
    }
  }, [hasConnection])

  if (!loaded) return <p className="notice muted">A ler as ligações…</p>
  const refresh = (
    <button type="button" className="small" onClick={() => (reload(), onRefresh())}>
      Atualizar
    </button>
  )
  if (!loaded.ok || !connection) {
    const command = `powershell -ExecutionPolicy Bypass -File scripts/Set-DatabaseConnection.ps1 -Project ${repository} -Name local -Environment DEV`
    return (
      <>
        <div className="toolbar">
          {picker(false)}
          {refresh}
        </div>
        <div className="notice">
          {loaded.ok ? (
            <>
              <p className="muted">O projeto {repository} não tem ligações. Escolhe outro em cima ou, para criares uma, corre isto no PowerShell, na pasta do devdex:</p>
              <pre>{hasEnv ? `${command} -FromEnv DATABASE_URL` : command}</pre>
              <p className="muted">{hasEnv ? 'Lê a ligação do .env do projeto. Sem -FromEnv, o script pergunta os dados.' : 'O script pergunta os dados da ligação.'}</p>
            </>
          ) : (
            <p className="error" role="alert">
              {loaded.error}
            </p>
          )}
        </div>
      </>
    )
  }

  const { name, environment, host, port, database, user } = connection
  const target = { repository, connection: name }
  const readOnly = environment === 'PROD' || !write

  function choose(next: string): void {
    setChosen(next)
    // A permissão para alterar nunca passa de uma ligação para outra.
    setWrite(false)
    setTables(null)
    setResult(null)
    setError(null)
  }

  async function run(): Promise<void> {
    const editor = view.current
    if (!editor || busy) return
    const { from, to } = editor.state.selection.main
    const sql = from === to ? editor.state.doc.toString() : editor.state.sliceDoc(from, to)
    if (!sql.trim()) return
    if (!readOnly && !confirm(`Correr com permissão para alterar ${database}, em ${name} (${environment})?\n\n${sql.slice(0, 1000)}`)) return
    setBusy('query')
    setError(null)
    setResult(null)
    const reply = await rpc('database.query', { ...target, sql, write: !readOnly })
    setBusy(null)
    if (reply.ok) setResult(reply.data)
    else setError(reply.error)
  }
  execute.current = () => void run()

  async function showTables(): Promise<void> {
    setBusy('tables')
    setError(null)
    const reply = await rpc('database.tables', target)
    setBusy(null)
    if (reply.ok) setTables(reply.data)
    else setError(reply.error)
  }

  async function cancel(): Promise<void> {
    const reply = await rpc('database.cancel', target)
    if (!reply.ok) setError(reply.error)
  }

  /** Só escreve a consulta: quem a corre é o utilizador. */
  function prepare(table: DatabaseTable): void {
    const editor = view.current!
    const { doc } = editor.state
    const before = doc.length === 0 ? '' : doc.toString().endsWith('\n') ? '\n' : '\n\n'
    const sql = `SELECT * FROM ${quote(table.schema)}.${quote(table.name)} LIMIT 100;`
    const from = doc.length + before.length
    editor.dispatch({ changes: { from: doc.length, insert: before + sql }, selection: { anchor: from, head: from + sql.length }, scrollIntoView: true })
    editor.focus()
  }

  return (
    <>
      <div className="toolbar">
        {picker(busy !== null)}
        <select className="connection" aria-label="Ligação" value={name} disabled={busy !== null} onChange={(event) => choose(event.target.value)}>
          {connections.map((other) => (
            <option key={other.name}>{other.name}</option>
          ))}
        </select>
        <span className="environment" data-tone={TONES[environment]} title={`${user} em ${host}:${port}/${database}`}>
          {environment}
        </span>
        {environment === 'PROD' ? (
          <span className="muted">Só leitura</span>
        ) : (
          <label>
            <input type="checkbox" checked={write} disabled={busy !== null} onChange={(event) => setWrite(event.target.checked)} />
            Permitir alterações
          </label>
        )}
        {busy ? (
          <button type="button" className="small" onClick={() => void cancel()}>
            Cancelar
          </button>
        ) : (
          <>
            <button type="button" className="small" onClick={() => void run()}>
              Correr <kbd>Ctrl+Enter</kbd>
            </button>
            <button type="button" className="small" onClick={() => void showTables()}>
              Ver tabelas
            </button>
            {refresh}
          </>
        )}
        <span role="status">{busy ? 'A correr…' : result && summarize(result)}</span>
      </div>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      <div className="database" data-environment={environment}>
        <div>
          {!tables && <p className="notice muted">Carrega em Ver tabelas.</p>}
          {tables?.length === 0 && <p className="notice muted">Não há tabelas.</p>}
          {tables?.map((table) => (
            <details key={JSON.stringify([table.schema, table.name])}>
              <summary>
                {table.schema !== 'public' && <span className="muted">{table.schema}.</span>}
                {table.name}
                {table.kind === 'view' && <span className="muted"> vista</span>}
              </summary>
              <ul>
                <li>
                  <button type="button" className="link" onClick={() => prepare(table)}>
                    Consultar
                  </button>
                </li>
                {table.columns.map((column) => (
                  <li key={column.name}>
                    {column.name}{' '}
                    <span className="muted">
                      {column.type}
                      {column.primary ? ', chave' : column.nullable ? '' : ', obrigatória'}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </div>
        <div ref={container} />
        <div className="results">
          {result && result.columns.length > 0 && (
            <table>
              <thead>
                <tr>
                  {result.columns.map((column, index) => (
                    <th key={index}>{column}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row, index) => (
                  <tr key={index}>
                    {row.map((value, cell) => (
                      <td key={cell} title={value ?? undefined}>
                        {value ?? <span className="muted">NULL</span>}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </>
  )
}
