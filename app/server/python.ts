import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { TestRun } from '../shared/rpc.ts'
import { SafeError } from './errors.ts'
import { ProjectFiles } from './files.ts'
import { run } from './process.ts'
import { Pyright } from './pyright.ts'
import { PytestRunner, type TestTarget } from './pytestRunner.ts'

const NO_ENVIRONMENT = 'Este projeto não tem um ambiente Python. Cria-o na pasta do projeto com: python -m venv .venv'

export function findPython(root: string): string | null {
  const paths = ['.venv', 'venv'].map((name) => join(root, name, 'Scripts', 'python.exe'))
  return paths.find((path) => existsSync(path)) ?? null
}

/** Apoio ao Python de cada projeto: arranca só quando é preciso e termina com o DevDex. */
export class PythonSupport {
  readonly #findPython: typeof findPython
  readonly #languages = new Map<string, Pyright>()
  readonly #tests = new Map<string, PytestRunner>()

  constructor(find = findPython) {
    this.#findPython = find
  }

  language(root: string): Pyright {
    let language = this.#languages.get(root)
    if (!language || language.exited) {
      language = new Pyright(root, this.#findPython(root), new ProjectFiles(run, root))
      this.#languages.set(root, language)
    }
    return language
  }

  async startTests(root: string, target: TestTarget): Promise<void> {
    const python = this.#findPython(root)
    if (!python) throw new SafeError(409, NO_ENVIRONMENT)
    if (target.target === 'file') await new ProjectFiles(run, root).check(target.path)
    let runner = this.#tests.get(root)
    if (!runner) this.#tests.set(root, (runner = new PytestRunner(root)))
    runner.start(python, target)
  }

  testState(root: string): TestRun {
    const state = this.#tests.get(root)?.state()
    if (state) return state
    return { status: 'idle', summary: this.#findPython(root) ? null : NO_ENVIRONMENT, total: null, results: [], output: '' }
  }

  async stopTests(root: string): Promise<void> {
    await this.#tests.get(root)?.stop()
  }

  async close(): Promise<void> {
    await Promise.all([...this.#languages.values()].map((language) => language.close()))
    await Promise.all([...this.#tests.values()].map((runner) => runner.stop()))
  }
}
