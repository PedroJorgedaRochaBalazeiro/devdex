import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test as base, type Locator, type Page } from '@playwright/test'
import { startApp, type App } from '../server/app.ts'
import { Conversations } from '../server/conversations.ts'
import { SafeError } from '../server/errors.ts'
import type { Services } from '../server/services.ts'
import { SettingsStore } from '../server/settings.ts'
import type { AdfNode, TaskSummary } from '../shared/rpc.ts'

const summary = (key: string, status: string, category: TaskSummary['category'], repository: string | null): TaskSummary => ({
  key, status, category, repository, summary: `Tarefa ${key}`, type: 'Tarefa', priority: 'Medium', labels: repository ? [repository] : [],
})
const TASKS = [
  summary('DEV-1', 'Concluído', 'done', 'app'),
  summary('DEV-2', 'A fazer', 'todo', null),
  summary('DEV-3', 'Em Progresso', 'active', 'app'),
]
const DESCRIPTION: AdfNode = {
  type: 'doc',
  content: [
    { type: 'panel', attrs: { panelType: 'info' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'O <b>objetivo</b>' }] }] },
    { type: 'novidade', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'tipo desconhecido' }] }] },
    { type: 'paragraph', content: [
      { type: 'text', text: 'perigoso', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] },
      { type: 'text', text: 'site', marks: [{ type: 'link', attrs: { href: 'https://example.com/' } }] },
    ] },
  ],
}

function createFakes() {
  const state = { opened: [] as string[], tasks: TASKS, listError: null as string | null }
  const services: Services = {
    listTasks: async () => {
      if (state.listError) throw new SafeError(503, state.listError)
      return state.tasks
    },
    getTask: async (key) => ({ ...TASKS.find((task) => task.key === key)!, url: `https://jira.example/${key}`, description: DESCRIPTION }),
    getRepositoryState: async (_repository, key) => ({
      git: { ok: true, data: { currentBranch: `feature/${key}-x`, changedFiles: 2, branch: { name: `feature/${key}-x`, local: true, ahead: 1, behind: 0 } } },
      pullRequest:
        key === 'DEV-1'
          ? { ok: false, error: 'Não consegui ler o PR.' }
          : { ok: true, data: { number: 7, title: 'O PR', url: 'https://github.example/7', state: 'open', checks: { passing: 1, failing: 1, pending: 0 } } },
    }),
    openExternal: async (url) => void state.opened.push(url),
    getRepositoryPath: () => import.meta.dirname,
    getCurrentBranch: async () => 'feature/DEV-3-x',
  }
  return { state, services }
}
type Fakes = ReturnType<typeof createFakes>

const test = base.extend<{ app: App; fakes: Fakes; problems: string[] }>({
  fakes: async ({}, use) => use(createFakes()),
  app: async ({ fakes }, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'devdex-'))
    const app = await startApp({
      distDir: 'dist',
      settings: new SettingsStore(join(dir, 'settings.json')),
      services: fakes.services,
      conversations: new Conversations({
        dataDir: dir,
        transcriptsDir: dir,
        command: async () => ({ file: process.execPath, args: [join(import.meta.dirname, '..', 'tests', 'fake-claude.ts')] }),
      }),
    })
    await use(app)
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  },
  // Qualquer erro na consola, incluindo violações da CSP, faz falhar o teste.
  problems: [
    async ({ page }, use) => {
      const problems: string[] = []
      page.on('console', (message) => message.type() === 'error' && problems.push(message.text()))
      page.on('pageerror', (error) => problems.push(error.message))
      await use(problems)
      expect(problems).toEqual([])
    },
    { auto: true },
  ],
})

const area = (page: Page, name: string): Locator => page.getByRole('region', { name })
async function open(page: Page, app: App): Promise<void> {
  await page.goto(app.createLaunchUrl())
  await expect(area(page, 'Editor')).toBeVisible()
}
const width = async (locator: Locator): Promise<number> => (await locator.boundingBox())!.width

test('abre com o layout, o tema e sem o código no endereço', async ({ page, app }) => {
  await open(page, app)

  for (const name of ['Tarefas', 'Editor', 'Claude', 'Painel']) await expect(area(page, name)).toBeVisible()
  await expect(page.locator(':root')).toHaveCSS('background-color', 'rgb(0, 0, 32)')
  await expect(page.getByRole('heading', { name: 'DevDex' })).toHaveCSS('color', 'rgb(156, 224, 219)')
  expect(new URL(page.url()).hash).toBe('')
})

