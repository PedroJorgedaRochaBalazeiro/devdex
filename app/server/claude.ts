import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { SafeError } from './errors.ts'
import { readUserVariable } from './process.ts'

const NOT_INSTALLED = 'Não encontrei o comando claude. Instala-o com: winget install --id Anthropic.ClaudeCode --exact'

/** Procura o claude.exe. O Path do registo inclui o que foi instalado depois de abrir o DevDex. */
export async function findClaude(): Promise<string> {
  const userPath = ((await readUserVariable('Path')) ?? '').replace(/%([^%]+)%/g, (all, name: string) => process.env[name] ?? all)
  const folders = [
    join(homedir(), '.local', 'bin'),
    join(process.env['LOCALAPPDATA'] ?? '', 'Microsoft', 'WinGet', 'Links'),
    ...`${process.env['PATH'] ?? ''}${delimiter}${userPath}`.split(delimiter),
    join(process.env['APPDATA'] ?? '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin'),
  ]
  const found = folders
    .filter(Boolean)
    .map((folder) => join(folder, 'claude.exe'))
    .find((path) => existsSync(path))
  if (!found) throw new SafeError(503, NOT_INSTALLED)
  return found
}
