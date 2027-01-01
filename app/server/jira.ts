import type { AdfNode, StatusCategory, TaskDetail, TaskSummary } from '../shared/rpc.ts'
import { repositoryPath, type Config } from './config.ts'
import { SafeError } from './errors.ts'

const FIELDS = 'summary,issuetype,status,priority,labels'
const MAX_PAGES = 5
const NO_TOKEN = 'Falta o token de leitura do Jira. Corre scripts/Set-JiraToken.ps1 -ReadOnly.'
const REJECTED = 'O Jira recusou o token de leitura. Confirma as permissões e a validade.'

interface Issue {
  key: string
  fields: {
    summary: string
    issuetype: { name: string }
    status: { name: string; statusCategory: { key: string } }
    priority?: { name: string } | null
    labels?: string[]
    description?: AdfNode | null
  }
}

const CATEGORIES: Record<string, StatusCategory> = { new: 'todo', indeterminate: 'active', done: 'done' }

export interface JiraOptions {
  getVariable: (name: string) => Promise<string | undefined>
  fetch?: typeof fetch
}

/** Cliente do Jira que só sabe ler: não existe forma de enviar alterações por aqui. */
export class JiraReader {
  readonly #config: Config
  readonly #getVariable: JiraOptions['getVariable']
  readonly #fetch: typeof fetch

  constructor(config: Config, options: JiraOptions) {
    this.#config = config
    this.#getVariable = options.getVariable
    this.#fetch = options.fetch ?? fetch
  }

  async #get<T>(path: string): Promise<T> {
    // Só o token de leitura. O das skills pode escrever e nunca é usado aqui.
    const [email, token] = await Promise.all([this.#getVariable('JIRA_EMAIL'), this.#getVariable('JIRA_READ_TOKEN')])
    if (!email || !token) throw new SafeError(503, NO_TOKEN)
    let response: Response
    try {
      response = await this.#fetch(`https://api.atlassian.com/ex/jira/${this.#config.cloudId}/rest/api/3/${path}`, {
        headers: { Authorization: `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`, Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      })
    } catch (error) {
      console.error('O Jira não respondeu:', error instanceof Error ? error.name : 'erro')
      throw new SafeError(502, 'Não consegui ligar ao Jira. Verifica a rede.')
    }
    if (response.status === 401 || response.status === 403) throw new SafeError(502, REJECTED)
    if (response.status === 404) throw new SafeError(404, 'Tarefa não encontrada no Jira.')
    if (response.status === 400) throw new SafeError(502, 'O Jira não aceitou o pedido. Confirma se os projetos em config/devdex.local.json existem.')
    if (!response.ok) {
      console.error(`O Jira respondeu ${response.status} a ${path.split('?')[0]}`)
      throw new SafeError(502, `O Jira respondeu com um erro (${response.status}).`)
    }
    return (await response.json()) as T
  }

  #summary({ key, fields }: Issue): TaskSummary {
    const labels = fields.labels ?? []
    const { projects, projectsRoot } = this.#config
    const exists = (name: string): boolean => repositoryPath(projectsRoot, name) !== null
    const labelled = labels.filter(exists)
    // Sem etiqueta, vale o único repositório ligado ao projeto do Jira.
    const project = key.replace(/-\d+$/, '')
    const repositories = labelled.length ? labelled : Object.keys(projects).filter((name) => projects[name] === project && exists(name))
    return {
      key,
      summary: fields.summary,
      type: fields.issuetype.name,
      status: fields.status.name,
      category: CATEGORIES[fields.status.statusCategory.key] ?? 'todo',
      priority: fields.priority?.name ?? null,
      labels,
      repository: repositories.length === 1 ? (repositories[0] ?? null) : null,
    }
  }

  /** As minhas tarefas em aberto, de todos os projetos. */
  async list(): Promise<TaskSummary[]> {
    const keys = [...new Set([this.#config.projectKey, ...Object.values(this.#config.projects)])]
    // Os épicos são fases, não trabalho para fazer.
    const jql =
      `project IN (${keys.map((key) => `"${key}"`).join(', ')}) AND assignee = currentUser() ` +
      'AND statusCategory != Done AND hierarchyLevel < 1 ORDER BY updated DESC'
    const issues: Issue[] = []
    let next: string | undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      const query = new URLSearchParams({ jql, fields: FIELDS, maxResults: '100', ...(next && { nextPageToken: next }) })
      const result = await this.#get<{ issues?: Issue[]; nextPageToken?: string }>(`search/jql?${query}`)
      issues.push(...(result.issues ?? []))
      next = result.nextPageToken
      if (!next) break
    }
    // Com um token errado o Jira pode responder 200 vazio, como anónimo.
    if (issues.length === 0 && !(await this.#get<{ accountId?: string }>('myself')).accountId) {
      throw new SafeError(502, REJECTED)
    }
    return issues.map((issue) => this.#summary(issue))
  }

  async get(key: string): Promise<TaskDetail> {
    const issue = await this.#get<Issue>(`issue/${encodeURIComponent(key)}?fields=${FIELDS},description`)
    return {
      ...this.#summary(issue),
      url: `${this.#config.site}/browse/${issue.key}`,
      description: issue.fields.description ?? null,
    }
  }
}