test('os atalhos focam as colunas', async ({ page, app }) => {
  await open(page, app)

  for (const [key, name] of [['3', 'Claude'], ['1', 'Tarefas'], ['2', 'Editor']] as const) {
    await page.keyboard.press(`Control+${key}`)
    await expect(area(page, name)).toBeFocused()
  }
  await page.keyboard.press('Control+Alt+1')
  await expect(area(page, 'Editor')).toBeFocused()
})

test('Ctrl+P procura e leva à área escolhida', async ({ page, app }) => {
  await open(page, app)
  const palette = page.getByRole('dialog', { name: 'Procura' })

  await page.keyboard.press('Control+p')
  await expect(page.getByRole('combobox')).toBeFocused()
  await page.keyboard.type('xyz')
  await expect(palette.getByText('Nada encontrado.')).toBeVisible()
  await page.getByRole('combobox').fill('ir para')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await expect(palette).toBeHidden()
  await expect(area(page, 'Painel')).toBeFocused()

  await page.keyboard.press('Control+p')
  await page.keyboard.press('Escape')
  await expect(palette).toBeHidden()
  await page.keyboard.press('Control+p')
  await page.keyboard.press('Control+1')
  await expect(palette).toBeHidden()
  await expect(area(page, 'Tarefas')).toBeFocused()
})

test('os tamanhos mudam com rato e teclado e ficam guardados', async ({ page, app }) => {
  await open(page, app)
  const tasks = area(page, 'Tarefas')
  const panel = area(page, 'Painel')
  const saved = () => page.waitForResponse((response) => response.request().postData()?.includes('layout.set') ?? false)

  for (const separator of await page.getByRole('separator').all()) {
    const { width, height } = (await separator.boundingBox())!
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(4)
  }
  const before = await width(tasks)
  const box = (await page.getByRole('separator', { name: 'Largura das tarefas' }).boundingBox())!
  let done = saved()
  await page.mouse.move(box.x + 2, box.y + 100)
  await page.mouse.down()
  await page.mouse.move(box.x + 102, box.y + 100, { steps: 4 })
  await page.mouse.up()
  await done
  const wider = await width(tasks)
  expect(wider).toBeGreaterThan(before + 80)

  const height = (await panel.boundingBox())!.height
  done = saved()
  await page.getByRole('separator', { name: 'Altura do painel' }).focus()
  await page.keyboard.press('ArrowUp')
  await done
  const taller = (await panel.boundingBox())!.height
  expect(taller).toBeGreaterThan(height)

  // Recarregar mantém a sessão; uma janela nova lê os tamanhos do disco.
  await page.reload()
  await expect(tasks).toBeVisible()
  expect(Math.abs((await width(tasks)) - wider)).toBeLessThan(2)
  expect(Math.abs((await panel.boundingBox())!.height - taller)).toBeLessThan(2)
})

test('sem código válido não abre', async ({ browser, app, problems }) => {
  const page = await browser.newPage()
  const url = app.createLaunchUrl()
  await page.goto(url)
  await expect(area(page, 'Editor')).toBeVisible()

  const other = await browser.newPage()
  await other.goto(url)
  await expect(other.getByRole('alert')).toHaveText('Sessão inválida. Abre o DevDex outra vez.')
  await other.goto(new URL(url).origin)
  await expect(other.getByRole('alert')).toBeVisible()
  expect(problems).toEqual([])
})

test('mostra as tarefas por estado e guarda a escolhida', async ({ page, app, fakes }) => {
  await open(page, app)
  const list = area(page, 'Tarefas')
  await expect(list.getByRole('heading', { level: 3 })).toHaveText(['Em Progresso 1', 'A fazer 1', 'Concluído 1'])

  await list.getByRole('button', { name: 'DEV-3' }).click()
  const view = page.getByRole('article', { name: 'DEV-3' })
  await expect(page.getByTestId('current-task')).toHaveText('DEV-3 em app')
  await expect(view).toContainText('1 verificação falhou')
  await expect(view).toContainText('ativa, 1 commit por enviar')
  await expect(view).toContainText('2 ficheiros por guardar em commit')
  // Texto do Jira nunca é HTML, e só há links para páginas web.
  await expect(view).toContainText('O <b>objetivo</b>')
  await expect(view).toContainText('tipo desconhecido')
  await expect(view.getByRole('button', { name: 'perigoso' })).toHaveCount(0)
  await view.getByRole('button', { name: 'site' }).click()
  await view.getByRole('button', { name: '#7 O PR' }).click()
  await expect.poll(() => fakes.state.opened).toEqual(['https://example.com/', 'https://github.example/7'])

  await page.reload()
  await expect(view).toBeVisible()
})

