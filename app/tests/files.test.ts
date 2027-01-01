import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { isProtected, ProjectFiles } from '../server/files.ts'
import { run } from '../server/process.ts'

let dir: string
let repo: string
let files: ProjectFiles
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' })
const write = (path: string, content: string | Buffer) => writeFileSync(join(repo, path), content)
const bytes = (path: string) => readFileSync(join(repo, path))

beforeAll(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  dir = mkdtempSync(join(tmpdir(), 'devdex-'))
  repo = join(dir, 'repo')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  for (const [name, value] of Object.entries({ 'user.name': 'Autora', 'user.email': 't@example.com', 'commit.gpgsign': 'false', 'core.hooksPath': '/dev/null', 'core.autocrlf': 'false' })) git('config', name, value)
  for (const folder of ['src', 'fora', 'segredos']) mkdirSync(join(repo, folder))
  write('.gitignore', 'ignorado.txt\nsegredos/\nfora-link\n')
  write('ignorado.txt', 'agulha')
  write('.env', 'agulha=1')
  write('chave.pem', 'agulha')
  write('segredos/x.txt', 'agulha')
  write('src/ação.ts', 'um\nAgulha dois\ntrês\n')
  write('apagar.txt', 'vai desaparecer\n')
  write('crlf.ps1', '\uFEFFum\r\ndois\r\n')
  git('add', '-Af', '.env', 'chave.pem', '.gitignore', 'src', 'apagar.txt', 'crlf.ps1')
  git('commit', '-qm', 'Início')
  git('switch', '-qc', 'feature/DEV-1-x')
  write('src/novo.ts', 'novo\n')
  git('add', 'src/novo.ts')
  git('commit', '-qm', 'Ficheiro novo')
  rmSync(join(repo, 'apagar.txt'))
  write('por-seguir.txt', 'solto\n')
  writeFileSync(join(dir, 'externo.txt'), 'agulha de fora')
  mkdirSync(join(dir, 'pasta-externa'))
  writeFileSync(join(dir, 'pasta-externa', 'x.txt'), 'agulha de fora')
  symlinkSync(join(dir, 'pasta-externa'), join(repo, 'atalho'), 'junction')
  files = new ProjectFiles(run, repo)
})
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

test('lista o que o Git conhece, sem ignorados, apagados nem protegidos', async () => {
  const list = await files.list()
  expect(list).toEqual(expect.arrayContaining(['.gitignore', 'crlf.ps1', 'por-seguir.txt', 'src/ação.ts', 'src/novo.ts']))
  for (const path of ['.env', 'chave.pem', 'ignorado.txt', 'segredos/x.txt', 'apagar.txt', 'atalho/x.txt']) expect(list).not.toContain(path)
})

test.each([
  '.env', '.ENV', 'chave.pem', 'ignorado.txt', 'segredos/x.txt', '.git/config', '../externo.txt', 'src/../.env', 'src\\ação.ts',
  'atalho/x.txt', 'apagar.txt', 'src', '', '*', 'IGNORADO.TXT', 'Segredos/x.txt', 'Atalho/x.txt', 'crlf.ps1::$DATA', 'crlf.ps1.', 'C:\\Windows\\win.ini', 'src/ação.ts\0',
])('não abre nem escreve "%s"', async (path) => {
  await expect(files.read(path)).rejects.toThrow(/protegido|não existe/)
  await expect(files.write(path, 'x', '')).rejects.toThrow(/protegido|não existe/)
})

test.each(['.env.local', 'a/.Env', 'a\\.git\\config', 'id_rsa', 'config/devdex.local.json', 'x.PFX', '.git-credentials'])('protege %s', (path) => {
  expect(isProtected(path)).toBe(true)
})

test.each(['.gitignore', 'src/environment.ts', 'keyboard.ts', 'src/credentials.ts'])('não protege %s', (path) => {
  expect(isProtected(path)).toBe(false)
})

