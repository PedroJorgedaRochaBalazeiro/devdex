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

export interface FileContent {
  /** Sempre com \n; ao guardar, o servidor repõe os fins de linha do ficheiro. */
  content: string
  /** Resumo do ficheiro lido. Ao guardar, prova que ninguém o alterou entretanto. */
  version: string
  /** Razão para não se poder editar; null se puder. */
  readOnly: string | null
}

export type WriteResult = { saved: true; version: string } | { saved: false }

export interface SearchResult {
  matches: { path: string; line: number; text: string }[]
  truncated: boolean
}

/** Alterações desde que a branch saiu da main, ou só as que não estão em commit. */
export type ChangeScope = 'task' | 'uncommitted'

export interface ChangedFile {
  path: string
  status: 'added' | 'modified' | 'deleted'
}

export interface FileDiff {
  before: string | null
  after: string | null
}

export interface Blame {
  commits: Record<string, { author: string; time: number; summary: string; committed: boolean }>
  /** Commit de cada linha. */
  lines: string[]
}

/** Linha e coluna a contar do zero, em unidades UTF-16, como no Pyright e no editor. */
export interface TextPosition {
  line: number
  character: number
}

export interface CodeProblem {
  start: TextPosition
  end: TextPosition
  severity: 'error' | 'warning' | 'info'
  message: string
  rule: string | null
}

export interface Completions {
  /** Identifica a lista, para pedir depois a documentação de um item. */
  batch: number
  items: { label: string; kind: number; sortText: string }[]
}

export type Definition = { found: 'inside'; path: string; line: number } | { found: 'outside' | 'none' }

export interface TestResult {
  id: string
  outcome: 'passed' | 'failed' | 'skipped' | 'error'
  path: string | null
  line: number | null
  message: string
}

export interface TestRun {
  status: 'idle' | 'running' | 'finished'
  /** Resultado geral, ou a razão para não se poder correr. */
  summary: string | null
  total: number | null
  results: TestResult[]
  output: string
}

export interface DatabaseConnection {
  name: string
  /** PROD é sempre só de leitura. */
  environment: 'DEV' | 'TEST' | 'PROD'
  host: string
  port: number
  database: string
  user: string
}

export interface DatabaseTable {
  schema: string
  name: string
  kind: 'table' | 'view'
  columns: { name: string; type: string; nullable: boolean; primary: boolean }[]
}

export interface QueryResult {
  columns: string[]
  rows: (string | null)[][]
  /** Há mais linhas do que as mostradas. */
  truncated: boolean
  command: string | null
  /** Linhas alteradas, quando a instrução não devolve resultados. */
  affected: number | null
  duration: number
}

export interface EditorSelection {
  /** Linhas a contar do 1. */
  from: number
  to: number
  text: string
}

/** O que está aberto no editor, para o Claude saber do que se fala. */
export interface EditorState {
  repository: string | null
  active: string | null
  selection: EditorSelection | null
  open: string[]
  unsaved: string[]
}

export interface EditorTarget {
  repository: string
  path: string
  line: number | null
}

/** Pedido do Claude que só avança se o utilizador permitir. */
export interface Approval {
  id: string
  task: string
  title: string
  detail: string
  production: boolean
}

/** Projeto local, para escolher de quem é a base de dados. */
export interface DatabaseProject {
  name: string
  connections: number
  /** Se existe um .env de onde ler a ligação. O conteúdo nunca sai do projeto. */
  hasEnv: boolean
}

interface ConnectionParams {
  repository: string
  connection: string
}

interface CodeParams {
  repository: string
  path: string
  content: string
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
  'files.list': { params: { repository: string }; data: string[] }
  'files.read': { params: { repository: string; path: string }; data: FileContent }
  'files.write': { params: { repository: string; path: string; content: string; version: string }; data: WriteResult }
  'files.search': { params: { repository: string; query: string }; data: SearchResult }
  'files.blame': { params: { repository: string; path: string }; data: Blame }
  'changes.list': { params: { repository: string; scope: ChangeScope }; data: ChangedFile[] }
  'changes.diff': { params: { repository: string; scope: ChangeScope; path: string }; data: FileDiff }
  'python.problems': { params: CodeParams; data: CodeProblem[] }
  'python.complete': { params: CodeParams & { position: TextPosition }; data: Completions }
  'python.describe': { params: { repository: string; batch: number; index: number }; data: string | null }
  'python.hover': { params: CodeParams & { position: TextPosition }; data: string | null }
  'python.definition': { params: CodeParams & { position: TextPosition }; data: Definition }
  'tests.start': { params: { repository: string; target: 'all' | 'failed' } | { repository: string; target: 'file'; path: string }; data: null }
  'tests.state': { params: { repository: string }; data: TestRun }
  'tests.stop': { params: { repository: string }; data: null }
  'database.projects': { params: null; data: DatabaseProject[] }
  'database.connections': { params: { repository: string }; data: DatabaseConnection[] }
  'database.tables': { params: ConnectionParams; data: DatabaseTable[] }
  'database.query': { params: ConnectionParams & { sql: string; write: boolean }; data: QueryResult }
  'database.cancel': { params: ConnectionParams; data: null }
  'conversation.running': { params: null; data: string[] }
  'conversation.get': { params: { repository: string; key: string }; data: Conversation }
  'conversation.start': { params: { repository: string; key: string; fresh: boolean }; data: null }
  'conversation.stop': { params: { key: string }; data: null }
  'editor.set': { params: EditorState; data: null }
  'assistant.poll': { params: null; data: { approvals: Approval[]; open: EditorTarget[] } }
  'assistant.answer': { params: { id: string; allow: boolean }; data: null }
  'external.open': { params: { url: string }; data: null }
}

export type RpcMethod = keyof RpcMethods
