import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { adfToText } from '../server/adf.ts'
import { startApp, type App } from '../server/app.ts'
import { Conversations } from '../server/conversations.ts'
import { Databases } from '../server/databases.ts'
import type { McpAccess } from '../server/mcp.ts'
import { PythonSupport } from '../server/python.ts'
import type { Services } from '../server/services.ts'
import { SettingsStore } from '../server/settings.ts'
import type { Approval, QueryResult } from '../shared/rpc.ts'

const TIMEOUT = 1500
const access = new Map<string, McpAccess>()
const result: QueryResult = { columns: ['id'], rows: Array.from({ length: 300 }, (_, id) => [String(id)]), truncated: false, command: 'SELECT', affected: null, duration: 1 }
let dir: string
let app: App
let origin: string
let token: string
let databases: Databases
let python: PythonSupport

const services: Services = {
  listTasks: async () => [],
  getTask: async (key) => ({
    key, summary: 'Somar', type: 'Tarefa', status: 'Em Progresso', category: 'active', priority: null, labels: [], repository: 'app', url: `https://jira.example/${key}`,
    description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Somar dois números' }] }] },
  }),
  getRepositoryState: async () => ({
    git: { ok: true, data: { currentBranch: 'feature/DEV-7-x', changedFiles: 2, branch: null } },
    pullRequest: { ok: false, error: 'Não consegui ler o PR.' },
  }),
  openExternal: async () => undefined,
  listRepositories: () => ['app', 'outro'],
  getRepositoryPath: (repository) => join(dir, repository),
  getCurrentBranch: async () => 'feature/DEV-7-x',
}

interface Reply { status: number; text: string }
// node:http em vez de fetch, para poder falsificar Host e Origin.
function post(url: string, headers: Record<string, string>, body: unknown, method = 'POST'): { reply: Promise<Reply>; abort: () => void } {
  const { port, pathname } = new URL(url)
  const { promise: reply, resolve, reject } = Promise.withResolvers<Reply>()
  const req = request({ host: '127.0.0.1', port, path: pathname, method, headers: { 'content-type': 'application/json', ...headers } }, (response) => {
    let text = ''
    response.on('data', (chunk) => (text += chunk))
    response.on('end', () => resolve({ status: response.statusCode ?? 0, text }))
    response.on('error', reject)
  })
  req.on('error', reject)
  req.end(body === undefined ? undefined : JSON.stringify(body))
  return { reply, abort: () => (reply.catch(() => undefined), void req.destroy()) }
}
const auth = (key = 'DEV-7') => ({ authorization: `Bearer ${access.get(key)!.token}` })
const mcp = (method: string, params: unknown = {}, headers: Record<string, string> = {}) =>
  post(`${origin}/mcp`, { ...auth(), ...headers }, { jsonrpc: '2.0', id: 1, method, params }).reply
async function tool(name: string, args: unknown = {}, key = 'DEV-7'): Promise<{ text: string; isError: boolean }> {
  const { text } = await post(`${origin}/mcp`, auth(key), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }).reply
  const { result } = JSON.parse(/^data: (.+)$/m.exec(text)![1]!)
  return { text: result.content[0].text, isError: result.isError === true }
}
const rpc = async (method: string, params: unknown = null) =>
  JSON.parse((await post(`${origin}/api/rpc`, { origin, authorization: `Bearer ${token}` }, { method, params }).reply).text)
const poll = async () => (await rpc('assistant.poll')).data as { approvals: Approval[]; open: unknown[] }
const waiting = () =>
  vi.waitFor(async () => {
    const { approvals } = await poll()
    expect(approvals).toHaveLength(1)
    return approvals[0]!
  })
