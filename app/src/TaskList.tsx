import type { RpcResult, StatusCategory, TaskSummary } from '../shared/rpc.ts'

const ORDER: StatusCategory[] = ['active', 'todo', 'done']

function groupByStatus(tasks: TaskSummary[]): [string, TaskSummary[]][] {
  const sorted = tasks.toSorted((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category))
  return [...Map.groupBy(sorted, ({ status }) => status)]
}

interface Props {
  result: RpcResult<TaskSummary[]> | null
  /** Tarefas com uma conversa do Claude a correr. */
  running: string[]
  selected: string | null
  onSelect: (key: string) => void
}

export function TaskList({ result, running, selected, onSelect }: Props) {
  if (!result) return <p className="notice muted">A carregar as tarefas…</p>
  if (!result.ok) {
    return (
      <p className="notice error" role="alert">
        {result.error}
      </p>
    )
  }
  if (result.data.length === 0) return <p className="notice muted">Não tens tarefas em aberto.</p>
  return (
    <div className="scroll">
      {groupByStatus(result.data).map(([status, tasks]) => (
        <section key={status} className="task-group" aria-label={status}>
          <h3>
            {status} <span className="muted">{tasks.length}</span>
          </h3>
          <ul>
            {tasks.map((task) => (
              <li key={task.key}>
                <button type="button" aria-current={task.key === selected} onClick={() => onSelect(task.key)}>
                  <span className="task-key">
                    {task.key}
                    {running.includes(task.key) && <span className="running">Claude a correr</span>}
                  </span>
                  <span>{task.summary}</span>
                  {task.repository && <span className="muted">{task.repository}</span>}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
