import { useCallback, useState } from 'react'
import type { RpcMethods, TestResult } from '../shared/rpc.ts'
import { rpc } from './rpc.ts'
import { useLoad } from './useLoad.ts'
import { usePolling } from './usePolling.ts'

const POLL = 600
// O Claude também pode começar testes, se o utilizador permitir.
const IDLE_POLL = 3000

const OUTCOMES: Record<TestResult['outcome'], { text: string; plural: string; tone: string; order: number }> = {
  failed: { text: 'falhou', plural: 'falharam', tone: 'bad', order: 0 },
  error: { text: 'erro', plural: 'com erro', tone: 'bad', order: 0 },
  skipped: { text: 'saltado', plural: 'saltados', tone: 'wait', order: 1 },
  passed: { text: 'passou', plural: 'passaram', tone: 'good', order: 2 },
}

interface Props {
  repository: string
  /** Ficheiro Python no separador ativo. */
  activeFile: string | null
  onOpen: (path: string, line: number) => void
}

export function TestsPanel({ repository, activeFile, onOpen }: Props) {
  const load = useCallback(() => rpc('tests.state', { repository }), [repository])
  const { result, reload } = useLoad(load)
  const [error, setError] = useState<string | null>(null)
  const run = result?.ok ? result.data : null
  const running = run?.status === 'running'
  usePolling(reload, running ? POLL : IDLE_POLL, true)

  async function start(params: RpcMethods['tests.start']['params']): Promise<void> {
    const reply = await rpc('tests.start', params)
    setError(reply.ok ? null : reply.error)
    reload()
  }
  async function stop(): Promise<void> {
    const reply = await rpc('tests.stop', { repository })
    setError(reply.ok ? null : reply.error)
    reload()
  }

  if (!run) return <p className="notice muted">{result && !result.ok ? result.error : 'A preparar os testes…'}</p>
  if (run.status === 'idle' && run.summary) return <p className="notice muted">{run.summary}</p>

  const count = (outcome: TestResult['outcome']): number => run.results.filter((test) => test.outcome === outcome).length
  const failures = count('failed') + count('error')
  const sorted = run.results.toSorted((a, b) => OUTCOMES[a.outcome].order - OUTCOMES[b.outcome].order)
  return (
    <>
      <div className="toolbar">
        {running ? (
          <button type="button" className="small" onClick={() => void stop()}>
            Parar
          </button>
        ) : (
          <>
            <button type="button" className="small" onClick={() => void start({ repository, target: 'all' })}>
              Correr todos
            </button>
            <button
              type="button"
              className="small"
              disabled={!activeFile}
              title={activeFile ?? 'Abre um ficheiro de testes'}
              onClick={() => activeFile && void start({ repository, target: 'file', path: activeFile })}
            >
              Ficheiro aberto
            </button>
            <button type="button" className="small" disabled={!failures} onClick={() => void start({ repository, target: 'failed' })}>
              Só os que falharam
            </button>
          </>
        )}
        <span role="status">
          {running ? `A correr… ${run.results.length}${run.total === null ? '' : ` de ${run.total}`}` : run.summary}
        </span>
        {(['failed', 'error', 'skipped', 'passed'] as const).map((outcome) => {
          const total = count(outcome)
          return total > 0 && (
            <span key={outcome} data-tone={OUTCOMES[outcome].tone}>
              {total} {total === 1 ? OUTCOMES[outcome].text : OUTCOMES[outcome].plural}
            </span>
          )
        })}
      </div>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      <div className="scroll tests">
        {run.status === 'idle' && (
          <p className="notice muted">Os testes podem usar e alterar a base de dados de desenvolvimento do projeto. Só correm quando carregas num botão ou permites um pedido do Claude.</p>
        )}
        <ul aria-label="Testes">
          {sorted.map(({ id, outcome, path, line, message }) => (
            <li key={id}>
              <details>
                <summary>
                  <span data-tone={OUTCOMES[outcome].tone}>{OUTCOMES[outcome].text}</span> {id}
                </summary>
                {path && line && (
                  <button type="button" className="link" onClick={() => onOpen(path, line)}>
                    Abrir {path}, linha {line}
                  </button>
                )}
                {message && <pre>{message}</pre>}
              </details>
            </li>
          ))}
        </ul>
        {run.output && (
          <details open={run.status === 'finished' && run.results.length === 0}>
            <summary className="muted">Saída do pytest</summary>
            <pre>{run.output}</pre>
          </details>
        )}
      </div>
    </>
  )
}
