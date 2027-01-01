import { execFile } from 'node:child_process'
import { join } from 'node:path'

/** Corre um programa sem shell e devolve a saída. Rejeita se falhar. */
export type Run = (file: string, args: string[], options?: { cwd?: string; env?: Record<string, string> }) => Promise<string>

export const run: Run = (file, args, { cwd, env } = {}) =>
  new Promise((done, fail) => {
    execFile(
      file,
      args,
      { cwd, env: { ...process.env, ...env }, timeout: 20_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (error, stdout) => (error ? fail(error) : done(stdout)),
    )
  })

export const system32 = (file: string): string => join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', file)

/** Lê primeiro o registo: uma variável acabada de definir não obriga a reiniciar o DevDex. */
export async function readUserVariable(name: string): Promise<string | undefined> {
  if (process.platform === 'win32') {
    try {
      const output = await run(system32('reg.exe'), ['query', 'HKCU\\Environment', '/v', name])
      const value = /\sREG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(output)?.[1]
      if (value) return value
    } catch {
      // Não está no registo: usa-se o ambiente.
    }
  }
  return process.env[name] || undefined
}

export async function openInBrowser(url: string): Promise<void> {
  await run(system32('rundll32.exe'), ['url.dll,FileProtocolHandler', url])
}

/** Termina um processo e tudo o que ele arrancou. */
export async function killTree(pid: number): Promise<void> {
  await run(system32('taskkill.exe'), ['/PID', String(pid), '/T', '/F'])
}
