import { execFile, execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from 'pg'

export const PASSWORD = "só para testes 'x'"

function findBin(): string {
  const base = join(process.env['ProgramFiles'] ?? '', 'PostgreSQL')
  const versions = existsSync(base) ? readdirSync(base).sort((a, b) => parseInt(b) - parseInt(a)) : []
  const bin = versions.map((version) => join(base, version, 'bin')).find((path) => existsSync(join(path, 'initdb.exe')))
  if (!bin) throw new Error('Os testes precisam do PostgreSQL instalado em Program Files.')
  return bin
}

const freePort = (): Promise<number> =>
  new Promise((done) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      server.close(() => done(port))
    })
  })

/** PostgreSQL verdadeiro e temporário, só para os testes: nunca usa um servidor já instalado. */
export async function startPostgres() {
  const bin = findBin()
  const dir = mkdtempSync(join(tmpdir(), 'devdex-pg-'))
  const data = join(dir, 'data')
  const port = await freePort()
  writeFileSync(join(dir, 'password'), PASSWORD)
  await new Promise<void>((done, fail) =>
    execFile(join(bin, 'initdb.exe'), ['-D', data, '-U', 'teste', '-A', 'scram-sha-256', `--pwfile=${join(dir, 'password')}`, '-E', 'UTF8', '--locale=C', '--no-sync'], (error) => (error ? fail(error) : done())),
  )
  appendFileSync(join(data, 'postgresql.conf'), `\nlisten_addresses = '127.0.0.1'\nport = ${port}\nfsync = off\n`)
  // Sem herdar a saída: o servidor ficaria a prendê-la.
  const control = (...args: string[]) => execFileSync(join(bin, 'pg_ctl.exe'), [...args, '-D', data, '-w'], { stdio: 'ignore' })
  control('start', '-l', join(dir, 'log'))
  const connection = { host: '127.0.0.1', port, database: 'postgres', user: 'teste' }
  return {
    connection,
    /** Corre SQL por fora do DevDex, para preparar e confirmar os testes. */
    sql: async (text: string): Promise<unknown[][]> => {
      const client = new Client({ ...connection, password: PASSWORD })
      await client.connect()
      try {
        return (await client.query({ text, rowMode: 'array' })).rows
      } finally {
        await client.end()
      }
    },
    stop: () => {
      control('stop', '-m', 'immediate')
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    },
  }
}
