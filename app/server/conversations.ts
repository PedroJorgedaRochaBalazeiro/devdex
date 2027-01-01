import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { SerializeAddon } from '@xterm/addon-serialize'
import { spawn, type IPty } from 'node-pty'
import type { ConversationStatus } from '../shared/rpc.ts'
import { SafeError } from './errors.ts'
import { ALLOWED_TOOLS, type McpAccess } from './mcp.ts'
import { killTree } from './process.ts'

const { Terminal } = createRequire(import.meta.url)('@xterm/headless') as typeof import('@xterm/headless')

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const STOP_TIMEOUT = 3000
const MCP_TOKEN = 'DEVDEX_MCP_TOKEN'
// Mais do que os 5 minutos que o utilizador tem para permitir um pedido.
const MCP_TIMEOUT = 6 * 60_000

export interface TerminalSize {
  cols: number
  rows: number
}

/** Quem está a ver a conversa. */
export interface Viewer {
  write: (data: string) => void
  /** A conversa terminou, ou passou a ser vista noutra janela. */
  close: (reason: 'ended' | 'replaced') => void
}

interface Running {
  pty: IPty
  /** Cópia do ecrã, para o mostrar a quem se liga a meio. */
  screen: InstanceType<typeof Terminal>
  serializer: SerializeAddon
  viewer: Viewer | null
  exited: boolean
  done: Promise<void>
}

export interface ConversationOptions {
  /** Pasta própria do DevDex, onde fica o identificador da conversa de cada tarefa. */
  dataDir: string
  /** Programa a arrancar e argumentos iniciais. Nunca vem da interface. */
  command: () => Promise<{ file: string; args: string[] }>
  /** Pasta onde o Claude guarda as conversas. */
  transcriptsDir?: string
}

