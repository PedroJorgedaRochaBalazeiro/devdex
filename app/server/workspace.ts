import type { DatabaseConnection, EditorState, EditorTarget, QueryResult } from '../shared/rpc.ts'
import { SafeError } from './errors.ts'

export interface ConsoleRun {
  connection: string
  environment: DatabaseConnection['environment']
  sql: string
  at: Date
  outcome: { result: QueryResult } | { error: string }
}

/** O que o utilizador tem à frente no DevDex. Só em memória. */
export class Workspace {
  editor: EditorState | null = null
  readonly #console = new Map<string, ConsoleRun>()
  #opening: EditorTarget[] = []

  recordConsole(project: string, run: ConsoleRun): void {
    this.#console.set(project, run)
  }

  lastConsole(project: string): ConsoleRun | undefined {
    return this.#console.get(project)
  }

  /** Pede à janela que abra um ficheiro. Nunca muda o utilizador de projeto. */
  open(target: EditorTarget): void {
    if (this.editor?.repository !== target.repository) throw new SafeError(409, 'O utilizador está noutro projeto no DevDex.')
    this.#opening.push(target)
  }

  takeOpening(): EditorTarget[] {
    const targets = this.#opening
    this.#opening = []
    return targets
  }
}
