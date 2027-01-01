export const COLUMN_IDS = ['tasks', 'editor', 'assistant'] as const
export const ROW_IDS = ['main', 'panel'] as const

/** Tamanhos em percentagem, por identificador de painel. */
export interface Layout {
  columns: Record<(typeof COLUMN_IDS)[number], number>
  rows: Record<(typeof ROW_IDS)[number], number>
}

export const DEFAULT_LAYOUT: Layout = {
  columns: { tasks: 20, editor: 50, assistant: 30 },
  rows: { main: 72, panel: 28 },
}

export type StatusCategory = 'todo' | 'active' | 'done'

export interface TaskSummary {
  key: string
  summary: string
  type: string
  status: string
  category: StatusCategory
  priority: string | null
  labels: string[]
  /** Pasta em projectsRoot indicada pelas etiquetas; null se não houver uma única. */
  repository: string | null
}

/** Nó do formato de texto do Jira. Vem de fora: a interface só mostra os tipos que conhece. */
export interface AdfNode {
  type: string
  text?: string
  attrs?: Record<string, unknown>
  marks?: { type: string; attrs?: Record<string, unknown> }[]
  content?: AdfNode[]
}

export interface TaskDetail extends TaskSummary {
  url: string
  description: AdfNode | null
}

export interface GitState {
  currentBranch: string | null
  changedFiles: number
  /** Branch da tarefa. ahead e behind são face ao último fetch; null sem branch no GitHub. */
  branch: { name: string; local: boolean; ahead: number | null; behind: number | null } | null
}

export interface PullRequest {
  number: number
  title: string
  url: string
  state: 'open' | 'draft' | 'merged' | 'closed'
  checks: { passing: number; failing: number; pending: number }
}

export type RpcResult<T> = { ok: true; data: T } | { ok: false; error: string }

/** O Git e o GitHub falham em separado: um não esconde o outro. */
export interface RepositoryState {
  git: RpcResult<GitState>
  pullRequest: RpcResult<PullRequest | null>
}

export type ConversationStatus = 'none' | 'stopped' | 'running'

export interface Conversation {
  status: ConversationStatus
  /** Branch ativa no projeto, que pode não ser a da tarefa. */
  currentBranch: string | null
  onTaskBranch: boolean
}

/** O token segue como subprotocolo: um WebSocket do browser não aceita cabeçalhos. */
export const TERMINAL_PROTOCOL = 'devdex'
export const TERMINAL_CLOSED = { ended: 4000, replaced: 4001 } as const
export type TerminalMessage = { input: string } | { cols: number; rows: number }

/** Pedidos da interface ao servidor. */
export interface RpcMethods {
  'layout.get': { params: null; data: Layout }
  'layout.set': { params: Layout; data: null }
  'selection.get': { params: null; data: string | null }
  'selection.set': { params: { key: string | null }; data: null }
  'tasks.list': { params: null; data: TaskSummary[] }
  'tasks.get': { params: { key: string }; data: TaskDetail }
  'repository.state': { params: { repository: string; key: string }; data: RepositoryState }
  'conversation.running': { params: null; data: string[] }
  'conversation.get': { params: { repository: string; key: string }; data: Conversation }
  'conversation.start': { params: { repository: string; key: string; fresh: boolean }; data: null }
  'conversation.stop': { params: { key: string }; data: null }
  'external.open': { params: { url: string }; data: null }
}

export type RpcMethod = keyof RpcMethods
