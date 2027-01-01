import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { watch, type FSWatcher } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { CodeProblem, Completions, Definition, TextPosition } from '../shared/rpc.ts'
import { SafeError } from './errors.ts'
import { ProjectFiles } from './files.ts'
import { killTree } from './process.ts'

const SERVER = createRequire(import.meta.url).resolve('pyright/langserver.index.js')
const TIMEOUT = 20_000
const MAX_OPEN = 30
const MAX_COMPLETIONS = 1000
const FAILED = 'O apoio ao Python não respondeu. Tenta outra vez.'

interface Range {
  start: TextPosition
  end: TextPosition
}
interface Diagnostic {
  range: Range
  severity?: number
  message: string
  code?: string | number
}
interface CompletionItem {
  label: string
  kind?: number
  sortText?: string
  documentation?: string | { value: string }
}
interface Message {
  id?: number
  method?: string
  params?: unknown
  result?: unknown
  error?: { message: string }
}
interface Document {
  uri: string
  text: string
  version: number
  /** Últimos diagnósticos e a versão do texto a que dizem respeito. */
  problems: { version: number; items: CodeProblem[] } | null
}

const SEVERITY: Record<number, CodeProblem['severity']> = { 1: 'error', 2: 'warning', 3: 'info' }

/** Um servidor Pyright por projeto. Corre no Node, por isso não depende de executáveis. */
export class Pyright {
  readonly #root: string
  readonly #python: string | null
  readonly #files: ProjectFiles
  readonly #process: ChildProcessWithoutNullStreams
  readonly #ready: Promise<unknown>
  readonly #pending = new Map<number, { done: (value: unknown) => void; fail: (error: Error) => void }>()
  readonly #documents = new Map<string, Document>()
  readonly #waiting = new Set<() => void>()
  #watcher: FSWatcher | null = null
  #completions: { batch: number; items: CompletionItem[] } = { batch: 0, items: [] }
  #buffer = Buffer.alloc(0)
  #nextId = 1
  exited = false

  constructor(root: string, python: string | null, files: ProjectFiles) {
    this.#root = root
    this.#python = python
    this.#files = files
    this.#process = spawn(process.execPath, [SERVER, '--stdio'], { cwd: root, windowsHide: true })
    this.#process.stdout.on('data', (chunk: Buffer) => this.#receive(chunk))
    this.#process.stderr.on('data', (chunk: Buffer) => console.error('Pyright:', String(chunk).trim()))
    this.#process.stdin.on('error', () => undefined)
    this.#process.on('error', (error) => this.#end(error))
    this.#process.on('exit', () => this.#end())
    this.#ready = this.#start()
    this.#ready.catch(() => undefined)
  }

