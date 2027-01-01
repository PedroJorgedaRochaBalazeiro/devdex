import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { Databases, environmentOf, firstKeyword } from '../server/databases.ts'
import { PASSWORD, startPostgres } from './postgres.ts'

let dir: string
let postgres: Awaited<ReturnType<typeof startPostgres>>
let databases: Databases
const asked: string[] = []

beforeAll(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  dir = mkdtempSync(join(tmpdir(), 'devdex-'))
  postgres = await startPostgres()
  await postgres.sql(`
    CREATE TABLE pessoas (id int PRIMARY KEY, nome text NOT NULL, nota numeric(4,1));
    INSERT INTO pessoas VALUES (1, 'Ana', 9.5), (2, 'Rui', NULL);
    CREATE VIEW nomes AS SELECT nome FROM pessoas;
    CREATE SCHEMA "Outro"; CREATE TABLE "Outro".vazia ();
    CREATE FUNCTION fura() RETURNS int LANGUAGE plpgsql AS $$ BEGIN
      PERFORM set_config('transaction_read_only', 'off', true); DELETE FROM pessoas; RETURN 1; END $$`)
  const connection = (name: string, environment: string, change = {}) => ({ project: 'app', name, environment, ...postgres.connection, ...change })
  const path = join(dir, 'databases.json')
  // Com BOM, como o PowerShell por vezes grava.
  writeFileSync(path, '\uFEFF' + JSON.stringify([
    connection('DEV', 'DEV'), connection('REAL', 'PROD'), connection('errada', 'DEV'), connection('parada', 'DEV', { port: 1 }),
    connection('nada', 'DEV', { database: 'nao_existe' }), { ...connection('x', 'DEV'), project: 'outro' },
  ]))
  databases = new Databases(path, async (target) => {
    asked.push(target)
    return target.endsWith('/errada') ? 'errada' : PASSWORD
  })
}, 60_000)
afterAll(() => {
  postgres?.stop()
  rmSync(dir, { recursive: true, force: true })
})

const names = async () => (await postgres.sql('SELECT nome FROM pessoas ORDER BY id')).flat()

test('na dúvida, uma ligação é PROD', () => {
  const base = { environment: 'DEV', host: 'localhost', database: 'loja', name: 'DEV' }
  expect(environmentOf(base)).toBe('DEV')
  expect(environmentOf({ ...base, environment: 'TEST' })).toBe('TEST')
  for (const change of [{ environment: 'dev' }, { environment: 'QA' }, { host: 'db.PROD.example' }, { database: 'loja_prod' }, { name: 'produção' }]) {
    expect(environmentOf({ ...base, ...change })).toBe('PROD')
  }
})

test('encontra a instrução depois dos comentários', () => {
  expect(firstKeyword(' -- x\n /* a /* b */ c */ ( select 1)')).toBe('SELECT')
  expect(firstKeyword('/* /* */ SELECT */ COPY t TO STDOUT')).toBe('COPY')
  expect(firstKeyword('-- x\rCOPY t TO STDOUT\nSELECT 1')).toBe('COPY')
  for (const sql of ['', ';', '-- só isto', '/* aberto', 'select_x', 'selecté', '1']) expect(firstKeyword(sql)).toBe('')
})

test('lista ligações e tabelas sem revelar a password', async () => {
  const list = databases.list('app')
  expect(list.map(({ name, environment }) => [name, environment]).slice(0, 2)).toEqual([['DEV', 'DEV'], ['REAL', 'PROD']])
  expect(list).toHaveLength(5)
  expect(asked).toEqual([])
  const tables = await databases.tables('app', 'REAL')
  expect(asked).toEqual(['DevDex:app/REAL'])
  expect(tables.map(({ schema, name, kind }) => `${schema}.${name} ${kind}`)).toEqual(['Outro.vazia table', 'public.nomes view', 'public.pessoas table'])
  expect(tables[2]!.columns).toEqual([
    { name: 'id', type: 'integer', nullable: false, primary: true },
    { name: 'nome', type: 'text', nullable: false, primary: false },
    { name: 'nota', type: 'numeric(4,1)', nullable: true, primary: false },
  ])
})

test('mostra resultados como texto e limita-os', async () => {
  const result = await databases.query('app', 'DEV', 'SELECT nome, nota, id AS nome FROM pessoas ORDER BY id;', false)
  expect(result).toMatchObject({ columns: ['nome', 'nota', 'nome'], rows: [['Ana', '9.5', '1'], ['Rui', null, '2']], truncated: false, affected: null })
  const many = await databases.query('app', 'DEV', "SELECT repeat('x', 5000) FROM generate_series(1, 1000)", false)
  expect(many.truncated).toBe(true)
  expect(many.rows).toHaveLength(500)
  expect(many.rows[0]![0]).toHaveLength(2001)
  expect((await databases.query('app', 'DEV', 'SHOW transaction_read_only', false)).rows).toEqual([['on']])
  expect((await databases.query('app', 'DEV', 'EXPLAIN SELECT 1', false)).columns).toEqual(['QUERY PLAN'])
})

