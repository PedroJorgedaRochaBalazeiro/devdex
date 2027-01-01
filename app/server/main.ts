import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { startApp } from './app.ts'
import { findClaude } from './claude.ts'
import { Conversations } from './conversations.ts'
import { Databases } from './databases.ts'
import { claimInstance } from './instance.ts'
import { PythonSupport } from './python.ts'
import { createServices } from './services.ts'
import { SettingsStore } from './settings.ts'

function findEdge(): string {
  const roots = [process.env['ProgramFiles(x86)'], process.env['ProgramFiles'], process.env['LOCALAPPDATA']]
  for (const root of roots) {
    const path = root && join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    if (path && existsSync(path)) return path
  }
  throw new Error('Microsoft Edge não encontrado.')
}

const localData = process.env['LOCALAPPDATA']
if (!localData) throw new Error('O DevDex só corre em Windows.')
const dataDir = join(localData, 'DevDex')

let open: () => void = () => undefined
if (!(await claimInstance(() => open()))) {
  console.log('O DevDex já está aberto.')
  process.exit()
}

const edge = findEdge()
const app = await startApp({
  distDir: join(import.meta.dirname, '..', 'dist'),
  settings: new SettingsStore(join(dataDir, 'settings.json')),
  services: createServices(join(import.meta.dirname, '..', '..', 'config', 'devdex.local.json')),
  conversations: new Conversations({ dataDir, command: async () => ({ file: await findClaude(), args: [] }) }),
  python: new PythonSupport(),
  databases: new Databases(join(dataDir, 'databases.json')),
})

// Perfil próprio: não partilha extensões, sessões nem histórico com o Edge do utilizador.
const openWindow = (): ReturnType<typeof spawn> =>
  spawn(
    edge,
    [
      `--app=${app.createLaunchUrl()}`,
      `--user-data-dir=${join(dataDir, 'edge')}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-mode',
      '--disable-sync',
      '--window-size=1400,900',
    ],
    { stdio: 'ignore' },
  )

async function stop(code: number): Promise<void> {
  await app.close()
  process.exit(code)
}

// O primeiro processo vive enquanto houver janelas; os seguintes só lhe passam o pedido.
const main = openWindow()
main.on('error', (error) => {
  console.error('Não consegui abrir o Edge.', error)
  void stop(1)
})
main.on('exit', () => void stop(0))
open = () => void openWindow().on('error', (error) => console.error('Não consegui abrir outra janela.', error))
process.on('SIGINT', () => {
  main.kill()
  void stop(0)
})
console.log('DevDex aberto. Fecha a janela para terminar.')
