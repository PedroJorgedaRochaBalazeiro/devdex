import { useCallback, type ReactNode } from 'react'
import type { GitState, PullRequest, TaskDetail } from '../shared/rpc.ts'
import { Adf, ExternalLink } from './Adf.tsx'
import { rpc } from './rpc.ts'
import { useLoad } from './useLoad.ts'

const PR_STATES: Record<PullRequest['state'], string> = {
  open: 'aberto',
  draft: 'rascunho',
  merged: 'integrado',
  closed: 'fechado sem integrar',
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

function describeChecks({ passing, failing, pending }: PullRequest['checks']): { text: string; tone: string } {
  if (failing) return { text: plural(failing, 'verificação falhou', 'verificações falharam'), tone: 'bad' }
  if (pending) return { text: plural(pending, 'verificação a correr', 'verificações a correr'), tone: 'wait' }
  if (passing) return { text: 'verificações a passar', tone: 'good' }
  return { text: 'sem verificações', tone: '' }
}

function describeBranch(branch: NonNullable<GitState['branch']>, current: string | null): string {
  if (!branch.local) return 'só no GitHub'
  const parts = [branch.name === current ? 'ativa' : 'não está ativa']
  if (branch.ahead === null) parts.push('sem ligação ao GitHub')
  else {
    if (branch.ahead) parts.push(plural(branch.ahead, 'commit por enviar', 'commits por enviar'))
    if (branch.behind) parts.push(plural(branch.behind, 'commit por receber', 'commits por receber'))
    if (!branch.ahead && !branch.behind) parts.push('igual ao GitHub')
  }
  return parts.join(', ')
}

function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </>
  )
}

function Repository({ task, round }: { task: TaskDetail; round: number }) {
  const { key, repository } = task
  // round muda com o botão Atualizar da lista e força uma nova leitura.
  const load = useCallback(
    () => rpc('repository.state', { repository: repository ?? '', key }),
    [repository, key, round],
  )
  const { result } = useLoad(load)
  if (!result) return <p className="muted">A ler o Git e o GitHub…</p>
  if (!result.ok) return <p className="error">{result.error}</p>
  const { git, pullRequest } = result.data
  const checks = pullRequest.ok && pullRequest.data ? describeChecks(pullRequest.data.checks) : null
  return (
    <dl>
      <Row name="PR">
        {!pullRequest.ok ? (
          <span className="error">{pullRequest.error}</span>
        ) : !pullRequest.data ? (
          <span className="muted">Ainda não existe</span>
        ) : (
          <>
            <ExternalLink url={pullRequest.data.url}>
              #{pullRequest.data.number} {pullRequest.data.title}
            </ExternalLink>
            <br />
            <span>{PR_STATES[pullRequest.data.state]}</span>, <span data-tone={checks?.tone}>{checks?.text}</span>
          </>
        )}
      </Row>
      {git.ok ? (
        <>
          <Row name="Branch">
            {git.data.branch ? (
              <>
                <code>{git.data.branch.name}</code>
                <br />
                {describeBranch(git.data.branch, git.data.currentBranch)}
              </>
            ) : (
              <span className="muted">Ainda não existe</span>
            )}
          </Row>
          <Row name={repository ?? 'Projeto'}>
            em <code>{git.data.currentBranch ?? 'nenhuma branch'}</code>,{' '}
            {git.data.changedFiles
              ? plural(git.data.changedFiles, 'ficheiro por guardar em commit', 'ficheiros por guardar em commit')
              : 'sem alterações por guardar'}
          </Row>
        </>
      ) : (
        <Row name="Git">
          <span className="error">{git.error}</span>
        </Row>
      )}
    </dl>
  )
}

export function TaskView({ taskKey, round }: { taskKey: string; round: number }) {
  const load = useCallback(() => rpc('tasks.get', { key: taskKey }), [taskKey, round])
  const { result } = useLoad(load)
  if (!result) return <p className="notice muted">A carregar {taskKey}…</p>
  if (!result.ok) {
    return (
      <p className="notice error" role="alert">
        {result.error}
      </p>
    )
  }
  const task = result.data
  return (
    <article className="scroll task" aria-label={task.key}>
      <h3>{task.summary}</h3>
      <p className="task-meta">
        <ExternalLink url={task.url}>{task.key}</ExternalLink>
        <span className="badge">{task.status}</span>
        <span>{task.type}</span>
        {task.priority && <span>Prioridade {task.priority}</span>}
        {task.labels.map((label) => (
          <span key={label} className="muted">
            {label}
          </span>
        ))}
      </p>
      {task.repository ? (
        <Repository task={task} round={round} />
      ) : (
        <p className="muted">As etiquetas não indicam um repositório local, por isso não há PR nem branch para mostrar.</p>
      )}
      <div className="adf">
        {task.description ? <Adf nodes={task.description.content} /> : <p className="muted">Sem descrição.</p>}
      </div>
    </article>
  )
}