const editor = (change = {}) => rpc('editor.set', { repository: 'app', active: 'a.py', selection: { from: 2, to: 3, text: 'x = 1' }, open: ['a.py'], unsaved: ['a.py'], ...change })

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'devdex-'))
  mkdirSync(join(dir, 'dist'))
  for (const name of ['app', 'outro']) {
    mkdirSync(join(dir, name))
    execFileSync('git', ['-C', join(dir, name), 'init', '-q'])
    writeFileSync(join(dir, name, 'a.py'), 'valor: int = "texto"\n')
    writeFileSync(join(dir, name, '.env'), 'SEGREDO=1')
  }
  const entry = { host: '127.0.0.1', port: 1, database: 'dados', user: 'u' }
  writeFileSync(join(dir, 'databases.json'), JSON.stringify([
    { ...entry, project: 'app', name: 'local', environment: 'DEV' }, { ...entry, project: 'app', name: 'real', environment: 'PROD' }, { ...entry, project: 'outro', name: 'alheia', environment: 'DEV' },
  ]))
  databases = new Databases(join(dir, 'databases.json'), async () => 'x')
  python = new PythonSupport(() => null)
  const conversations = new Conversations({ dataDir: dir, transcriptsDir: dir, command: async () => ({ file: '', args: [] }) })
  // Em vez de arrancar o claude, guarda o acesso que ele receberia.
  vi.spyOn(conversations, 'start').mockImplementation(async (key, _cwd, _fresh, connect) => void access.set(key, connect!()))
  app = await startApp({ distDir: join(dir, 'dist'), settings: new SettingsStore(join(dir, 's.json')), services, conversations, python, databases, approvalTimeout: TIMEOUT })
  const url = new URL(app.createLaunchUrl())
  origin = url.origin
  token = JSON.parse((await post(`${origin}/api/session`, { origin }, { code: url.hash.replace('#code=', '') }).reply).text).data.token
  await rpc('conversation.start', { repository: 'app', key: 'DEV-7', fresh: false })
  await rpc('conversation.start', { repository: 'outro', key: 'DEV-8', fresh: false })
})
afterAll(async () => {
  await app.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})
beforeEach(() => void vi.restoreAllMocks())

test('recusa browsers, outros endereços e tokens errados', async () => {
  const status = async (headers: Record<string, string>, method = 'POST') => (await post(`${origin}/mcp`, { ...auth(), ...headers }, { jsonrpc: '2.0', id: 1, method: 'ping' }, method).reply).status
  expect(await status({})).toBe(200)
  expect(await status({ origin })).toBe(403)
  expect(await status({ origin: 'null' })).toBe(403)
  expect(await status({ host: 'mau.example' })).toBe(403)
  expect(await status({ authorization: 'Bearer errado' })).toBe(401)
  // O token da janela e o das conversas não servem um para o outro.
  expect(await status({ authorization: `Bearer ${token}` })).toBe(401)
  expect((await post(`${origin}/api/rpc`, { origin, ...auth() }, { method: 'layout.get' }).reply).status).toBe(401)
  expect((await post(`${origin}/mcp`, auth(), undefined, 'GET').reply).status).toBe(405)
})

test('apresenta-se e lista as ferramentas', async () => {
  const started = JSON.parse((await mcp('initialize', { protocolVersion: '2025-06-18' })).text).result
  expect(started).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'devdex' } })
  expect(JSON.parse((await mcp('initialize', { protocolVersion: '1999-01-01' })).text).result.protocolVersion).toBe('2025-11-25')
  expect((await post(`${origin}/mcp`, auth(), { jsonrpc: '2.0', method: 'notifications/initialized' }).reply).status).toBe(202)
  const { tools } = JSON.parse((await mcp('tools/list')).text).result
  expect(tools.map(({ name }: { name: string }) => name)).toEqual(['context', 'editor_open', 'diagnostics', 'tests_run', 'tests_results', 'db_connections', 'db_schema', 'db_query', 'console_results'])
  expect(JSON.parse((await mcp('resources/list')).text).error.code).toBe(-32601)
  expect(await tool('constructor')).toEqual({ text: 'Essa ferramenta não existe.', isError: true })
})