test('uma falha parcial não esconde o resto', async ({ page, app }) => {
  await open(page, app)
  const list = area(page, 'Tarefas')

  await list.getByRole('button', { name: 'DEV-1' }).click()
  const first = page.getByRole('article', { name: 'DEV-1' })
  await expect(first).toContainText('Não consegui ler o PR.')
  await expect(first).toContainText('feature/DEV-1-x')

  await list.getByRole('button', { name: 'DEV-2' }).click()
  await expect(page.getByRole('article', { name: 'DEV-2' })).toContainText('não indicam um repositório local')
})

test('sem token explica o que fazer e recupera ao atualizar', async ({ page, app, fakes, problems }) => {
  fakes.state.listError = 'Falta o token de leitura do Jira.'
  await open(page, app)
  const list = area(page, 'Tarefas')
  await expect(list.getByRole('alert')).toHaveText('Falta o token de leitura do Jira.')

  fakes.state.listError = null
  await list.getByRole('button', { name: 'Atualizar' }).click()
  await expect(list.getByRole('button', { name: 'DEV-3' })).toBeVisible()
  // O browser regista a resposta 503, que aqui é esperada.
  expect(problems.splice(0).every((text) => text.includes('503'))).toBe(true)
})

test('conversa com o Claude, muda de tarefa e volta', async ({ page, app }) => {
  await open(page, app)
  const list = area(page, 'Tarefas')
  const claude = area(page, 'Claude')
  const screen = claude.locator('.xterm-rows')
  await list.getByRole('button', { name: 'DEV-3' }).click()
  await expect(claude.getByRole('note')).toHaveCount(0)

  await claude.getByRole('button', { name: 'Começar conversa' }).click()
  await expect(screen).toContainText('pronto em e2e')
  // Cor de 24 bits aplicada sem violar a CSP.
  await expect(screen.getByText('pronto', { exact: true })).toHaveCSS('color', 'rgb(156, 224, 219)')
  await expect(list.getByRole('button', { name: 'DEV-3' })).toContainText('Claude a correr')
  await page.keyboard.type('primeira')
  await page.keyboard.press('Enter')
  await expect(screen).toContainText('disseste: primeira')

  await list.getByRole('button', { name: 'DEV-1' }).click()
  await expect(claude.getByRole('note')).toContainText('não é a branch da DEV-1')
  await expect(claude.locator('.xterm')).toHaveCount(0)
  await list.getByRole('button', { name: 'DEV-3' }).click()
  await expect(screen).toContainText('disseste: primeira')

  // Os atalhos continuam a ser do DevDex, e Ctrl+3 volta ao terminal.
  await page.keyboard.press('Control+1')
  await expect(list).toBeFocused()
  await page.keyboard.press('Control+3')
  await page.keyboard.type('segunda')
  await page.keyboard.press('Enter')
  await expect(screen).toContainText('disseste: segunda')

  await page.reload()
  await expect(screen).toContainText('disseste: segunda')
  await claude.getByRole('button', { name: 'Parar' }).click()
  await expect(claude.getByRole('button', { name: 'Começar conversa' })).toBeVisible()
  await expect(screen).toContainText('disseste: segunda')
  await expect(list.getByRole('button', { name: 'DEV-3' })).not.toContainText('Claude a correr')
})

test('o terminal acompanha a largura da coluna', async ({ page, app }) => {
  await open(page, app)
  const claude = area(page, 'Claude')
  await area(page, 'Tarefas').getByRole('button', { name: 'DEV-3' }).click()
  await claude.getByRole('button', { name: 'Começar conversa' }).click()
  const screen = claude.locator('.xterm-rows')
  await expect(screen).toContainText('pronto')
  const columns = async (): Promise<number> => {
    await claude.locator('.xterm-helper-textarea').focus()
    await page.keyboard.type('tamanho')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(300)
    return Number([...(await screen.innerText()).matchAll(/tamanho: (\d+)x/g)].at(-1)?.[1])
  }
  const before = await columns()

  await page.getByRole('separator', { name: 'Largura do Claude' }).focus()
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft')
  await expect.poll(columns).toBeGreaterThan(before)
})
