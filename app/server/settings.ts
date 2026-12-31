import { copyFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { COLUMN_IDS, DEFAULT_LAYOUT, ROW_IDS, type Layout } from '../shared/rpc.ts'

function parseSizes<K extends string>(value: unknown, ids: readonly K[]): Record<K, number> | null {
  if (typeof value !== 'object' || value === null) return null
  const source = value as Record<string, unknown>
  if (Object.keys(source).length !== ids.length) return null
  const sizes = {} as Record<K, number>
  let total = 0
  for (const id of ids) {
    const size = source[id]
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return null
    sizes[id] = size
    total += size
  }
  return Math.abs(total - 100) < 1 ? sizes : null
}

export function parseLayout(value: unknown): Layout | null {
  if (typeof value !== 'object' || value === null) return null
  const source = value as Record<string, unknown>
  const columns = parseSizes(source['columns'], COLUMN_IDS)
  const rows = parseSizes(source['rows'], ROW_IDS)
  return columns && rows ? { columns, rows } : null
}

/** Definições do utilizador num ficheiro JSON. Não guarda segredos. */
export class SettingsStore {
  readonly #path: string
  #values: Record<string, unknown> = {}

  constructor(path: string) {
    this.#path = path
    let text: string
    try {
      text = readFileSync(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    try {
      const values: unknown = JSON.parse(text)
      if (typeof values !== 'object' || values === null || Array.isArray(values)) throw new Error('formato inválido')
      this.#values = values as Record<string, unknown>
    } catch (error) {
      console.error('Definições ilegíveis; ficou uma cópia em .bak.', error)
      copyFileSync(path, `${path}.bak`)
    }
  }

  get layout(): Layout {
    return parseLayout(this.#values['layout']) ?? DEFAULT_LAYOUT
  }

  set layout(layout: Layout) {
    this.#save({ layout })
  }

  /** Tarefa escolhida, que define o projeto atual. */
  get selectedTask(): string | null {
    const key = this.#values['selectedTask']
    return typeof key === 'string' ? key : null
  }

  set selectedTask(selectedTask: string | null) {
    this.#save({ selectedTask })
  }

  #save(change: Record<string, unknown>): void {
    this.#values = { ...this.#values, ...change }
    mkdirSync(dirname(this.#path), { recursive: true })
    // Troca atómica: uma falha a meio não deixa o ficheiro truncado.
    const temporary = `${this.#path}.tmp`
    writeFileSync(temporary, JSON.stringify(this.#values, null, 2))
    renameSync(temporary, this.#path)
  }
}
