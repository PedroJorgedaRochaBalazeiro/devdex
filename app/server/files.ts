import { createHash } from 'node:crypto'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative } from 'node:path'
import type { Blame, ChangedFile, ChangeScope, FileContent, FileDiff, SearchResult, WriteResult } from '../shared/rpc.ts'
import { SafeError } from './errors.ts'
import type { Run } from './process.ts'
import { GIT_ARGS, GIT_ENV } from './repository.ts'

const MAX_FILE = 1024 * 1024
const MAX_MATCHES = 500
const MAX_MATCHES_PER_FILE = 50
const MAX_LINE = 300
const BOM = '\uFEFF'

const GIT_FAILED = 'Não consegui ler o Git deste projeto.'
const NOT_ALLOWED = 'Este ficheiro não existe no projeto ou está protegido.'

/** Segredos e interior do Git: nunca aparecem nem se abrem, mesmo que estejam no Git. */
const PROTECTED = [
  /^\.git$/,
  /^\.env/,
  /\.(pem|key|pfx|p12|ppk|jks|keystore|kdbx)$/,
  /^id_(rsa|dsa|ecdsa|ed25519)/,
  /^(\.npmrc|\.pypirc|\.netrc|_netrc|\.pgpass|pgpass\.conf|\.git-credentials)$/,
  /^credentials?(\.json)?$/,
  /\.local\.json$/,
]

export function isProtected(path: string): boolean {
  return path
    .toLowerCase()
    .split(/[\\/]/)
    .some((part) => PROTECTED.some((pattern) => pattern.test(part)))
}

const splitZ = (output: string): string[] => output.split('\0').filter(Boolean)
const normalizeEol = (text: string): string => text.replace(/\r\n?/g, '\n')

interface Decoded {
  text: string
  bom: boolean
  eol: '\n' | '\r\n'
  version: string
  readOnly: string | null
}

function decode(bytes: Buffer): Decoded {
  if (bytes.length > MAX_FILE) throw new SafeError(413, 'O ficheiro tem mais de 1 MB e não pode ser aberto aqui.')
  if (bytes.includes(0)) throw new SafeError(415, 'Este ficheiro não é de texto.')
  const version = createHash('sha256').update(bytes).digest('hex')
  let raw: string
  let readOnly: string | null = null
  try {
    raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    raw = new TextDecoder('windows-1252').decode(bytes)
    readOnly = 'Só leitura: o ficheiro não está em UTF-8.'
  }
  const bom = raw.startsWith(BOM)
  const text = bom ? raw.slice(1) : raw
  const crlf = text.match(/\r\n/g)?.length ?? 0
  const all = text.match(/\r\n|\r|\n/g)?.length ?? 0
  const lf = text.match(/(?<!\r)\n/g)?.length ?? 0
  if (crlf !== all && lf !== all) readOnly ??= 'Só leitura: o ficheiro mistura fins de linha diferentes.'
  return { text: normalizeEol(text), bom, eol: crlf > 0 ? '\r\n' : '\n', version, readOnly }
}

/** Ficheiros, pesquisa e histórico de um projeto. O Git é só lido. */
export class ProjectFiles {
  readonly #run: Run
  readonly #root: string

  constructor(run: Run, root: string) {
    this.#run = run
    this.#root = root
  }

