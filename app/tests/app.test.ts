import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { startApp, type App } from '../server/app.ts'
import { SettingsStore } from '../server/settings.ts'
import type { Services } from '../server/services.ts'
import { DEFAULT_LAYOUT } from '../shared/rpc.ts'

const services = {
  listTasks: vi.fn(async () => []),
  getTask: vi.fn(async () => {
    throw new Error('detalhe interno')
  }),
  getRepositoryState: vi.fn(),
  openExternal: vi.fn(async () => undefined),
} satisfies Services

let dir: string
let app: App
let origin: string
let token: string

interface Reply {
  status: number
  text: string
  headers: Record<string, unknown>
}

// node:http em vez de fetch, para poder falsificar Host e Origin.
function call(path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
  return new Promise((done, fail) => {
    const { port } = new URL(origin)
    const { method = 'GET', headers = {}, body } = options
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (response) => {
      let text = ''
      response.on('data', (chunk) => (text += chunk))
      response.on('end', () => done({ status: response.statusCode ?? 0, text, headers: response.headers }))
    })
    req.on('error', fail)
    req.end(body)
  })
}

const json = () => ({ origin, 'content-type': 'application/json' })
const rpc = (method: string, params: unknown = null, headers: Record<string, string> = {}) =>
  call('/api/rpc', {
    method: 'POST',
    headers: { ...json(), authorization: `Bearer ${token}`, ...headers },
    body: JSON.stringify({ method, params }),
  })
const exchange = (code: string) => call('/api/session', { method: 'POST', headers: json(), body: JSON.stringify({ code }) })

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'devdex-'))
  mkdirSync(join(dir, 'dist'))
  writeFileSync(join(dir, 'dist', 'index.html'), '<p>DevDex</p>')
  writeFileSync(join(dir, 'fora.js'), 'segredo')
  app = await startApp({ distDir: join(dir, 'dist'), settings: new SettingsStore(join(dir, 'settings.json')), services })
  const url = new URL(app.createLaunchUrl())
  origin = url.origin
  const code = url.hash.replace('#code=', '')
  token = JSON.parse((await exchange(code)).text).data.token
  expect((await exchange(code)).status).toBe(401)
})
afterAll(async () => {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
})

test('só escuta em 127.0.0.1', () => {
  expect(app.server.address()).toMatchObject({ address: '127.0.0.1' })
})

test('serve a página com CSP', async () => {
  const reply = await call('/')

  expect(reply).toMatchObject({ status: 200, text: '<p>DevDex</p>' })
  expect(reply.headers['content-security-policy']).toContain("script-src 'self'")
})

test.each(['/../fora.js', '/..%2ffora.js', '/..%5cfora.js', '/%00.js', '/nada.js', '/%E0%A4%A'])('não serve %s', async (path) => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const reply = await call(path)

  expect(reply.status).toBeGreaterThanOrEqual(400)
  expect(reply.text).not.toContain('segredo')
})

test('recusa outro Host', async () => {
  expect((await call('/', { headers: { host: 'site-malicioso.example' } })).status).toBe(403)
})

test.each<Record<string, string>>([{ origin: 'https://site-malicioso.example' }, { origin: 'null' }, { origin: '' }])(
  'recusa a origem %j',
  async (headers) => {
    expect((await rpc('layout.get', null, headers)).status).toBe(403)
  },
)

test.each(['', 'Bearer errado', 'Bearer '])('recusa a autorização "%s"', async (authorization) => {
  expect((await rpc('layout.get', null, { authorization })).status).toBe(401)
})

test('recusa códigos inventados', async () => {
  expect((await exchange('inventado')).status).toBe(401)
})

test('guarda e devolve os tamanhos', async () => {
  expect(JSON.parse((await rpc('layout.get')).text)).toEqual({ ok: true, data: DEFAULT_LAYOUT })
  const layout = { ...DEFAULT_LAYOUT, rows: { main: 50, panel: 50 } }

  expect((await rpc('layout.set', layout)).status).toBe(200)
  expect(JSON.parse((await rpc('layout.get')).text).data).toEqual(layout)
})

test('recusa dados inválidos, métodos desconhecidos e pedidos enormes', async () => {
  expect((await rpc('layout.set', { columns: {} })).status).toBe(400)
  expect((await rpc('constructor')).status).toBe(404)
  expect((await rpc('layout.set', 'x'.repeat(70_000))).status).toBe(413)
})

test('guarda a tarefa escolhida e recusa chaves inválidas', async () => {
  expect((await rpc('selection.set', { key: 'DEV-3' })).status).toBe(200)
  expect(JSON.parse((await rpc('selection.get')).text).data).toBe('DEV-3')
  expect((await rpc('selection.set', { key: '../DEV' })).status).toBe(400)
  expect((await rpc('selection.set', { key: null })).status).toBe(200)
  expect(JSON.parse((await rpc('selection.get')).text).data).toBeNull()
})

test('um erro inesperado não mostra detalhes', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const reply = await rpc('tasks.get', { key: 'DEV-1' })

  expect(reply.status).toBe(500)
  expect(reply.text).not.toContain('detalhe interno')
})

test('só abre páginas web', async () => {
  for (const url of ['file:///C:/Windows', 'ms-settings:', 'javascript:alert(1)', 'calc', null]) {
    expect((await rpc('external.open', { url })).status).toBe(400)
  }
  expect(services.openExternal).not.toHaveBeenCalled()
  await rpc('external.open', { url: 'https://example.com/a?b=1&c=2' })
  expect(services.openExternal).toHaveBeenCalledExactlyOnceWith('https://example.com/a?b=1&c=2')
})
