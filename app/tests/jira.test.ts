import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { listRepositories, repositoryPath, type Config } from '../server/config.ts'
import { JiraReader } from '../server/jira.ts'

let root: string
let config: Config
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'devdex-'))
  for (const name of ['app', 'outra']) mkdirSync(join(root, name, '.git'), { recursive: true })
  mkdirSync(join(root, 'sem-git'))
  config = { site: 'https://exemplo.atlassian.net', cloudId: 'nuvem', projectKey: 'DEV', projects: { outra: 'JOB', 'sem-git': 'DEV' }, projectsRoot: root }
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

const VARIABLES: Record<string, string> = { JIRA_EMAIL: 'eu@example.com', JIRA_READ_TOKEN: 'leitura', JIRA_API_TOKEN: 'escrita' }
const issue = (key: string, labels: string[] = []) => ({
  key,
  fields: {
    summary: `Tarefa ${key}`,
    issuetype: { name: 'Tarefa' },
    status: { name: 'In Review', statusCategory: { key: 'indeterminate' } },
    priority: null,
    labels,
  },
})

function setup(reply: (url: URL) => { status?: number; body?: unknown }, variables = VARIABLES) {
  const calls: { url: URL; init: RequestInit }[] = []
  const fake = vi.fn(async (input: unknown, init: RequestInit = {}) => {
    const url = new URL(String(input))
    calls.push({ url, init })
    const { status = 200, body = {} } = reply(url)
    return new Response(JSON.stringify(body), { status })
  })
  const jira = new JiraReader(config, { getVariable: async (name) => variables[name], fetch: fake as unknown as typeof fetch })
  return { jira, calls }
}

test('lê todas as páginas, só com o token de leitura e pelo gateway', async () => {
  const { jira, calls } = setup((url) =>
    url.searchParams.has('nextPageToken')
      ? { body: { issues: [issue('DEV-2')] } }
      : { body: { issues: [issue('DEV-1', ['app', 'urgente'])], nextPageToken: 'p2' } },
  )

  const tasks = await jira.list()

  expect(tasks.map(({ key }) => key)).toEqual(['DEV-1', 'DEV-2'])
  expect(tasks[0]).toMatchObject({ category: 'active', status: 'In Review', repository: 'app', priority: null })
  for (const { url, init } of calls) {
    expect(url.href).toMatch(/^https:\/\/api\.atlassian\.com\/ex\/jira\/nuvem\/rest\/api\/3\//)
    expect(init.method ?? 'GET').toBe('GET')
    expect((init.headers as Record<string, string>)['Authorization']).toBe(`Basic ${btoa('eu@example.com:leitura')}`)
  }
})

test('procura em todos os projetos, sem as concluídas', async () => {
  const { jira, calls } = setup(() => ({ body: { issues: [issue('JOB-1'), issue('JOB-2', ['app']), issue('DEV-3')] } }))

  expect((await jira.list()).map(({ repository }) => repository)).toEqual(['outra', 'app', null])
  const jql = calls[0]!.url.searchParams.get('jql')!
  expect(jql).toContain('project IN ("DEV", "JOB")')
  expect(jql).toContain('statusCategory != Done')
  expect(jql).not.toContain(' OR ')
})

test('sem token de leitura não recorre ao de escrita', async () => {
  const { jira, calls } = setup(() => ({}), { JIRA_EMAIL: 'eu@example.com', JIRA_API_TOKEN: 'escrita' })

  await expect(jira.list()).rejects.toThrow('Falta o token de leitura')
  expect(calls).toHaveLength(0)
})

test('uma lista vazia como anónimo é um token recusado', async () => {
  const { jira } = setup((url) => ({ body: url.pathname.endsWith('/myself') ? {} : { issues: [] } }))

  await expect(jira.list()).rejects.toThrow('recusou o token')
})

test('uma lista vazia com sessão válida é aceite', async () => {
  const { jira } = setup((url) => ({ body: url.pathname.endsWith('/myself') ? { accountId: 'eu' } : { issues: [] } }))

  expect(await jira.list()).toEqual([])
})

test.each([
  [400, 'Confirma se os projetos'],
  [401, 'recusou o token'],
  [404, 'não encontrada'],
  [500, 'erro (500)'],
])('traduz o estado %i', async (status, message) => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const { jira } = setup(() => ({ status, body: { segredo: 'x' } }))

  await expect(jira.get('DEV-1')).rejects.toThrow(message)
})

test('uma falha de rede não regista o token', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  log.mockClear()
  const { jira } = setup(() => {
    throw new TypeError(`falhou ${btoa('eu@example.com:leitura')}`)
  })

  await expect(jira.get('DEV-1')).rejects.toThrow('Não consegui ligar ao Jira')
  expect(JSON.stringify(log.mock.calls)).not.toContain(btoa('eu@example.com:leitura'))
})

test('duas etiquetas com repositório não escolhem nenhum', async () => {
  const { jira } = setup(() => ({ body: issue('DEV-1', ['app', 'outra']) }))

  expect(await jira.get('DEV-1')).toMatchObject({ repository: null, url: 'https://exemplo.atlassian.net/browse/DEV-1', description: null })
})

test.each(['..', '.', '../app', 'app/..', 'C:\\Windows', 'sem-git', 'nada', ''])('não aceita "%s" como repositório', (name) => {
  expect(repositoryPath(root, name)).toBeNull()
})

test('só lista pastas que são repositórios Git', () => {
  expect(listRepositories(root)).toEqual(['app', 'outra'])
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  expect(() => listRepositories(join(root, 'nada'))).toThrow('Não consegui ler a pasta dos projetos')
})
