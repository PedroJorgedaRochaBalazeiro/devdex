import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getCACertificates } from 'node:tls'
import { Client, DatabaseError } from 'pg'
import Cursor from 'pg-cursor'
import type { DatabaseConnection, DatabaseTable, QueryResult } from '../shared/rpc.ts'
import { SafeError } from './errors.ts'
import { run, system32 } from './process.ts'

const MAX_ROWS = 500
const MAX_CELL = 2000
const MAX_TABLES = 2000
const QUERY_TIMEOUT = 30_000
const CONNECT_TIMEOUT = 8000
const LOCAL = new Set(['127.0.0.1', '::1', 'localhost'])
const READ_STATEMENTS = new Set(['SELECT', 'WITH', 'VALUES', 'TABLE', 'SHOW', 'EXPLAIN'])
const SETUP = 'scripts/Set-DatabaseConnection.ps1'

const TABLES = `
  SELECT n.nspname, c.relname, c.relkind::text, coalesce(json_agg(json_build_object(
    'name', a.attname, 'type', format_type(a.atttypid, a.atttypmod), 'nullable', NOT a.attnotnull,
    'primary', coalesce(a.attnum = ANY (i.indkey), false)) ORDER BY a.attnum) FILTER (WHERE a.attnum IS NOT NULL), '[]')
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  LEFT JOIN pg_catalog.pg_index i ON i.indrelid = c.oid AND i.indisprimary
  WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
    AND has_schema_privilege(n.oid, 'USAGE')
  GROUP BY n.nspname, c.relname, c.relkind
  ORDER BY n.nspname, c.relname`

interface Stored {
  project: string
  name: string
  environment: string
  host: string
  port: number
  database: string
  user: string
}

export type ReadPassword = (target: string) => Promise<string>