  async #start(): Promise<void> {
    const uri = pathToFileURL(this.#root).href
    await this.#request('initialize', {
      processId: process.pid,
      rootUri: uri,
      workspaceFolders: [{ uri, name: basename(this.#root) }],
      capabilities: {
        workspace: { configuration: true, workspaceFolders: true },
        textDocument: {
          publishDiagnostics: { versionSupport: true },
          completion: { completionItem: { documentationFormat: ['plaintext'] } },
          hover: { contentFormat: ['plaintext'] },
        },
      },
    })
    this.#send({ method: 'initialized', params: {} })
    // O Pyright só vê os ficheiros abertos: as outras alterações no disco têm de lhe ser ditas.
    this.#watcher = watch(this.#root, { recursive: true }, (_event, name) => {
      if (!name || !/\.pyi?$/.test(name) || name.split(sep).some((part) => part.startsWith('.'))) return
      const changes = [{ uri: pathToFileURL(join(this.#root, name)).href, type: 2 }]
      this.#send({ method: 'workspace/didChangeWatchedFiles', params: { changes } })
    })
    this.#watcher.on('error', (error) => console.error('Deixei de acompanhar os ficheiros do projeto.', error))
  }

  #end(error?: Error): void {
    if (this.exited) return
    this.exited = true
    if (error) console.error('O Pyright falhou.', error)
    this.#watcher?.close()
    for (const { fail } of this.#pending.values()) fail(new Error('O Pyright terminou.'))
    this.#pending.clear()
    for (const wake of [...this.#waiting]) wake()
  }

  #send(message: object): void {
    if (this.exited) return
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }))
    this.#process.stdin.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]))
  }

  #receive(chunk: Buffer): void {
    this.#buffer = Buffer.concat([this.#buffer, chunk])
    for (;;) {
      const end = this.#buffer.indexOf('\r\n\r\n')
      if (end < 0) return
      const length = Number(/Content-Length: (\d+)/i.exec(this.#buffer.toString('latin1', 0, end))?.[1])
      const start = end + 4
      if (this.#buffer.length < start + length) return
      const message = JSON.parse(this.#buffer.toString('utf8', start, start + length)) as Message
      this.#buffer = this.#buffer.subarray(start + length)
      this.#handle(message)
    }
  }

  #handle({ id, method, params, result, error }: Message): void {
    if (method !== undefined && id !== undefined) this.#send({ id, result: this.#answer(method, params) })
    else if (id !== undefined) {
      const pending = this.#pending.get(id)
      this.#pending.delete(id)
      if (error) pending?.fail(new Error(error.message))
      else pending?.done(result)
    } else if (method === 'textDocument/publishDiagnostics') this.#publish(params as { uri: string; version?: number; diagnostics: Diagnostic[] })
  }

  #answer(method: string, params: unknown): unknown {
    if (method !== 'workspace/configuration') return null
    return (params as { items: { section?: string }[] }).items.map(({ section }) => {
      if (section === 'python') return this.#python ? { pythonPath: this.#python } : {}
      if (section === 'python.analysis') return { diagnosticMode: 'openFilesOnly', autoImportCompletions: false }
      return {}
    })
  }

  #publish({ uri, version, diagnostics }: { uri: string; version?: number; diagnostics: Diagnostic[] }): void {
    // O Pyright escreve o endereço de outra forma (file:///c%3A/…).
    const path = fileURLToPath(uri).toLowerCase()
    const document = [...this.#documents.values()].find((other) => fileURLToPath(other.uri).toLowerCase() === path)
    if (!document) return
    const items = diagnostics.flatMap(({ range, severity = 1, message, code }): CodeProblem[] => {
      const name = SEVERITY[severity]
      return name ? [{ start: range.start, end: range.end, severity: name, message, rule: code === undefined ? null : String(code) }] : []
    })
    document.problems = { version: version ?? document.version, items }
    for (const wake of [...this.#waiting]) wake()
  }

  async #request<T>(method: string, params: unknown): Promise<T> {
    if (this.exited) throw new SafeError(503, FAILED)
    const id = this.#nextId++
    const timeout = Promise.withResolvers<never>()
    const timer = setTimeout(() => timeout.reject(new Error(`${method} demorou demasiado.`)), TIMEOUT)
    try {
      const reply = new Promise<unknown>((done, fail) => this.#pending.set(id, { done, fail }))
      this.#send({ id, method, params })
      return (await Promise.race([reply, timeout.promise])) as T
    } catch (error) {
      console.error('O Pyright não respondeu.', error)
      throw new SafeError(503, FAILED)
    } finally {
      clearTimeout(timer)
      this.#pending.delete(id)
    }
  }

  /** Entrega ao Pyright o texto do editor, que pode ainda não estar guardado. */
  async #sync(path: string, text: string): Promise<Document> {
    await this.#ready
    let document = this.#documents.get(path)
    if (!document) {
      await this.#files.check(path)
      // Outro pedido pode ter aberto o mesmo ficheiro entretanto.
      document = this.#documents.get(path)
    }
    if (!document) {
      document = { uri: pathToFileURL(join(this.#root, path)).href, text, version: 1, problems: null }
      this.#documents.set(path, document)
      this.#send({ method: 'textDocument/didOpen', params: { textDocument: { uri: document.uri, languageId: 'python', version: 1, text } } })
      const [oldest] = this.#documents
      if (this.#documents.size > MAX_OPEN && oldest) {
        this.#documents.delete(oldest[0])
        this.#send({ method: 'textDocument/didClose', params: { textDocument: { uri: oldest[1].uri } } })
      }
    } else if (document.text !== text) {
      document.text = text
      document.version++
      const textDocument = { uri: document.uri, version: document.version }
      this.#send({ method: 'textDocument/didChange', params: { textDocument, contentChanges: [{ text }] } })
    }
    return document
  }

  async problems(path: string, text: string): Promise<CodeProblem[]> {
    const document = await this.#sync(path, text)
    const { version } = document
    const limit = Date.now() + TIMEOUT
    while ((document.problems?.version ?? 0) < version) {
      if (this.exited || Date.now() > limit) throw new SafeError(503, FAILED)
      await new Promise<void>((done) => {
        const wake = (): void => {
          clearTimeout(timer)
          this.#waiting.delete(wake)
          done()
        }
        const timer = setTimeout(wake, Math.max(0, limit - Date.now()) + 1)
        this.#waiting.add(wake)
      })
    }
    return document.problems!.items
  }

  async #at<T>(method: string, path: string, text: string, position: TextPosition): Promise<T> {
    const { uri } = await this.#sync(path, text)
    return this.#request<T>(`textDocument/${method}`, { textDocument: { uri }, position })
  }

  async complete(path: string, text: string, position: TextPosition): Promise<Completions> {
    const reply = await this.#at<CompletionItem[] | { items: CompletionItem[] } | null>('completion', path, text, position)
    const items = (Array.isArray(reply) ? reply : (reply?.items ?? [])).slice(0, MAX_COMPLETIONS)
    const batch = this.#completions.batch + 1
    this.#completions = { batch, items }
    return { batch, items: items.map(({ label, kind = 0, sortText = label }) => ({ label, kind, sortText })) }
  }

  /** Documentação de uma sugestão da última lista. */
  async describe(batch: number, index: number): Promise<string | null> {
    const item = this.#completions.batch === batch ? this.#completions.items[index] : undefined
    if (!item) return null
    const { documentation } = await this.#request<CompletionItem>('completionItem/resolve', item)
    return (typeof documentation === 'string' ? documentation : documentation?.value) || null
  }

  async hover(path: string, text: string, position: TextPosition): Promise<string | null> {
    const reply = await this.#at<{ contents: string | { value: string } } | null>('hover', path, text, position)
    return (typeof reply?.contents === 'string' ? reply.contents : reply?.contents.value) || null
  }

  async definition(path: string, text: string, position: TextPosition): Promise<Definition> {
    const reply = await this.#at<{ uri: string; range: Range }[] | { uri: string; range: Range } | null>('definition', path, text, position)
    const targets = (Array.isArray(reply) ? reply : reply ? [reply] : []).map(({ uri, range }) => ({
      // O Pyright devolve a letra da unidade em minúscula; relative ignora a diferença no Windows.
      path: relative(this.#root, fileURLToPath(uri)).replaceAll('\\', '/'),
      line: range.start.line + 1,
    }))
    for (const target of targets) {
      if (await this.#files.check(target.path).then(() => true, () => false)) return { found: 'inside', ...target }
    }
    return { found: targets.length ? 'outside' : 'none' }
  }

  async close(): Promise<void> {
    if (this.exited || !this.#process.pid) return
    await killTree(this.#process.pid).catch(() => this.#process.kill())
    this.#end()
  }
}
