import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join, resolve, sep } from 'node:path'
import { TERMINAL_PROTOCOL, type ChangeScope, type RpcMethod, type RpcMethods, type RpcResult, type EditorSelection, type EditorState, type QueryResult, type TextPosition } from '../shared/rpc.ts'
import { Approvals } from './approvals.ts'
import { readJson } from './body.ts'
import type { Conversations } from './conversations.ts'
import type { Databases } from './databases.ts'
import { SafeError } from './errors.ts'
import { ProjectFiles } from './files.ts'
import { McpServer, type McpAccess } from './mcp.ts'
import { run } from './process.ts'
import type { PythonSupport } from './python.ts'
import type { TestTarget } from './pytestRunner.ts'
import type { Services } from './services.ts'
import { parseLayout, type SettingsStore } from './settings.ts'
import { connectTerminal, createTerminalServer, parseSize } from './terminal.ts'
import { Workspace } from './workspace.ts'

const HOST = '127.0.0.1'
// Cabe um ficheiro de 1 MB, mesmo com todos os caracteres escapados em JSON.
const MAX_BODY = 8 * 1024 * 1024
const MAX_SESSION_BODY = 1024
const MAX_CODE = 1024 * 1024
const MAX_SELECTION = 20_000
const MAX_TABS = 200
const CODE_LIFETIME = 60_000

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; " +
    "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Cache-Control': 'no-store',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
}

type Handlers = { [M in RpcMethod]: (params: unknown) => RpcMethods[M]['data'] | Promise<RpcMethods[M]['data']> }

const TASK_KEY = /^[A-Z][A-Z0-9_]+-\d{1,9}$/

function field(params: unknown, name: string): unknown {
  return typeof params === 'object' && params !== null ? (params as Record<string, unknown>)[name] : undefined
}

function taskKey(params: unknown): string {
  const key = field(params, 'key')
  if (typeof key !== 'string' || !TASK_KEY.test(key)) throw new SafeError(400, 'Chave de tarefa inválida.')
  return key
}

function repositoryName(params: unknown): string {
  const repository = field(params, 'repository')
  if (typeof repository !== 'string') throw new SafeError(400, 'Repositório inválido.')
  return repository
}

function text(params: unknown, name: string): string {
  const value = field(params, name)
  if (typeof value !== 'string') throw new SafeError(400, 'Pedido inválido.')
  return value
}

function changeScope(params: unknown): ChangeScope {
  const scope = field(params, 'scope')
  if (scope !== 'task' && scope !== 'uncommitted') throw new SafeError(400, 'Pedido inválido.')
  return scope
}

function searchText(params: unknown): string {
  const query = text(params, 'query').trim()
  if (query.length < 2 || query.length > 200 || /[\0\r\n]/.test(query)) throw new SafeError(400, 'Escreve entre 2 e 200 caracteres.')
  return query
}

function count(params: unknown, name: string): number {
  const value = field(params, name)
  if (!Number.isInteger(value) || Number(value) < 0) throw new SafeError(400, 'Pedido inválido.')
  return Number(value)
}

/** Texto do editor, posição e caminho de um ficheiro Python. */
function code(params: unknown): { path: string; content: string } {
  const path = text(params, 'path')
  const content = text(params, 'content')
  if (!/\.pyi?$/.test(path)) throw new SafeError(400, 'Este ficheiro não é de Python.')
  if (content.length > MAX_CODE) throw new SafeError(413, 'O ficheiro é demasiado grande.')
  return { path, content }
}

function position(params: unknown): TextPosition {
  const value = field(params, 'position')
  return { line: count(value, 'line'), character: count(value, 'character') }
}

function testTarget(params: unknown): TestTarget {
  const target = field(params, 'target')
  if (target === 'all' || target === 'failed') return { target }
  const path = text(params, 'path')
  if (target !== 'file' || !path.endsWith('.py')) throw new SafeError(400, 'Pedido inválido.')
  return { target, path }
}