test('o contexto junta a tarefa, o Git e o editor do próprio projeto', async () => {
  await editor()
  const { text } = await tool('context')
  for (const part of ['Título: Somar', 'Somar dois números', 'feature/DEV-7-x', 'Não consegui ler o PR.', 'Ficheiro ativo: a.py', 'da linha 2 à 3', 'x = 1', 'por guardar, que ainda não estão no disco: a.py']) expect(text).toContain(part)
  const other = await tool('context', {}, 'DEV-8')
  expect(other.text).toContain('noutro projeto')
  expect(other.text).not.toContain('x = 1')
  expect((await rpc('editor.set', { repository: 'app', open: 'a.py' })).ok).toBe(false)
})

test('abre ficheiros só do projeto à vista e nunca os protegidos', async () => {
  await editor()
  expect((await tool('editor_open', { path: 'a.py', line: 1 })).isError).toBe(false)
  expect((await poll()).open).toEqual([{ repository: 'app', path: 'a.py', line: 1 }])
  expect((await poll()).open).toEqual([])
  for (const args of [{ path: '.env' }, { path: '../outro/a.py' }, { path: 'a.py', line: 0 }, {}]) expect((await tool('editor_open', args)).isError).toBe(true)
  expect((await tool('editor_open', { path: 'a.py' }, 'DEV-8')).text).toContain('noutro projeto')
  expect((await poll()).open).toEqual([])
  expect((await tool('diagnostics', { path: '.env' })).isError).toBe(true)
  expect((await tool('diagnostics', { path: 'a.py' })).text).toMatch(/a\.py:1:\d+ error/)
}, 30_000)

test('consulta em DEV sem perguntar, até 200 linhas e só de leitura', async () => {
  const read = vi.spyOn(databases, 'read').mockResolvedValue(result)
  expect((await tool('db_connections')).text).toBe('local: DEV, base de dados dados\nreal: PROD, base de dados dados')
  const reply = JSON.parse((await tool('db_query', { connection: 'local', sql: 'SELECT 1' })).text)
  expect(reply).toMatchObject({ columns: ['id'], truncated: true })
  expect(reply.rows).toHaveLength(200)
  expect(read).toHaveBeenCalledWith('app', 'local', 'SELECT 1', 200)
  for (const sql of ['DELETE FROM x', "COPY x TO PROGRAM 'y'", 'SELECT 1 \u202e']) expect((await tool('db_query', { connection: 'local', sql })).isError).toBe(true)
  expect((await tool('db_query', { connection: 'alheia', sql: 'SELECT 1' })).text).toContain('não existe neste projeto')
  expect(read).toHaveBeenCalledTimes(1)
})

test('em PROD cada consulta espera por autorização', async () => {
  const read = vi.spyOn(databases, 'read').mockResolvedValue(result)
  const ask = () => tool('db_query', { connection: 'real', sql: 'SELECT segredo' })
  const allowed = ask()
  const first = await waiting()
  expect(first).toMatchObject({ task: 'DEV-7', production: true, detail: 'SELECT segredo' })
  expect(read).not.toHaveBeenCalled()
  await rpc('assistant.answer', { id: first.id, allow: true })
  expect((await allowed).isError).toBe(false)

  const refused = ask()
  await rpc('assistant.answer', { id: (await waiting()).id, allow: 'true' })
  expect(await refused).toMatchObject({ isError: true, text: expect.stringContaining('recusou') })
  const expired = ask()
  await waiting()
  expect((await expired).text).toContain('não respondeu a tempo')
  expect((await poll()).approvals).toEqual([])
  expect(read).toHaveBeenCalledTimes(1)
})

test('o esquema e os resultados da consola em PROD também esperam', async () => {
  const tables = vi.spyOn(databases, 'tables').mockResolvedValue([])
  vi.spyOn(databases, 'query').mockResolvedValue(result)
  await rpc('database.query', { repository: 'app', connection: 'real', sql: 'SELECT salario', write: false })
  expect((await tool('context')).text).not.toContain('salario')
  for (const [name, args] of [['db_schema', { connection: 'real' }], ['console_results', {}]] as const) {
    const refused = tool(name, args)
    await rpc('assistant.answer', { id: (await waiting()).id, allow: false })
    expect((await refused).text).not.toContain('salario')
  }
  expect(tables).not.toHaveBeenCalled()
  await rpc('database.query', { repository: 'app', connection: 'local', sql: 'SELECT 1', write: false })
  expect((await tool('console_results')).text).toContain('"rows":[["0"]')
  expect((await tool('console_results', {}, 'DEV-8')).text).toContain('ainda não correu')
})