  async #git(...args: string[]): Promise<string> {
    try {
      return await this.#run('git', [...GIT_ARGS, ...args], { cwd: this.#root, env: GIT_ENV })
    } catch (error) {
      console.error('O Git falhou.', error)
      throw new SafeError(500, GIT_FAILED)
    }
  }

  /** Caminho real relativo ao projeto, ou null se ficar de fora ou for protegido. */
  async #inside(path: string): Promise<string | null> {
    const inside = relative(await realpath(this.#root), await realpath(join(this.#root, path)))
    return inside.startsWith('..') || isAbsolute(inside) || isProtected(inside) ? null : inside
  }

  /**
   * Retira os ficheiros protegidos e os que estão em pastas que apontam para fora do
   * projeto: no Windows, o Git trata as junções como pastas normais.
   */
  async #visible<T extends { path: string }>(items: T[]): Promise<T[]> {
    const folders = new Map<string, boolean>()
    const allowed = items.filter(({ path }) => !isProtected(path))
    for (const folder of new Set(allowed.map(({ path }) => dirname(path)))) {
      // Uma pasta apagada já não tem caminho real, mas os seus ficheiros continuam a ser alterações.
      folders.set(folder, (await this.#inside(folder).catch(() => '')) !== null)
    }
    return allowed.filter(({ path }) => folders.get(dirname(path)))
  }

  async list(): Promise<string[]> {
    const [files, deleted] = await Promise.all([
      this.#git('ls-files', '-co', '--exclude-standard', '-z'),
      this.#git('ls-files', '-d', '-z'),
    ])
    const gone = new Set(splitZ(deleted))
    const paths = [...new Set(splitZ(files))].filter((path) => !gone.has(path)).map((path) => ({ path }))
    return (await this.#visible(paths)).map(({ path }) => path).sort()
  }

  /** Caminho real de um ficheiro que o Git conhece ou aceitaria. Recusa tudo o resto, incluindo os ignorados. */
  async #resolve(path: string): Promise<string> {
    if (path === '' || path.includes('\0') || isProtected(path)) throw new SafeError(404, NOT_ALLOWED)
    const listed = await this.#git('ls-files', '-co', '--exclude-standard', '-z', '--', `:(top,literal)${path}`)
    if (!splitZ(listed).includes(path)) throw new SafeError(404, NOT_ALLOWED)
    let inside: string | null
    try {
      inside = await this.#inside(path)
    } catch {
      throw new SafeError(404, 'O ficheiro já não existe no disco.')
    }
    // Um link simbólico pode apontar para fora do projeto ou para um ficheiro protegido.
    if (inside === null) throw new SafeError(404, NOT_ALLOWED)
    return join(await realpath(this.#root), inside)
  }

  /** Falha se o ficheiro não puder ser aberto no DevDex. */
  async check(path: string): Promise<void> {
    await this.#resolve(path)
  }

  async #load(path: string): Promise<{ real: string; decoded: Decoded }> {
    const real = await this.#resolve(path)
    try {
      return { real, decoded: decode(await readFile(real)) }
    } catch (error) {
      if (error instanceof SafeError) throw error
      console.error('Não consegui ler um ficheiro.', error)
      throw new SafeError(500, 'Não consegui ler este ficheiro.')
    }
  }

  async read(path: string): Promise<FileContent> {
    const { text, version, readOnly } = (await this.#load(path)).decoded
    return { content: text, version, readOnly }
  }

  /** Guarda só se o ficheiro ainda for a versão que a interface leu. */
  async write(path: string, content: string, version: string): Promise<WriteResult> {
    const { real, decoded } = await this.#load(path)
    if (decoded.readOnly) throw new SafeError(409, decoded.readOnly)
    if (decoded.version !== version) return { saved: false }
    const bytes = Buffer.from((decoded.bom ? BOM : '') + normalizeEol(content).replaceAll('\n', decoded.eol), 'utf8')
    if (bytes.length > MAX_FILE) throw new SafeError(413, 'O ficheiro ficaria com mais de 1 MB.')
    try {
      await writeFile(real, bytes)
    } catch (error) {
      console.error('Não consegui guardar um ficheiro.', error)
      throw new SafeError(500, 'Não consegui guardar. O ficheiro pode estar protegido ou em uso.')
    }
    return { saved: true, version: createHash('sha256').update(bytes).digest('hex') }
  }

  async search(query: string): Promise<SearchResult> {
    const args = ['grep', '--untracked', '--no-textconv', '-I', '-n', '--column', '-F', '-i', '-z', '--no-color']
    let output: string
    try {
      output = await this.#run('git', [...GIT_ARGS, ...args, '-m', String(MAX_MATCHES_PER_FILE), '-e', query], { cwd: this.#root, env: GIT_ENV })
    } catch (error) {
      const code = (error as { code?: unknown }).code
      if (code === 1) return { matches: [], truncated: false }
      if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new SafeError(413, 'Há demasiados resultados. Escreve mais texto.')
      console.error('A pesquisa falhou.', error)
      throw new SafeError(500, 'A pesquisa falhou.')
    }
    const found = output
      .split('\n')
      .map((line) => line.split('\0'))
      .filter((parts) => parts.length >= 4)
      .map(([path, line, , ...text]) => ({ path: path!, line: Number(line), text: text.join('').trim().slice(0, MAX_LINE) }))
    const all = await this.#visible(found)
    return { matches: all.slice(0, MAX_MATCHES), truncated: all.length > MAX_MATCHES }
  }

  /** Commit com que se compara: o último, ou o ponto em que a branch saiu da main. */
  async #base(scope: ChangeScope): Promise<string> {
    if (scope === 'uncommitted') return 'HEAD'
    for (const main of ['origin/HEAD', 'origin/main', 'main', 'origin/master', 'master']) {
      try {
        return (await this.#run('git', [...GIT_ARGS, 'merge-base', 'HEAD', main], { cwd: this.#root, env: GIT_ENV })).trim()
      } catch {
        // Essa referência não existe neste repositório.
      }
    }
    throw new SafeError(409, 'Não encontrei a branch principal deste projeto.')
  }

  async #changes(base: string): Promise<ChangedFile[]> {
    const [diff, untracked] = await Promise.all([
      this.#git('diff', '--name-status', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', base, '--'),
      this.#git('ls-files', '-o', '--exclude-standard', '-z'),
    ])
    const parts = splitZ(diff)
    const changes: ChangedFile[] = splitZ(untracked).map((path) => ({ path, status: 'added' }))
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const status = parts[i] === 'A' ? 'added' : parts[i] === 'D' ? 'deleted' : 'modified'
      changes.push({ path: parts[i + 1]!, status })
    }
    return (await this.#visible(changes)).sort((a, b) => (a.path < b.path ? -1 : 1))
  }

  async changes(scope: ChangeScope): Promise<ChangedFile[]> {
    return this.#changes(await this.#base(scope))
  }

  async diff(scope: ChangeScope, path: string): Promise<FileDiff> {
    const base = await this.#base(scope)
    const change = (await this.#changes(base)).find((file) => file.path === path)
    if (!change) return { before: null, after: null }
    const before = change.status === 'added' ? null : await this.#git('cat-file', 'blob', `${base}:${path}`)
    if (before !== null && before.length > MAX_FILE) throw new SafeError(413, 'O ficheiro tem mais de 1 MB e não pode ser comparado aqui.')
    if (before?.includes('\0')) throw new SafeError(415, 'Este ficheiro não é de texto.')
    return {
      before: before === null ? null : normalizeEol(before.replace(/^\uFEFF/, '')),
      after: change.status === 'deleted' ? null : (await this.read(path)).content,
    }
  }

  async blame(path: string): Promise<Blame> {
    await this.#resolve(path)
    let output: string
    try {
      output = await this.#run('git', [...GIT_ARGS, 'blame', '--porcelain', '--', path], { cwd: this.#root, env: GIT_ENV })
    } catch {
      throw new SafeError(409, 'Este ficheiro ainda não está em nenhum commit.')
    }
    return parseBlame(output)
  }
}

export function parseBlame(output: string): Blame {
  const commits: Blame['commits'] = {}
  const lines: string[] = []
  let id = ''
  for (const row of output.split('\n')) {
    if (row.startsWith('\t')) {
      lines.push(id)
      continue
    }
    const header = /^([0-9a-f]{40,64}) \d+ \d+/.exec(row)
    if (header) {
      id = header[1]!
      commits[id] ??= { author: '', time: 0, summary: '', committed: !/^0+$/.test(id) }
    } else if (row.startsWith('author ')) commits[id]!.author = row.slice(7).trim()
    else if (row.startsWith('author-time ')) commits[id]!.time = Number(row.slice(12)) * 1000
    else if (row.startsWith('summary ')) commits[id]!.summary = row.slice(8).trim()
  }
  return { commits, lines }
}
