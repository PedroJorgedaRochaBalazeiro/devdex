import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join, resolve, sep } from 'node:path'
import type { RpcMethod, RpcMethods, RpcResult } from '../shared/rpc.ts'
import { SafeError } from './errors.ts'
import type { Services } from './services.ts'
import { parseLayout, type SettingsStore } from './settings.ts'

const HOST = '127.0.0.1'
const MAX_BODY = 64 * 1024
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

function createHandlers(settings: SettingsStore, services: Services): Handlers {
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
    'repository.state': (params) => {
      const repository = field(params, 'repository')
      if (typeof repository !== 'string') throw new SafeError(400, 'Repositório inválido.')
      return services.getRepositoryState(repository, taskKey(params))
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

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  if (request.headers['content-type'] !== 'application/json') throw new SafeError(415, 'Pedido inválido.')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY) throw new SafeError(413, 'Pedido demasiado grande.')
    chunks.push(chunk)
  }
  let body: unknown
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new SafeError(400, 'Pedido inválido.')
  }
  if (typeof body !== 'object' || body === null) throw new SafeError(400, 'Pedido inválido.')
  return body as Record<string, unknown>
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

export async function startApp(options: { distDir: string; settings: SettingsStore; services: Services }): Promise<App> {
  const dist = resolve(options.distDir)
  const handlers = createHandlers(options.settings, options.services)
  const token = randomBytes(32).toString('base64url')
  const expected = Buffer.from(`Bearer ${token}`)
  const codes = new Map<string, number>()
  let origin = ''

  function isAuthorized(request: IncomingMessage): boolean {
    const received = Buffer.from(request.headers.authorization ?? '')
    return received.length === expected.length && timingSafeEqual(received, expected)
  }

  async function handleApi(path: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'POST') throw new SafeError(405, 'Pedido inválido.')
    // O browser envia sempre Origin num POST: outro site, ou nenhum, é recusado.
    if (request.headers.origin !== origin) throw new SafeError(403, 'Origem recusada.')

    if (path === '/api/session') {
      const { code } = await readJson(request)
      const expires = typeof code === 'string' ? codes.get(code) : undefined
      if (typeof code === 'string') codes.delete(code)
      if (expires === undefined || expires < Date.now()) throw new SafeError(401, 'Sessão inválida. Abre o DevDex outra vez.')
      return send(response, 200, { ok: true, data: { token } })
    }
    if (!isAuthorized(request)) throw new SafeError(401, 'Sessão inválida. Abre o DevDex outra vez.')
    if (path !== '/api/rpc') throw new SafeError(404, 'Pedido desconhecido.')

    const { method, params } = await readJson(request)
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
    close: () =>
      new Promise((done) => {
        server.close(() => done())
        server.closeAllConnections()
      }),
  }
}