test('correr testes espera por autorização', async () => {
  const start = vi.spyOn(python, 'startTests').mockResolvedValue()
  const refused = tool('tests_run', { target: 'all' })
  await rpc('assistant.answer', { id: (await waiting()).id, allow: false })
  expect((await refused).isError).toBe(true)
  expect(start).not.toHaveBeenCalled()
  const allowed = tool('tests_run', { target: 'file', path: 'a.py' })
  await rpc('assistant.answer', { id: (await waiting()).id, allow: true })
  expect((await allowed).isError).toBe(false)
  expect(start).toHaveBeenCalledWith(join(dir, 'app'), { target: 'file', path: 'a.py' })
  expect((await tool('tests_run', { target: 'file', path: '-x.py' })).isError).toBe(true)
  expect((await tool('tests_results')).text).toContain('ambiente Python')
})

test('um pedido cancelado, desligado ou de uma conversa que acabou deixa de esperar', async () => {
  const body = { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'tests_run', arguments: { target: 'all' } } }
  const empty = () => vi.waitFor(async () => expect((await poll()).approvals).toEqual([]), { timeout: 1000 })
  const start = vi.spyOn(python, 'startTests').mockResolvedValue()
  const dropped = post(`${origin}/mcp`, auth(), body)
  await waiting()
  dropped.abort()
  await empty()

  const cancelled = post(`${origin}/mcp`, auth(), body).reply
  await waiting()
  await post(`${origin}/mcp`, auth(), { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 9 } }).reply
  expect((await cancelled).text).toContain('cancelado')

  const ended = post(`${origin}/mcp`, auth('DEV-8'), body).reply
  await waiting()
  access.get('DEV-8')!.close()
  expect((await ended).text).toContain('cancelado')
  expect((await post(`${origin}/mcp`, auth('DEV-8'), body).reply).status).toBe(401)
  expect(start).not.toHaveBeenCalled()
})

test('o token chega ao claude só pela variável de ambiente', async () => {
  const data = mkdtempSync(join(tmpdir(), 'devdex-'))
  const close = vi.fn()
  const script = join(data, 'ver.mjs')
  writeFileSync(script, "const token = process.env.DEVDEX_MCP_TOKEN; console.log(`${token} nos argumentos: ${process.argv.join(' ').includes(token)}`)")
  const conversations = new Conversations({ dataDir: data, transcriptsDir: data, command: async () => ({ file: process.execPath, args: [script] }) })
  const seen = { text: '' }
  await conversations.start('DEV-1', data, false, () => ({ url: 'http://127.0.0.1:1/mcp', token: 'tok-123', close }))
  conversations.attach('DEV-1', { cols: 300, rows: 30 }, { write: (text) => void (seen.text += text), close: () => undefined })
  await vi.waitFor(() => expect(close).toHaveBeenCalled(), 8000)
  const config = readFileSync(join(data, 'claude-mcp.json'), 'utf8')
  expect(config).toContain('${DEVDEX_MCP_TOKEN}')
  expect(config).not.toContain('tok-123')
  await vi.waitFor(() => expect(seen.text).toContain('tok-123 nos argumentos: false'))
  const { permissions } = JSON.parse(readFileSync(join(data, 'claude-settings.json'), 'utf8'))
  expect(permissions.allow).not.toContain('mcp__devdex__db_query')
  rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}, 15_000)

test('passa o texto do Jira a texto simples', () => {
  const text = (value: string) => ({ type: 'text', text: value })
  const item = (value: string) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [text(value)] }] })
  expect(adfToText({ type: 'doc', content: [{ type: 'heading', content: [text('Critérios')] }, { type: 'bulletList', content: [item('um'), item('dois')] }] })).toBe('## Critérios\n- um\n- dois')
  expect(adfToText(null)).toBe('')
})