test('em só leitura nada altera a base de dados', async () => {
  const attempts = [
    'DELETE FROM pessoas', 'SELECT 1; DELETE FROM pessoas', 'COMMIT; DELETE FROM pessoas', 'COMMIT', 'SELECT fura()',
    'WITH x AS (DELETE FROM pessoas RETURNING 1) SELECT * FROM x', 'EXPLAIN ANALYZE DELETE FROM pessoas', 'SELECT * INTO copia FROM pessoas',
    'DO $$ BEGIN DELETE FROM pessoas; END $$', "COPY pessoas TO PROGRAM 'echo ola'", 'SET transaction_read_only = off',
    '/* /* */ SELECT */ DELETE FROM pessoas', 'CREATE TABLE nova ()',
  ]
  for (const name of ['DEV', 'REAL']) {
    for (const sql of attempts) await expect(databases.query('app', name, sql, false), sql).rejects.toThrow()
  }
  expect(await names()).toEqual(['Ana', 'Rui'])
  expect((await databases.tables('app', 'DEV')).map(({ name }) => name)).toEqual(['vazia', 'nomes', 'pessoas'])
  await expect(databases.query('app', 'DEV', 'SELECT 1; SELECT 2', false)).rejects.toThrow('uma instrução de cada vez')
}, 30_000)

test('só altera fora de PROD e quando pedido', async () => {
  asked.length = 0
  await expect(databases.query('app', 'REAL', 'DELETE FROM pessoas', true)).rejects.toThrow('PROD são só de leitura')
  expect(asked).toEqual([])
  expect(await databases.query('app', 'DEV', "INSERT INTO pessoas VALUES (3, 'Eva'), (4, 'Gil')", true)).toMatchObject({ command: 'INSERT', affected: 2, columns: [] })
  expect((await databases.query('app', 'DEV', 'DELETE FROM pessoas WHERE id > 2 RETURNING nome', true)).rows).toEqual([['Eva'], ['Gil']])
  expect(await names()).toEqual(['Ana', 'Rui'])
})

test('explica os erros sem mostrar detalhes', async () => {
  await expect(databases.query('app', 'DEV', 'SELECT 1,\n  nada', false)).rejects.toThrow('column "nada" does not exist (linha 2)')
  await expect(databases.query('app', 'errada', 'SELECT 1', false)).rejects.toThrow('recusou o utilizador ou a password')
  await expect(databases.query('app', 'parada', 'SELECT 1', false)).rejects.toThrow('não está a correr')
  await expect(databases.query('app', 'nada', 'SELECT 1', false)).rejects.toThrow('não existe no servidor')
  await expect(databases.query('app', 'x', 'SELECT 1', false)).rejects.toThrow('já não existe')
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(PASSWORD)
})

test('cancela uma consulta a correr', async () => {
  const query = databases.query('app', 'DEV', 'SELECT pg_sleep(25)', false)
  const failed = expect(query).rejects.toThrow('Consulta cancelada.')
  await expect(databases.query('app', 'DEV', 'SELECT 1', false)).rejects.toThrow('Já há uma consulta')
  await vi.waitFor(async () => expect(await postgres.sql("SELECT 1 FROM pg_stat_activity WHERE wait_event = 'PgSleep'")).toHaveLength(1), 10_000)
  await databases.cancel('app', 'DEV')
  await failed
  await databases.query('app', 'DEV', 'SELECT 1', false)
}, 15_000)

test('fora deste PC recusa ligações sem TLS', async () => {
  // Um servidor que responde "N" ao pedido de TLS, num endereço que não é o habitual deste PC.
  const received: Buffer[] = []
  const server = createServer((socket) => socket.on('error', () => undefined).on('data', (data) => (received.push(Buffer.from(data)), socket.write('N'))))
  await new Promise<void>((done) => server.listen(0, '127.0.0.2', done))
  const path = join(dir, 'remota.json')
  writeFileSync(path, JSON.stringify([{ project: 'app', name: 'r', environment: 'DEV', host: '127.0.0.2', port: (server.address() as AddressInfo).port, database: 'd', user: 'u' }]))
  await expect(new Databases(path, async () => PASSWORD).query('app', 'r', 'SELECT 1', false)).rejects.toThrow('ligação segura')
  server.close()
  expect(Buffer.concat(received)).toHaveLength(8)
})

test('a leitura do Claude respeita o limite e nunca escreve, mesmo em DEV', async () => {
  const many = await databases.read('app', 'DEV', 'SELECT generate_series(1, 1000)', 200)
  expect(many.rows).toHaveLength(200)
  expect(many.truncated).toBe(true)
  await expect(databases.read('app', 'DEV', 'DELETE FROM pessoas', 200)).rejects.toThrow('Em só leitura')
  await expect(databases.read('app', 'DEV', 'WITH x AS (DELETE FROM pessoas RETURNING 1) SELECT * FROM x', 200)).rejects.toThrow('só de leitura')
})
