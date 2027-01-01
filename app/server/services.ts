import type { RepositoryState, TaskDetail, TaskSummary } from '../shared/rpc.ts'
import { listRepositories, readConfig, repositoryPath } from './config.ts'
import { SafeError } from './errors.ts'
import { JiraReader } from './jira.ts'
import { openInBrowser, readUserVariable, run } from './process.ts'
import { findGh, readCurrentBranch, readRepositoryState } from './repository.ts'

/** O que o servidor vai buscar fora do DevDex. Os testes usam outra implementação. */
export interface Services {
  listTasks: () => Promise<TaskSummary[]>
  getTask: (key: string) => Promise<TaskDetail>
  getRepositoryState: (repository: string, key: string) => Promise<RepositoryState>
  openExternal: (url: string) => Promise<void>
  listRepositories: () => string[]
  getRepositoryPath: (repository: string) => string
  getCurrentBranch: (repository: string) => Promise<string | null>
}

export function createServices(configPath: string): Services {
  // Lida em cada pedido: corrigir a configuração não obriga a reiniciar.
  const jira = (): JiraReader => new JiraReader(readConfig(configPath), { getVariable: readUserVariable })
  const gh = findGh()
  const getRepositoryPath = (repository: string): string => {
    const path = repositoryPath(readConfig(configPath).projectsRoot, repository)
    if (!path) throw new SafeError(404, 'Não encontrei o repositório local desta tarefa.')
    return path
  }
  return {
    listTasks: async () => jira().list(),
    getTask: async (key) => jira().get(key),
    getRepositoryState: async (repository, key) => readRepositoryState(run, gh, getRepositoryPath(repository), key),
    listRepositories: () => listRepositories(readConfig(configPath).projectsRoot),
    getRepositoryPath,
    getCurrentBranch: async (repository) => readCurrentBranch(run, getRepositoryPath(repository)),
    openExternal: openInBrowser,
  }
}