function editorState(params: unknown): EditorState {
  const invalid = new SafeError(400, 'Estado do editor inválido.')
  const optional = (name: string): string | null => {
    const value = field(params, name)
    if (value !== null && typeof value !== 'string') throw invalid
    return value
  }
  const paths = (name: string): string[] => {
    const value = field(params, name)
    if (!Array.isArray(value) || value.length > MAX_TABS || !value.every((path) => typeof path === 'string')) throw invalid
    return value
  }
  const chosen = field(params, 'selection')
  const selection: EditorSelection | null =
    chosen === null ? null : { from: count(chosen, 'from'), to: count(chosen, 'to'), text: text(chosen, 'text').slice(0, MAX_SELECTION) }
  return { repository: optional('repository'), active: optional('active'), selection, open: paths('open'), unsaved: paths('unsaved') }
}

interface HandlerOptions extends AppOptions {
  approvals: Approvals
  workspace: Workspace
  connectMcp: (key: string, repository: string) => McpAccess
}

function createHandlers({ settings, services, conversations, python, databases, approvals, workspace, connectMcp }: HandlerOptions): Handlers {
  const root = (params: unknown): string => services.getRepositoryPath(repositoryName(params))
  const project = (params: unknown): string => {
    root(params)
    return repositoryName(params)
  }
  const files = (params: unknown): ProjectFiles => new ProjectFiles(run, root(params))
  return {
    'layout.get': () => settings.layout,
    'layout.set': (params) => {
      const layout = parseLayout(params)
      if (!layout) throw new SafeError(400, 'Tamanhos de painel inválidos.')
      settings.layout = layout
      return null
    },
    'selection.get': () => settings.selectedTask,
    'selection.set': (params) => {
      settings.selectedTask = field(params, 'key') === null ? null : taskKey(params)
      return null
    },
    'tasks.list': () => services.listTasks(),
    'tasks.get': (params) => services.getTask(taskKey(params)),
    'repository.state': (params) => services.getRepositoryState(repositoryName(params), taskKey(params)),
    'files.list': (params) => files(params).list(),
    'files.read': (params) => files(params).read(text(params, 'path')),
    'files.write': (params) => files(params).write(text(params, 'path'), text(params, 'content'), text(params, 'version')),
    'files.search': (params) => files(params).search(searchText(params)),
    'files.blame': (params) => files(params).blame(text(params, 'path')),
    'changes.list': (params) => files(params).changes(changeScope(params)),
    'changes.diff': (params) => files(params).diff(changeScope(params), text(params, 'path')),
    'python.problems': (params) => {
      const { path, content } = code(params)
      return python.language(root(params)).problems(path, content)
    },
    'python.complete': (params) => {
      const { path, content } = code(params)
      return python.language(root(params)).complete(path, content, position(params))
    },
    'python.describe': (params) => python.language(root(params)).describe(count(params, 'batch'), count(params, 'index')),
    'python.hover': (params) => {
      const { path, content } = code(params)
      return python.language(root(params)).hover(path, content, position(params))
    },
    'python.definition': (params) => {
      const { path, content } = code(params)
      return python.language(root(params)).definition(path, content, position(params))
    },
    'tests.start': async (params) => {
      await python.startTests(root(params), testTarget(params))
      return null
    },
    'tests.state': (params) => python.testState(root(params)),
    'tests.stop': async (params) => {
      await python.stopTests(root(params))
      return null
    },
    'database.projects': () =>
      services.listRepositories().map((name) => ({
        name,
        connections: databases.list(name).length,
        hasEnv: existsSync(join(services.getRepositoryPath(name), '.env')),
      })),
    'database.connections': (params) => databases.list(project(params)),
    'database.tables': (params) => databases.tables(project(params), text(params, 'connection')),
    'database.query': async (params) => {
      const sql = text(params, 'sql')
      const write = field(params, 'write')
      if (!sql.trim() || sql.length > MAX_CODE || sql.includes('\0') || typeof write !== 'boolean') throw new SafeError(400, 'Escreve uma instrução SQL.')
      const repository = project(params)
      const connection = text(params, 'connection')
      const environment = databases.list(repository).find(({ name }) => name === connection)?.environment ?? 'PROD'
      const record = (outcome: { result: QueryResult } | { error: string }): void =>
        workspace.recordConsole(repository, { connection, environment, sql, at: new Date(), outcome })
      try {
        const result = await databases.query(repository, connection, sql, write)
        record({ result })
        return result
      } catch (error) {
        if (error instanceof SafeError) record({ error: error.message })
        throw error
      }
    },
    'database.cancel': async (params) => {
      await databases.cancel(project(params), text(params, 'connection'))
      return null
    },
    'conversation.running': () => conversations.running(),
    'conversation.get': async (params) => {
      const key = taskKey(params)
      const currentBranch = await services.getCurrentBranch(repositoryName(params))
      const onTaskBranch = currentBranch?.startsWith(`feature/${key}-`) ?? false
      return { status: conversations.status(key), currentBranch, onTaskBranch }
    },
    'conversation.start': async (params) => {
      const path = services.getRepositoryPath(repositoryName(params))
      const key = taskKey(params)
      await conversations.start(key, path, field(params, 'fresh') === true, () => connectMcp(key, repositoryName(params)))
      return null
    },
    'conversation.stop': async (params) => {
      await conversations.stop(taskKey(params))
      return null
    },
    'editor.set': (params) => {
      workspace.editor = editorState(params)
      return null
    },
    'assistant.poll': () => ({ approvals: approvals.list(), open: workspace.takeOpening() }),
    'assistant.answer': (params) => {
      // Só um "sim" explícito permite.
      approvals.answer(text(params, 'id'), field(params, 'allow') === true)
      return null
    },
    'external.open': async (params) => {
      const url = URL.parse(String(field(params, 'url')))
      // Só páginas web: outros protocolos podem abrir programas.
      if (!url || !['https:', 'http:'].includes(url.protocol)) throw new SafeError(400, 'Este link não pode ser aberto.')
      await services.openExternal(url.href)
      return null
    },
  }
}