const defaultTranscripts = (): string => join(process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude'), 'projects')

/** Uma conversa do Claude por tarefa. Continuam a correr quando ninguém as está a ver. */
export class Conversations {
  readonly #options: ConversationOptions
  readonly #running = new Map<string, Running>()
  readonly #starting = new Set<string>()
  readonly #dir: string

  constructor(options: ConversationOptions) {
    this.#options = options
    this.#dir = join(options.dataDir, 'conversations')
  }

  #file(key: string): string {
    return join(this.#dir, key)
  }

  #savedId(key: string): string | null {
    try {
      const id = readFileSync(this.#file(key), 'utf8').trim()
      return UUID.test(id) ? id : null
    } catch {
      return null
    }
  }

  #hasTranscript(id: string): boolean {
    const root = this.#options.transcriptsDir ?? defaultTranscripts()
    try {
      return readdirSync(root).some((project) => existsSync(join(root, project, `${id}.jsonl`)))
    } catch {
      return false
    }
  }

  running(): string[] {
    return [...this.#running].filter(([, { exited }]) => !exited).map(([key]) => key)
  }

  status(key: string): ConversationStatus {
    const running = this.#running.get(key)
    if (running && !running.exited) return 'running'
    const id = this.#savedId(key)
    return id && this.#hasTranscript(id) ? 'stopped' : 'none'
  }

  async start(key: string, cwd: string, fresh: boolean, connect?: () => McpAccess): Promise<void> {
    if (this.status(key) === 'running' || this.#starting.has(key)) {
      if (fresh) throw new SafeError(409, 'Para a conversa atual antes de começares outra.')
      return
    }
    this.#starting.add(key)
    try {
      const { file, args } = await this.#options.command()
      const saved = fresh ? null : this.#savedId(key)
      const id = saved ?? randomUUID()
      mkdirSync(this.#dir, { recursive: true })
      writeFileSync(this.#file(key), id)
      const session = this.#hasTranscript(id) ? ['--resume', id] : ['--session-id', id, '--name', key]
      const access = connect?.()
      const mcp = access ? ['--mcp-config', this.#writeMcpConfig(access.url)] : []
      try {
        this.#spawn(key, file, [...args, ...mcp, '--settings', this.#writeSettings(), ...session], cwd, access)
      } catch (error) {
        access?.close()
        throw error
      }
    } finally {
      this.#starting.delete(key)
    }
  }

  #writeSettings(): string {
    const hook = join(import.meta.dirname, 'session-hook.ts').replaceAll('\\', '/')
    const path = join(this.#options.dataDir, 'claude-settings.json')
    const command = { type: 'command', command: `node "${hook}"`, timeout: 10 }
    writeFileSync(path, JSON.stringify({ hooks: { SessionStart: [{ hooks: [command] }] }, permissions: { allow: ALLOWED_TOOLS } }))
    return path
  }

  /** O token fica de fora: o Claude lê-o da variável de ambiente. */
  #writeMcpConfig(url: string): string {
    const path = join(this.#options.dataDir, 'claude-mcp.json')
    const devdex = { type: 'http', url, headers: { Authorization: `Bearer \${${MCP_TOKEN}}` }, timeout: MCP_TIMEOUT }
    writeFileSync(path, JSON.stringify({ mcpServers: { devdex } }))
    return path
  }

  #spawn(key: string, file: string, args: string[], cwd: string, access?: McpAccess): void {
    this.#running.get(key)?.screen.dispose()
    const { JIRA_READ_TOKEN: _, ...inherited } = process.env
    const env = { ...inherited, DEVDEX_SESSION_FILE: this.#file(key), COLORTERM: 'truecolor', ...(access && { [MCP_TOKEN]: access.token }) }
    let pty: IPty
    try {
      pty = spawn(file, args, { name: 'xterm-256color', cwd, env, cols: 80, rows: 24 })
    } catch (error) {
      console.error('Não consegui arrancar o claude.', error)
      throw new SafeError(500, 'Não consegui arrancar o claude. Vê os detalhes na consola do DevDex.')
    }
    const screen = new Terminal({ cols: 80, rows: 24, scrollback: 5000, allowProposedApi: true })
    const serializer = new SerializeAddon()
    screen.loadAddon(serializer)
    const { promise: done, resolve } = Promise.withResolvers<void>()
    const running: Running = { pty, screen, serializer, viewer: null, exited: false, done }
    this.#running.set(key, running)
    // Só segue para o ecrã depois de entrar na cópia: quem se liga a meio não perde nem repete nada.
    pty.onData((data) => screen.write(data, () => running.viewer?.write(data)))
    pty.onExit(() => {
      running.exited = true
      access?.close()
      resolve()
      screen.write('', () => {
        running.viewer?.close('ended')
        running.viewer = null
      })
    })
  }

  async stop(key: string): Promise<void> {
    const running = this.#running.get(key)
    if (!running || running.exited) return
    try {
      // O claude e tudo o que ele arrancou, como servidores e comandos.
      await killTree(running.pty.pid)
    } catch {
      if (!running.exited) running.pty.kill()
    }
    const timeout = new Promise<void>((done) => setTimeout(done, STOP_TIMEOUT).unref())
    await Promise.race([running.done, timeout])
  }

  /** Liga uma janela à conversa, substituindo a que lá estivesse. */
  attach(key: string, size: TerminalSize, viewer: Viewer): boolean {
    const running = this.#running.get(key)
    if (!running) return false
    running.viewer?.close('replaced')
    running.viewer = null
    this.resize(key, size)
    running.screen.write('', () => {
      viewer.write(running.serializer.serialize())
      if (running.exited) viewer.close('ended')
      else running.viewer = viewer
    })
    return true
  }

  detach(key: string, viewer: Viewer): void {
    const running = this.#running.get(key)
    if (running?.viewer === viewer) running.viewer = null
  }

  input(key: string, data: string): void {
    const running = this.#running.get(key)
    if (running && !running.exited) running.pty.write(data)
  }

  resize(key: string, { cols, rows }: TerminalSize): void {
    const running = this.#running.get(key)
    if (!running || running.exited || (running.screen.cols === cols && running.screen.rows === rows)) return
    running.pty.resize(cols, rows)
    running.screen.resize(cols, rows)
  }

  async close(): Promise<void> {
    await Promise.all(this.running().map((key) => this.stop(key)))
  }
}