/** Lê a password do Gestor de Credenciais. Vem pela saída do processo, nunca pela linha de comandos. */
export const readStoredPassword: ReadPassword = async (target) => {
  const script = join(import.meta.dirname, '..', '..', 'scripts', 'Get-DatabasePassword.ps1')
  const powershell = system32('WindowsPowerShell\\v1.0\\powershell.exe')
  try {
    const output = await run(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Target', target])
    return Buffer.from(output.trim(), 'base64').toString('utf8')
  } catch {
    console.error('Não consegui ler a password do Gestor de Credenciais.')
    throw new SafeError(409, `Falta a password desta ligação. Guarda-a com ${SETUP}.`)
  }
}

export const credentialTarget = (project: string, name: string): string => `DevDex:${project}/${name}`

/** Na dúvida é PROD: uma ligação mal classificada nunca fica com menos proteção. */
export function environmentOf({ environment, host, database, name }: Pick<Stored, 'environment' | 'host' | 'database' | 'name'>): DatabaseConnection['environment'] {
  if ([host, database, name].some((value) => /prod/i.test(value))) return 'PROD'
  return environment === 'DEV' || environment === 'TEST' ? environment : 'PROD'
}

/** Primeira palavra da instrução, sem espaços nem comentários, lidos como o PostgreSQL os lê. */
export function firstKeyword(sql: string): string {
  let at = 0
  for (;;) {
    while (/[ \t\n\r\f\v(]/.test(sql[at] ?? '')) at++
    if (sql.startsWith('--', at)) {
      while (at < sql.length && !/[\n\r]/.test(sql[at]!)) at++
    } else if (sql.startsWith('/*', at)) {
      // No PostgreSQL os comentários podem estar uns dentro dos outros.
      let depth = 0
      do {
        if (sql.startsWith('/*', at)) (depth++, (at += 2))
        else if (sql.startsWith('*/', at)) (depth--, (at += 2))
        else at++
      } while (depth > 0 && at < sql.length)
    } else return /^[a-z]+(?![\w$\u0080-\uffff])/i.exec(sql.slice(at))?.[0].toUpperCase() ?? ''
  }
}

function connectionError(error: unknown): SafeError {
  const { code, message } = error as NodeJS.ErrnoException
  console.error('Não consegui ligar à base de dados:', code ?? message)
  if (code === 'ECONNREFUSED') return new SafeError(503, 'A base de dados não está a correr, ou a porta não é esta.')
  if (code === 'ENOTFOUND') return new SafeError(503, 'Não encontrei o servidor da base de dados.')
  if (code === '28P01' || code === '28000') return new SafeError(502, `O servidor recusou o utilizador ou a password. Corrige com ${SETUP}.`)
  if (code === '3D000') return new SafeError(502, 'Essa base de dados não existe no servidor.')
  if (/certificate|SSL|TLS/i.test(`${code} ${message}`)) return new SafeError(502, 'O servidor não aceitou uma ligação segura com um certificado válido.')
  return new SafeError(503, 'Não consegui ligar à base de dados.')
}

function queryError(error: unknown, sql: string): SafeError {
  if (!(error instanceof DatabaseError)) {
    console.error('A ligação à base de dados falhou.', (error as Error).message)
    return new SafeError(502, 'A ligação à base de dados caiu.')
  }
  const { code, message, position } = error
  if (code === '57014') return new SafeError(422, /timeout/.test(message) ? `A consulta passou de ${QUERY_TIMEOUT / 1000} segundos e foi parada.` : 'Consulta cancelada.')
  if (code === '25006') return new SafeError(422, 'Esta instrução altera dados e a ligação está só de leitura.')
  if (code === '42601' && message.includes('multiple commands')) return new SafeError(422, 'Corre uma instrução de cada vez. Seleciona a que queres correr.')
  // A mensagem é do próprio SQL do utilizador; detalhe e contexto ficam de fora.
  const line = position ? ` (linha ${sql.slice(0, Number(position)).split('\n').length})` : ''
  return new SafeError(422, `${message}${line}`)
}

interface Session {
  client: Client
  cancelled: boolean
}

/** Consultas a pedido do utilizador: uma ligação por consulta, para nenhum estado passar para a seguinte. */
export class Databases {
  readonly #path: string
  readonly #readPassword: ReadPassword
  readonly #running = new Map<string, Session>()

  constructor(path: string, readPassword: ReadPassword = readStoredPassword) {
    this.#path = path
    this.#readPassword = readPassword
  }

  #stored(project: string): Stored[] {
    let text: string
    try {
      text = readFileSync(this.#path, 'utf8').replace(/^\uFEFF/, '')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    try {
      const entries = JSON.parse(text) as Stored[]
      const valid = entries.every(
        ({ project, name, environment, host, port, database, user }) =>
          [project, name].every((value) => /^[\w.-]+$/.test(value)) &&
          [environment, host, database, user].every((value) => typeof value === 'string' && value !== '') &&
          Number.isInteger(port),
      )
      if (!valid) throw new Error('formato inválido')
      return entries.filter((entry) => entry.project === project)
    } catch (error) {
      console.error('Não consegui ler as ligações.', error)
      throw new SafeError(500, `As ligações guardadas estão ilegíveis. Guarda-as outra vez com ${SETUP}.`)
    }
  }

  list(project: string): DatabaseConnection[] {
    return this.#stored(project).map((entry) => {
      const { name, host, port, database, user } = entry
      return { name, environment: environmentOf(entry), host, port, database, user }
    })
  }

  async #connect(entry: Stored): Promise<Client> {
    const { project, name, host, port, database, user } = entry
    const client = new Client({
      host,
      port,
      database,
      user,
      password: await this.#readPassword(credentialTarget(project, name)),
      // Fora deste PC, a password e os dados só seguem cifrados e para o servidor certo.
      ssl: LOCAL.has(host) ? false : { rejectUnauthorized: true, ca: [...getCACertificates('default'), ...getCACertificates('system')] },
      application_name: 'DevDex',
      connectionTimeoutMillis: CONNECT_TIMEOUT,
      statement_timeout: QUERY_TIMEOUT,
    })
    client.on('error', (error) => console.error('A ligação à base de dados caiu.', error.message))
    try {
      await client.connect()
      return client
    } catch (error) {
      await client.end().catch(() => undefined)
      throw connectionError(error)
    }
  }

  /** Falha se a instrução não puder correr só em leitura. */
  checkRead(sql: string): void {
    // A transação READ ONLY não chega: deixa passar COPY … TO PROGRAM, que corre programas no servidor.
    if (!READ_STATEMENTS.has(firstKeyword(sql))) throw new SafeError(422, `Em só leitura, usa ${[...READ_STATEMENTS].join(', ')}.`)
  }

  async #execute(project: string, name: string, sql: string, write: boolean, limit: number, maxCell: number): Promise<QueryResult> {
    const entry = this.#stored(project).find((other) => other.name === name)
    if (!entry) throw new SafeError(404, 'Essa ligação já não existe.')
    if (write && environmentOf(entry) === 'PROD') throw new SafeError(403, 'As ligações de PROD são só de leitura.')
    if (!write) this.checkRead(sql)
    const key = `${project}/${name}`
    if (this.#running.has(key)) throw new SafeError(409, 'Já há uma consulta a correr nesta ligação.')
    const session: Session = { client: null!, cancelled: false }
    this.#running.set(key, session)
    try {
      const client = (session.client = await this.#connect(entry))
      if (session.cancelled) throw new SafeError(422, 'Consulta cancelada.')
      try {
        const started = performance.now()
        await client.query(write ? 'BEGIN' : 'BEGIN READ ONLY')
        // O cursor usa o protocolo estendido, que só aceita uma instrução, e não traz mais linhas do que as pedidas.
        const cursor = client.query(new Cursor(sql, [], { rowMode: 'array', types: { getTypeParser: () => (value: string) => value } as never }))
        const { rows, result } = await new Promise<{ rows: (string | null)[][]; result: { command: string | null; rowCount: number | null; fields: { name: string }[] } }>(
          (done, fail) => cursor.read(limit + 1, (error, rows, result) => (error ? fail(error) : done({ rows, result }))),
        )
        await cursor.close()
        await client.query(write ? 'COMMIT' : 'ROLLBACK')
        return {
          columns: result.fields.map((field) => field.name),
          rows: rows.slice(0, limit).map((row) => row.map((value) => (value && value.length > maxCell ? `${value.slice(0, maxCell)}…` : value))),
          truncated: rows.length > limit,
          command: result.command,
          affected: result.fields.length ? null : result.rowCount,
          duration: Math.round(performance.now() - started),
        }
      } catch (error) {
        throw queryError(error, sql)
      }
    } finally {
      this.#running.delete(key)
      // Terminar a ligação desfaz o que não chegou ao COMMIT.
      await session.client?.end().catch(() => undefined)
    }
  }

  query(project: string, name: string, sql: string, write: boolean): Promise<QueryResult> {
    return this.#execute(project, name, sql, write, MAX_ROWS, MAX_CELL)
  }

  /** Consulta do Claude: nunca escreve, seja qual for a ligação. */
  read(project: string, name: string, sql: string, rows: number): Promise<QueryResult> {
    return this.#execute(project, name, sql, false, rows, MAX_CELL)
  }

  async tables(project: string, name: string): Promise<DatabaseTable[]> {
    const { rows } = await this.#execute(project, name, TABLES, false, MAX_TABLES, Infinity)
    return rows.map(([schema, table, kind, columns]) => ({
      schema: schema!,
      name: table!,
      kind: kind === 'v' || kind === 'm' ? 'view' : 'table',
      columns: JSON.parse(columns!) as DatabaseTable['columns'],
    }))
  }

  async cancel(project: string, name: string): Promise<void> {
    const session = this.#running.get(`${project}/${name}`)
    const entry = this.#stored(project).find((other) => other.name === name)
    if (!session || !entry) return
    session.cancelled = true
    const pid = (session.client as (Client & { processID: number | null }) | null)?.processID
    if (!pid) return
    const client = await this.#connect(entry)
    try {
      await client.query('SELECT pg_cancel_backend($1)', [pid])
    } finally {
      await client.end().catch(() => undefined)
    }
  }

  async close(): Promise<void> {
    await Promise.all(
      [...this.#running.keys()].map((key) => {
        const [project = '', name = ''] = key.split('/')
        return this.cancel(project, name).catch(() => undefined)
      }),
    )
  }
}