function send(response: ServerResponse, status: number, body: RpcResult<unknown>): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body))
}

export interface App {
  server: Server
  /** Endereço com um código de uso único; o token nunca passa pela linha de comandos. */
  createLaunchUrl: () => string
  close: () => Promise<void>
}

export interface AppOptions {
  distDir: string
  settings: SettingsStore
  services: Services
  conversations: Conversations
  python: PythonSupport
  databases: Databases
  /** Tempo até recusar um pedido do Claude sem resposta. */
  approvalTimeout?: number
}

export async function startApp(options: AppOptions): Promise<App> {
  const dist = resolve(options.distDir)
  const token = randomBytes(32).toString('base64url')
  const expected = Buffer.from(token)
  const codes = new Map<string, number>()
  let origin = ''
  const approvals = new Approvals(options.approvalTimeout)
  const workspace = new Workspace()
  const mcp = new McpServer({ ...options, approvals, workspace })
  const handlers = createHandlers({ ...options, approvals, workspace, connectMcp: (key, repository) => mcp.open(`${origin}/mcp`, key, repository) })

  function isToken(value: string | undefined): boolean {
    const received = Buffer.from(value ?? '')
    return received.length === expected.length && timingSafeEqual(received, expected)
  }

  async function handleApi(path: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'POST') throw new SafeError(405, 'Pedido inválido.')
    // O browser envia sempre Origin num POST: outro site, ou nenhum, é recusado.
    if (request.headers.origin !== origin) throw new SafeError(403, 'Origem recusada.')

    if (path === '/api/session') {
      const { code } = await readJson(request, MAX_SESSION_BODY)
      const expires = typeof code === 'string' ? codes.get(code) : undefined
      if (typeof code === 'string') codes.delete(code)
      if (expires === undefined || expires < Date.now()) throw new SafeError(401, 'Sessão inválida. Abre o DevDex outra vez.')
      return send(response, 200, { ok: true, data: { token } })
    }
    if (!isToken(/^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1])) throw new SafeError(401, 'Sessão inválida. Abre o DevDex outra vez.')
    if (path !== '/api/rpc') throw new SafeError(404, 'Pedido desconhecido.')

    const { method, params } = await readJson(request, MAX_BODY)
    if (typeof method !== 'string' || !Object.hasOwn(handlers, method)) throw new SafeError(404, 'Pedido desconhecido.')
    send(response, 200, { ok: true, data: await handlers[method as RpcMethod](params) })
  }

  async function handleStatic(path: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'GET') throw new SafeError(405, 'Pedido inválido.')
    const file = resolve(join(dist, path === '/' ? 'index.html' : decodeURIComponent(path)))
    const type = MIME[extname(file)]
    if (!file.startsWith(dist + sep) || !type) throw new SafeError(404, 'Não encontrado.')
    let content: Buffer
    try {
      content = await readFile(file)
    } catch {
      throw new SafeError(404, 'Não encontrado.')
    }
    response.writeHead(200, { 'Content-Type': type }).end(content)
  }

  const server = createServer((request, response) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value)
    const run = async (): Promise<void> => {
      // Impede que outro domínio apontado para 127.0.0.1 chegue aqui (DNS rebinding).
      if (`http://${request.headers.host}` !== origin) throw new SafeError(403, 'Endereço recusado.')
      const path = (request.url ?? '/').split('?')[0] ?? '/'
      if (path === '/mcp') return mcp.handle(request, response)
      await (path.startsWith('/api/') ? handleApi : handleStatic)(path, request, response)
    }
    run().catch((error: unknown) => {
      if (!(error instanceof SafeError)) console.error('Erro inesperado:', error)
      if (response.headersSent) return void response.destroy()
      const safe = error instanceof SafeError ? error : new SafeError(500, 'Ocorreu um erro. Vê os detalhes na consola do DevDex.')
      response.setHeader('Connection', 'close')
      send(response, safe.status, { ok: false, error: safe.message })
    })
  })

  const terminals = createTerminalServer()
  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => socket.destroy())
    const url = URL.parse(request.url ?? '', origin)
    const [protocol, received] = (request.headers['sec-websocket-protocol'] ?? '').split(/,\s*/)
    const key = url?.searchParams.get('key') ?? ''
    const size = parseSize(Number(url?.searchParams.get('cols')), Number(url?.searchParams.get('rows')))
    // As mesmas verificações dos pedidos: Host, Origin e token.
    const allowed =
      `http://${request.headers.host}` === origin &&
      request.headers.origin === origin &&
      protocol === TERMINAL_PROTOCOL &&
      isToken(received)
    if (!allowed || url?.pathname !== '/terminal' || !TASK_KEY.test(key) || !size) {
      socket.end(`HTTP/1.1 ${allowed ? '400 Bad Request' : '403 Forbidden'}\r\nConnection: close\r\n\r\n`)
      return
    }
    terminals.handleUpgrade(request, socket, head, (client) => connectTerminal(client, options.conversations, key, size))
  })

  await new Promise<void>((done, fail) => {
    server.once('error', fail)
    server.listen(0, HOST, done)
  })
  origin = `http://${HOST}:${(server.address() as AddressInfo).port}`

  return {
    server,
    createLaunchUrl: () => {
      const now = Date.now()
      for (const [code, expires] of codes) if (expires < now) codes.delete(code)
      const code = randomBytes(24).toString('base64url')
      codes.set(code, now + CODE_LIFETIME)
      return `${origin}/#code=${code}`
    },
    close: async () => {
      await Promise.all([options.conversations.close(), options.python.close(), options.databases.close()])
      for (const client of terminals.clients) client.terminate()
      await new Promise<void>((done) => {
        server.close(() => done())
        server.closeAllConnections()
      })
    },
  }
}