test('guardar mantém o BOM e os fins de linha', async () => {
  const { content, version, readOnly } = await files.read('crlf.ps1')
  expect({ content, readOnly }).toEqual({ content: 'um\ndois\n', readOnly: null })

  const result = await files.write('crlf.ps1', 'um\ndois é\n', version)
  expect(bytes('crlf.ps1').toString('utf8')).toBe('\uFEFFum\r\ndois é\r\n')
  expect(result).toEqual({ saved: true, version: (await files.read('crlf.ps1')).version })
})

test('não escreve por cima de um ficheiro que mudou no disco', async () => {
  const { version } = await files.read('por-seguir.txt')
  write('por-seguir.txt', 'mudou\n')

  expect(await files.write('por-seguir.txt', 'meu\n', version)).toEqual({ saved: false })
  expect(bytes('por-seguir.txt').toString()).toBe('mudou\n')
})

test('abre só para leitura o que não consegue guardar sem estragar', async () => {
  write('misto.txt', 'a\r\nb\nc')
  write('latin.txt', Buffer.from('a\xe7\xe3o', 'latin1'))
  write('binario.dat', Buffer.from([1, 0, 2]))
  write('grande.txt', 'x'.repeat(1024 * 1024 + 1))

  const mixed = await files.read('misto.txt')
  expect(mixed.readOnly).toContain('fins de linha')
  expect(await files.read('latin.txt')).toMatchObject({ content: 'ação', readOnly: expect.stringContaining('UTF-8') })
  await expect(files.write('misto.txt', 'x', mixed.version)).rejects.toThrow('Só leitura')
  await expect(files.read('binario.dat')).rejects.toThrow('não é de texto')
  await expect(files.read('grande.txt')).rejects.toThrow('1 MB')
  for (const path of ['misto.txt', 'latin.txt', 'binario.dat', 'grande.txt']) rmSync(join(repo, path))
})

test('pesquisa texto literal sem mostrar ficheiros protegidos ou de fora', async () => {
  expect(await files.search('agulha')).toEqual({ matches: [{ path: 'src/ação.ts', line: 2, text: 'Agulha dois' }], truncated: false })
  expect((await files.search('.*')).matches).toEqual([])
  expect((await files.search('--help')).matches).toEqual([])
})

test('separa as alterações da tarefa das que não estão em commit', async () => {
  const names = async (scope: 'task' | 'uncommitted') => (await files.changes(scope)).map(({ path, status }) => `${status} ${path}`)
  const task = await names('task')
  expect(task.join()).not.toContain('atalho')
  expect(task).toEqual(expect.arrayContaining(['added src/novo.ts', 'added por-seguir.txt', 'deleted apagar.txt']))
  const uncommitted = await names('uncommitted')
  expect(uncommitted).toContain('deleted apagar.txt')
  expect(uncommitted).not.toContain('added src/novo.ts')
})

test('mostra o antes e o depois', async () => {
  write('src/ação.ts', 'um\nAgulha 2\ntrês\n')
  expect(await files.diff('uncommitted', 'src/ação.ts')).toEqual({ before: 'um\nAgulha dois\ntrês\n', after: 'um\nAgulha 2\ntrês\n' })
  expect(await files.diff('task', 'src/novo.ts')).toEqual({ before: null, after: 'novo\n' })
  expect(await files.diff('uncommitted', 'apagar.txt')).toEqual({ before: 'vai desaparecer\n', after: null })
  expect(await files.diff('task', '.env')).toEqual({ before: null, after: null })
})

test('blame indica o commit de cada linha e o que ainda não está em commit', async () => {
  const { commits, lines } = await files.blame('src/ação.ts')
  expect(lines).toHaveLength(3)
  expect(commits[lines[0]!]).toMatchObject({ author: 'Autora', summary: 'Início', committed: true })
  expect(commits[lines[1]!]!.committed).toBe(false)
  await expect(files.blame('por-seguir.txt')).rejects.toThrow('nenhum commit')
  await expect(files.blame('.env')).rejects.toThrow('protegido')
})
