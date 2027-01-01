import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Conversations } from '../server/conversations.ts'

const WAIT = 8000
const command = async () => ({ file: process.execPath, args: [join(import.meta.dirname, 'fake-claude.ts')] })
let dir: string
let conversations: Conversations
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'devdex-'))
  mkdirSync(join(dir, 'transcritos', 'projeto'), { recursive: true })
  mkdirSync(join(dir, 'repo'))
  conversations = new Conversations({ dataDir: dir, transcriptsDir: join(dir, 'transcritos'), command })
})
afterEach(async () => {
  await conversations.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const id = (key = 'DEV-1') => readFileSync(join(dir, 'conversations', key), 'utf8')
const saveTranscript = (value: string) => writeFileSync(join(dir, 'transcritos', 'projeto', `${value}.jsonl`), '{}')
function view(key = 'DEV-1', size = { cols: 120, rows: 30 }) {
  const seen = { text: '', closed: '' }
  const viewer = { write: (data: string) => void (seen.text += data), close: (reason: string) => void (seen.closed = reason) }
  expect(conversations.attach(key, size, viewer)).toBe(true)
  return { seen, viewer }
}
const sees = (seen: { text: string }, text: string) => vi.waitFor(() => expect(seen.text).toContain(text), WAIT)

test('começa na pasta do projeto, com identificador próprio e sem o token do IDE', async () => {
  vi.stubEnv('JIRA_READ_TOKEN', 'segredo')
  await conversations.start('DEV-1', join(dir, 'repo'), false)
  vi.unstubAllEnvs()
  const { seen } = view()

  await sees(seen, 'token do IDE: ausente')
  expect(seen.text).toContain('em repo')
  expect(seen.text).toContain(`--session-id ${id()} --name DEV-1`)
}, 15_000)

test('continua a correr sem ninguém a ver e mostra o ecrã a quem volta', async () => {
  await conversations.start('DEV-1', dir, false)
  const first = view()
  await sees(first.seen, 'pronto')
  conversations.detach('DEV-1', first.viewer)
  conversations.input('DEV-1', 'às escondidas\r')
  await vi.waitFor(() => {
    const { seen, viewer } = view()
    conversations.detach('DEV-1', viewer)
    return new Promise<void>((done, fail) => setTimeout(() => (seen.text.includes('disseste: às escondidas') ? done() : fail(new Error(seen.text))), 50))
  }, WAIT)
  expect(first.seen.text).not.toContain('disseste')
}, 20_000)

test('uma segunda janela substitui a primeira e define o tamanho', async () => {
  await conversations.start('DEV-1', dir, false)
  const first = view()
  await sees(first.seen, 'pronto')
  const second = view('DEV-1', { cols: 90, rows: 20 })
  expect(first.seen.closed).toBe('replaced')

  // O Windows aplica o tamanho novo um pouco depois: volta a perguntar até o ver.
  await vi.waitFor(() => {
    conversations.input('DEV-1', 'tamanho\r')
    expect(second.seen.text).toContain('tamanho: 90x20')
  }, { timeout: WAIT, interval: 300 })
}, 15_000)

test('retoma a conversa guardada e só a troca a pedido', async () => {
  await conversations.start('DEV-1', dir, false)
  const original = id()
  expect(conversations.status('DEV-1')).toBe('running')
  await expect(conversations.start('DEV-1', dir, true)).rejects.toThrow('Para a conversa atual')
  await conversations.stop('DEV-1')
  // Sem mensagens não há conversa para retomar: o identificador volta a ser usado.
  expect(conversations.status('DEV-1')).toBe('none')
  saveTranscript(original)
  expect(conversations.status('DEV-1')).toBe('stopped')

  await conversations.start('DEV-1', dir, false)
  await sees(view().seen, `--resume ${original}`)
  await conversations.stop('DEV-1')
  await conversations.start('DEV-1', dir, true)
  expect(id()).not.toBe(original)
}, 20_000)

test('quando o claude termina, quem chega depois ainda vê o último ecrã', async () => {
  await conversations.start('DEV-1', dir, false)
  const { seen } = view()
  await sees(seen, 'pronto')
  conversations.input('DEV-1', 'sair\r')
  await vi.waitFor(() => expect(seen.closed).toBe('ended'), WAIT)

  expect(conversations.running()).toEqual([])
  const late = view()
  await vi.waitFor(() => expect(late.seen.closed).toBe('ended'), WAIT)
  expect(late.seen.text).toContain('pronto')
}, 20_000)

test('o hook guarda a conversa atual depois de um /clear', () => {
  const file = join(dir, 'id')
  const hook = (input: string) =>
    execFileSync(process.execPath, [join(import.meta.dirname, '..', 'server', 'session-hook.ts')], { input, env: { ...process.env, DEVDEX_SESSION_FILE: file } })
  const current = '550e8400-e29b-41d4-a716-446655440000'

  hook(JSON.stringify({ session_id: current, source: 'clear' }))
  hook(JSON.stringify({ session_id: '../../fora' }))
  hook('lixo')
  expect(readFileSync(file, 'utf8')).toBe(current)
})

test('parar termina também o que o claude arrancou', async () => {
  await conversations.start('DEV-1', dir, false)
  const { seen } = view()
  await sees(seen, 'pronto')
  conversations.input('DEV-1', 'filho\r')
  const pid = await vi.waitFor(() => Number(/filho: (\d+)\./.exec(seen.text)![1]), WAIT)
  expect(process.kill(pid, 0)).toBe(true)

  await conversations.stop('DEV-1')
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), WAIT)
}, 20_000)
