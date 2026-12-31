import type { RepositoryState, TaskDetail, TaskSummary } from '../shared/rpc.ts'
import { readConfig, repositoryPath } from './config.ts'
import { SafeError } from './errors.ts'
import { JiraReader } from './jira.ts'
import { openInBrowser, readUserVariable, run } from './process.ts'
import { findGh, readRepositoryState } from './repository.ts'

/** O que o servidor vai buscar fora do DevDex. Os testes usam outra implementação. */
export interface Services {
  listTasks: () => Promise<TaskSummary[]>
  getTask: (key: string) => Promise<TaskDetail>
  getRepositoryState: (repository: string, key: string) => Promise<RepositoryState>
  openExternal: (url: string) => Promise<void>
}

export function createServices(configPath: string): Services {
  // Lida em cada pedido: corrigir a configuração não obriga a reiniciar.
  const jira = (): JiraReader => new JiraReader(readConfig(configPath), { getVariable: readUserVariable })
  const gh = findGh()
  return {
    listTasks: async () => jira().list(),
    getTask: async (key) => jira().get(key),
    getRepositoryState: async (repository, key) => {
      const path = repositoryPath(readConfig(configPath).projectsRoot, repository)
      if (!path) throw new SafeError(404, 'Não encontrei o repositório local desta tarefa.')
      return readRepositoryState(run, gh, path, key)
    },
    openExternal: openInBrowser,
  }
}
