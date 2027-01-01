import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { TestResult, TestRun } from '../shared/rpc.ts'
import { SafeError } from './errors.ts'
import { killTree } from './process.ts'

const PLUGIN_DIR = join(import.meta.dirname, 'pytest')
const MAX_OUTPUT = 200_000

const EXIT: Record<number, string> = {
  0: 'Todos os testes passaram.',
  1: 'Há testes a falhar.',
  2: 'Os testes foram interrompidos ou não puderam ser lidos.',
  3: 'O pytest teve um erro interno.',
  4: 'O pytest não aceitou a configuração do projeto.',
  5: 'Não há testes para correr.',
}

export type TestTarget = { target: 'all' } | { target: 'failed' } | { target: 'file'; path: string }

interface Current {
  process: ChildProcess
  dir: string
  output: string
  stopped: boolean
  done: Promise<void>
}

/** Corre o pytest de um projeto, um de cada vez, só a pedido do utilizador. */
export class PytestRunner {
  readonly #root: string
  #current: Current | null = null
  #last: TestRun = { status: 'idle', summary: null, total: null, results: [], output: '' }

  constructor(root: string) {
    this.#root = root
  }

  start(python: string, target: TestTarget): void {
    if (this.#current) throw new SafeError(409, 'Já há testes a correr neste projeto.')
    const args = ['-m', 'pytest', '-p', 'devdex_pytest', '--color=no']
    if (target.target === 'failed') args.push('--last-failed', '--last-failed-no-failures=none')
    // O ./ impede que um nome começado por hífen seja lido como opção.
    if (target.target === 'file') args.push(`./${target.path}`)

    // Os testes do projeto não precisam dos tokens do Jira.
    const { JIRA_READ_TOKEN: _read, JIRA_API_TOKEN: _write, ...inherited } = process.env
    const dir = mkdtempSync(join(tmpdir(), 'devdex-pytest-'))
    const env = {
      ...inherited,
      PYTHONPATH: [PLUGIN_DIR, inherited['PYTHONPATH']].filter(Boolean).join(delimiter),
      PYTHONIOENCODING: 'utf-8',
      DEVDEX_TEST_REPORT: join(dir, 'report.jsonl'),
    }
    const child = spawn(python, args, { cwd: this.#root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const { promise: done, resolve } = Promise.withResolvers<void>()
    const current: Current = { process: child, dir, output: '', stopped: false, done }
    this.#current = current
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8').on('data', (text: string) => (current.output = (current.output + text).slice(-MAX_OUTPUT)))
    }
    child.on('error', (error) => console.error('Não consegui arrancar o pytest.', error))
    child.on('close', (code) => {
      this.#last = { ...this.#read(current), status: 'finished', summary: this.#summary(current, code) }
      this.#current = null
      rmSync(dir, { recursive: true, force: true })
      resolve()
    })
  }

  #summary({ stopped, output }: Current, code: number | null): string {
    if (stopped) return 'Testes parados.'
    if (/No module named pytest\b/.test(output)) return 'O ambiente do projeto não tem o pytest. Instala-o no .venv.'
    return EXIT[code ?? -1] ?? 'Não consegui correr os testes. Vê a saída.'
  }

  #read({ dir, output }: Current): TestRun {
    let lines: string[] = []
    try {
      lines = readFileSync(join(dir, 'report.jsonl'), 'utf8').split('\n')
    } catch {
      // Ainda não há resultados.
    }
    // A última linha pode estar a meio.
    const events = lines.slice(0, -1).map((line) => JSON.parse(line) as TestResult | { total: number })
    const results = new Map<string, TestResult>()
    let total: number | null = null
    for (const event of events) {
      if ('total' in event) total = event.total
      else results.set(event.id, event)
    }
    return { status: 'running', summary: null, total, results: [...results.values()], output }
  }

  state(): TestRun {
    return this.#current ? this.#read(this.#current) : this.#last
  }

  async stop(): Promise<void> {
    const current = this.#current
    if (!current) return
    current.stopped = true
    if (current.process.pid) await killTree(current.process.pid).catch(() => current.process.kill())
    await current.done
  }
}
