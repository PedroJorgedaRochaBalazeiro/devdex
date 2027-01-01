import { useState } from 'react'
import { DatabasePanel } from './DatabasePanel.tsx'
import { rpc } from './rpc.ts'
import { useLoad } from './useLoad.ts'

const loadProjects = () => rpc('database.projects', null)
const countText = (total: number): string => (total === 0 ? 'sem ligações' : total === 1 ? '1 ligação' : `${total} ligações`)

/** Bases de dados de qualquer projeto. Começa no da tarefa aberta, e mudar aqui não muda a tarefa. */
export function DatabaseArea({ repository }: { repository: string | null }) {
  const { result, reload } = useLoad(loadProjects)
  const [chosen, setChosen] = useState<string | null>(null)
  if (!result) return <p className="notice muted">A ler os projetos…</p>
  if (!result.ok) {
    return (
      <div className="notice">
        <p className="error" role="alert">
          {result.error}
        </p>
        <div className="choices">
          <button type="button" className="small" onClick={reload}>
            Atualizar
          </button>
        </div>
      </div>
    )
  }
  const projects = result.data
  const name = chosen ?? repository ?? projects.find(({ connections }) => connections > 0)?.name ?? projects[0]?.name
  const project = projects.find((other) => other.name === name)
  if (!project) return <p className="notice muted">Não encontrei projetos.</p>
  return (
    <DatabasePanel
      key={project.name}
      repository={project.name}
      hasEnv={project.hasEnv}
      onRefresh={reload}
      picker={(disabled) => (
        <select className="connection" aria-label="Projeto" value={project.name} disabled={disabled} onChange={(event) => setChosen(event.target.value)}>
          {projects.map((other) => (
            <option key={other.name} value={other.name}>
              {other.name} ({countText(other.connections)})
            </option>
          ))}
        </select>
      )}
    />
  )
}
