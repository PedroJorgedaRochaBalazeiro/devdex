import { useCallback, useEffect, useState } from 'react'
import { rpc } from './rpc.ts'
import { TerminalView } from './TerminalView.tsx'
import { useLoad } from './useLoad.ts'

const CONFIRM_FRESH =
  'Começar uma conversa nova nesta tarefa?\n\nA atual deixa de estar ligada à tarefa, mas não é apagada: podes voltar a ela com /resume.'

interface Props {
  taskKey: string
  repository: string
  round: number
  /** Avisa que uma conversa começou ou terminou. */
  onChange: () => void
}

export function ConversationView({ taskKey, repository, round, onChange }: Props) {
  const load = useCallback(() => rpc('conversation.get', { key: taskKey, repository }), [taskKey, repository, round])
  const { result, reload } = useLoad(load)
  // Cada arranque tem um terminal novo; ao terminar, o último ecrã continua visível.
  const [run, setRun] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const conversation = result?.ok ? result.data : null
  const status = conversation?.status
  useEffect(() => {
    if (status === 'running') setRun((value) => value || 1)
  }, [status])

  async function act(action: () => ReturnType<typeof rpc<'conversation.start' | 'conversation.stop'>>, started: boolean): Promise<void> {
    setBusy(true)
    const done = await action()
    setBusy(false)
    setError(done.ok ? null : done.error)
    if (done.ok && started) setRun((value) => value + 1)
    reload()
    onChange()
  }
  const start = (fresh: boolean) => act(() => rpc('conversation.start', { key: taskKey, repository, fresh }), true)

  const failure = error ?? (result && !result.ok ? result.error : null)
  return (
    <>
      <div className="toolbar">
        {status === 'running' ? (
          <button type="button" className="small" disabled={busy} onClick={() => void act(() => rpc('conversation.stop', { key: taskKey }), false)}>
            Parar
          </button>
        ) : (
          conversation && (
            <button type="button" className="small" disabled={busy} onClick={() => void start(false)}>
              {status === 'stopped' ? 'Continuar conversa' : 'Começar conversa'}
            </button>
          )
        )}
        {status === 'stopped' && (
          <button type="button" className="small" disabled={busy} onClick={() => confirm(CONFIRM_FRESH) && void start(true)}>
            Conversa nova
          </button>
        )}
        <span className="muted">
          {taskKey} em {repository}
        </span>
      </div>
      {failure && (
        <p className="notice error" role="alert">
          {failure}
        </p>
      )}
      {conversation && !conversation.onTaskBranch && (
        <p className="notice warning" role="note">
          O projeto está em <code>{conversation.currentBranch ?? 'nenhuma branch'}</code>, que não é a branch da {taskKey}.
        </p>
      )}
      {run > 0 ? (
        <TerminalView
          key={run}
          taskKey={taskKey}
          onEnded={() => {
            reload()
            onChange()
          }}
        />
      ) : (
        conversation && (
          <p className="notice muted">
            {status === 'stopped' ? 'Esta tarefa já tem uma conversa. Podes continuar onde ficou.' : 'Esta tarefa ainda não tem uma conversa.'}
          </p>
        )
      )}
    </>
  )
}
