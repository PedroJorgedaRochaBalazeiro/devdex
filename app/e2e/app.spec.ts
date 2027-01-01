import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test as base, type Locator, type Page } from '@playwright/test'
import { startApp, type App } from '../server/app.ts'
import { Conversations } from '../server/conversations.ts'
import { Databases } from '../server/databases.ts'
import { SafeError } from '../server/errors.ts'
import type { Services } from '../server/services.ts'
import { PythonSupport } from '../server/python.ts'
import { SettingsStore } from '../server/settings.ts'
import type { AdfNode, TaskSummary } from '../shared/rpc.ts'
import { PASSWORD, startPostgres } from '../tests/postgres.ts'

const summary = (key: string, status: string, category: TaskSummary['category'], repository: string | null): TaskSummary => ({
  key, status, category, repository, summary: `Tarefa ${key}`, type: 'Tarefa', priority: 'Medium', labels: repository ? [repository] : [],
})
const TASKS = [
  summary('DEV-1', 'Concluído', 'done', 'app'),
  summary('DEV-2', 'A fazer', 'todo', null),
  summary('DEV-3', 'Em Progresso', 'active', 'app'),
  summary('DEV-4', 'A fazer', 'todo', 'outro'),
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

const PYTHON = join(import.meta.dirname, '..', '.venv', 'Scripts', 'python.exe')

function createRepository(path: string): void {
  const git = (...args: string[]) => execFileSync('git', ['-C', path, ...args], { stdio: 'pipe' })
  mkdirSync(join(path, 'src'), { recursive: true })
  git('init', '-q', '-b', 'main')
  for (const [name, value] of Object.entries({ 'user.name': 'Autora', 'user.email': 't@example.com', 'commit.gpgsign': 'false', 'core.hooksPath': '/dev/null', 'core.autocrlf': 'false' })) git('config', name, value)
  writeFileSync(join(path, 'src', 'contas.py'), 'def soma(a, b):\n    return a + b\n')
  writeFileSync(join(path, 'LEIAME.md'), '# Projeto\n')
  git('add', '.')
  git('commit', '-qm', 'Somar dois números')
  writeFileSync(join(path, '.env'), 'SEGREDO=1\n')
}

function createFakes() {
  const state = { root: '', opened: [] as string[], tasks: TASKS, listError: null as string | null }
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
    listRepositories: () => ['app', 'outro'],
    getRepositoryPath: (repository) => join(state.root, repository === 'outro' ? 'outro' : 'projeto'),
    getCurrentBranch: async () => 'feature/DEV-3-x',
  }
  return { state, services }
}
type Fakes = ReturnType<typeof createFakes>

const test = base.extend<{ app: App; fakes: Fakes; problems: string[] }>({
  fakes: async ({}, use) => use(createFakes()),
  app: async ({ fakes }, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'devdex-'))
    fakes.state.root = dir
    for (const name of ['projeto', 'outro']) createRepository(join(dir, name))
    const app = await startApp({
      distDir: 'dist',
      settings: new SettingsStore(join(dir, 'settings.json')),
      services: fakes.services,
      conversations: new Conversations({
        dataDir: dir,
        transcriptsDir: dir,
        command: async () => ({ file: process.execPath, args: [join(import.meta.dirname, '..', 'tests', 'fake-claude.ts')] }),
      }),
      python: new PythonSupport((root) => (root.endsWith('projeto') ? PYTHON : null)),
      databases: new Databases(join(dir, 'databases.json'), async () => PASSWORD),
    })
    await use(app)
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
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

  for (const name of ['Explorador', 'Editor', 'Claude', 'Painel']) await expect(area(page, name)).toBeVisible()
  await expect(page.locator(':root')).toHaveCSS('background-color', 'rgb(0, 0, 32)')
  await expect(page.getByRole('heading', { name: 'DevDex' })).toHaveCSS('color', 'rgb(156, 224, 219)')
  expect(new URL(page.url()).hash).toBe('')
})

test('os atalhos focam as colunas', async ({ page, app }) => {
  await open(page, app)

  for (const [key, name] of [['3', 'Claude'], ['1', 'Explorador'], ['2', 'Editor']] as const) {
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
  await expect(area(page, 'Explorador')).toBeFocused()
})

test('os tamanhos mudam com rato e teclado e ficam guardados', async ({ page, app }) => {
  await open(page, app)
  const tasks = area(page, 'Explorador')
  const panel = area(page, 'Painel')
  const saved = () => page.waitForResponse((response) => response.request().postData()?.includes('layout.set') ?? false)

  for (const separator of await page.getByRole('separator').all()) {
    const { width, height } = (await separator.boundingBox())!
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(4)
  }
  const before = await width(tasks)
  const box = (await page.getByRole('separator', { name: 'Largura do explorador' }).boundingBox())!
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
  const list = area(page, 'Explorador')
  await expect(list.getByRole('heading', { level: 3 })).toHaveText(['Em Progresso 1', 'A fazer 2', 'Concluído 1'])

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
  const list = area(page, 'Explorador')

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
  const list = area(page, 'Explorador')
  await expect(list.getByRole('alert')).toHaveText('Falta o token de leitura do Jira.')

  fakes.state.listError = null
  await list.getByRole('button', { name: 'Atualizar' }).click()
  await expect(list.getByRole('button', { name: 'DEV-3' })).toBeVisible()
  // O browser regista a resposta 503, que aqui é esperada.
  expect(problems.splice(0).every((text) => text.includes('503'))).toBe(true)
})

test('conversa com o Claude, muda de tarefa e volta', async ({ page, app }) => {
  await open(page, app)
  const list = area(page, 'Explorador')
  const claude = area(page, 'Claude')
  const screen = claude.locator('.xterm-rows')
  await list.getByRole('button', { name: 'DEV-3' }).click()
  await expect(claude.getByRole('note')).toHaveCount(0)

  await claude.getByRole('button', { name: 'Começar conversa' }).click()
  await expect(screen).toContainText('pronto em projeto')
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
  await area(page, 'Explorador').getByRole('button', { name: 'DEV-3' }).click()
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

async function openProject(page: Page, app: App): Promise<{ explorer: Locator; editor: Locator; code: Locator }> {
  await open(page, app)
  const explorer = area(page, 'Explorador')
  const editor = area(page, 'Editor')
  await explorer.getByRole('button', { name: 'DEV-3' }).click()
  await explorer.getByRole('button', { name: 'Ficheiros' }).click()
  await expect(explorer.getByRole('button', { name: 'LEIAME.md' })).toBeVisible()
  return { explorer, editor, code: editor.locator('.cm-content:visible') }
}

test('abre, edita e guarda um ficheiro', async ({ page, app, fakes }) => {
  const { explorer, editor, code } = await openProject(page, app)
  await expect(explorer.getByText('.env')).toHaveCount(0)
  await explorer.getByRole('button', { name: 'src' }).click()
  await explorer.getByRole('button', { name: 'contas.py' }).click()
  await expect(code).toContainText('def soma(a, b):')
  await expect(code.getByText('def', { exact: true })).toHaveCSS('color', 'rgb(196, 167, 255)')

  await code.press('Control+Home')
  await page.keyboard.type('# nota')
  await page.keyboard.press('Enter')
  await expect(editor.getByLabel('por guardar')).toBeVisible()
  await page.keyboard.press('Control+s')
  await expect(editor.getByLabel('por guardar')).toHaveCount(0)
  expect(readFileSync(join(fakes.state.root, 'projeto', 'src', 'contas.py'), 'utf8')).toBe('# nota\ndef soma(a, b):\n    return a + b\n')

  await editor.getByRole('tab', { name: 'Tarefa' }).click()
  await expect(page.getByRole('article', { name: 'DEV-3' })).toBeVisible()
  await editor.getByRole('tab', { name: 'contas.py' }).click()
  await page.keyboard.press('Control+1')
  await page.keyboard.press('Control+2')
  await expect(code).toBeFocused()
  await editor.getByRole('button', { name: 'Fechar contas.py' }).click()
  await expect(code).toHaveCount(0)
})

test('acompanha o disco e pergunta antes de escrever por cima', async ({ page, app, fakes }) => {
  const { explorer, editor, code } = await openProject(page, app)
  const file = join(fakes.state.root, 'projeto', 'LEIAME.md')
  await explorer.getByRole('button', { name: 'LEIAME.md' }).click()
  await expect(code).toContainText('# Projeto')

  writeFileSync(file, '# Mudado pelo Claude\n')
  await expect(code).toContainText('Mudado pelo Claude', { timeout: 8000 })

  await code.press('Control+End')
  await page.keyboard.type('meu')
  writeFileSync(file, '# Outra vez\n')
  await page.keyboard.press('Control+s')
  await expect(editor.getByRole('alert')).toContainText('mudou no disco')
  expect(readFileSync(file, 'utf8')).toBe('# Outra vez\n')

  await editor.getByRole('button', { name: 'Manter a minha' }).click()
  await code.press('Control+s')
  await expect.poll(() => readFileSync(file, 'utf8')).toBe('# Mudado pelo Claude\nmeu')
})

test('alterações por guardar pedem confirmação antes de mudar de projeto', async ({ page, app }) => {
  const { explorer, editor, code } = await openProject(page, app)
  await explorer.getByRole('button', { name: 'LEIAME.md' }).click()
  await code.press('Control+End')
  await page.keyboard.type('meu')
  await explorer.getByRole('button', { name: 'Tarefas' }).click()

  // Outra tarefa do mesmo projeto mantém os ficheiros abertos.
  await explorer.getByRole('button', { name: 'DEV-1' }).click()
  await expect(editor.getByLabel('por guardar')).toBeVisible()

  const messages: string[] = []
  let accept = false
  page.on('dialog', (dialog) => {
    messages.push(dialog.message())
    void (accept ? dialog.accept() : dialog.dismiss())
  })
  await explorer.getByRole('button', { name: 'DEV-4' }).click()
  await expect(page.getByTestId('current-task')).toContainText('DEV-1')
  accept = true
  await explorer.getByRole('button', { name: 'DEV-4' }).click()
  await expect(page.getByTestId('current-task')).toContainText('DEV-4 em outro')
  await expect(editor.getByRole('tab')).toHaveCount(0)
  expect(messages).toHaveLength(2)
  expect(messages[0]).toContain('LEIAME.md')
})

test('procura ficheiros por nome e texto no projeto', async ({ page, app }) => {
  const { explorer, editor, code } = await openProject(page, app)
  await page.keyboard.press('Control+p')
  await page.keyboard.type('contas')
  await expect(page.getByRole('option').first()).toHaveText('src/contas.py')
  await page.keyboard.press('Enter')
  await expect(code).toBeFocused()

  await page.keyboard.press('Control+Shift+F')
  await expect(explorer.getByRole('searchbox')).toBeFocused()
  await page.keyboard.type('RETURN')
  await page.keyboard.press('Enter')
  await explorer.getByRole('region', { name: 'src/contas.py' }).getByRole('button').click()
  await expect(editor.locator('.cm-activeLine')).toContainText('return a + b')
  await expect(editor.getByRole('tab', { name: 'contas.py' })).toHaveCount(1)
})

test('mostra as diferenças e quem alterou cada linha', async ({ page, app, fakes }) => {
  const { explorer, editor } = await openProject(page, app)
  const file = join(fakes.state.root, 'projeto', 'src', 'contas.py')
  await explorer.getByRole('button', { name: 'Alterações' }).click()
  await expect(explorer.getByText('Sem alterações.')).toBeVisible()
  writeFileSync(file, 'def soma(a, b):\n    return b + a\n')
  await explorer.getByRole('button', { name: 'contas.py' }).click({ timeout: 8000 })

  const diff = page.getByRole('tabpanel', { name: 'src/contas.py' })
  await expect(diff.locator('.cm-deletedChunk')).toContainText('return a + b')
  await expect(diff.locator('.cm-changedLine')).toContainText('return b + a')
  await expect(diff.locator('.cm-changedLine')).toHaveCSS('background-color', 'rgba(156, 224, 219, 0.12)')

  await diff.getByRole('button', { name: 'Abrir ficheiro' }).click()
  await editor.getByRole('button', { name: 'Blame' }).click()
  const blame = editor.locator('.cm-blame')
  await expect(blame).toContainText('Autora')
  await expect(blame).toContainText('Por guardar em commit')
  await expect(blame.getByTitle('Somar dois números')).toBeVisible()
})

test('assinala erros, sugere e vai à definição em Python', async ({ page, app, fakes }) => {
  writeFileSync(join(fakes.state.root, 'projeto', 'usa.py'), 'from src.contas import soma\n\nsoma(1, 2).nada\n')
  const { explorer, editor, code } = await openProject(page, app)
  await explorer.getByRole('button', { name: 'usa.py' }).click()
  const wrong = editor.locator('.cm-lintRange-error')
  await expect(wrong).toHaveText('nada', { timeout: 20_000 })
  await expect(wrong).toHaveCSS('background-image', 'none')
  await wrong.hover()
  await expect(page.locator('.cm-tooltip-lint')).toContainText('nada')

  await code.press('Control+End')
  await page.keyboard.type('so')
  await expect(page.getByRole('option', { name: 'soma' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.type('ma')
  await page.keyboard.press('F12')
  await expect(editor.getByRole('tab', { name: 'contas.py' })).toHaveAttribute('aria-selected', 'true')
  await expect(editor.locator('.cm-activeLine:visible')).toContainText('def soma')
})

test('corre os testes do projeto e abre a linha que falhou', async ({ page, app, fakes }) => {
  writeFileSync(join(fakes.state.root, 'projeto', 'test_x.py'), 'def test_bem():\n    pass\n\ndef test_mal():\n    assert 1 == 2\n')
  const { explorer, editor } = await openProject(page, app)
  const tests = area(page, 'Painel')
  await expect(tests).toContainText('base de dados de desenvolvimento')
  await expect(tests.getByRole('button', { name: 'Ficheiro aberto' })).toBeDisabled()
  await tests.getByRole('button', { name: 'Correr todos' }).click()
  await expect(tests.getByRole('status')).toHaveText('Há testes a falhar.', { timeout: 20_000 })
  await expect(tests).toContainText('1 falhou')
  await expect(tests).toContainText('1 passou')

  await tests.locator('summary', { hasText: 'test_x.py::test_mal' }).click()
  await tests.getByRole('button', { name: 'Abrir test_x.py, linha 5' }).click()
  await expect(editor.locator('.cm-activeLine')).toContainText('assert 1 == 2')
  await expect(tests.getByRole('button', { name: 'Ficheiro aberto' })).toBeEnabled()

  await explorer.getByRole('button', { name: 'Tarefas' }).click()
  await explorer.getByRole('button', { name: 'DEV-4' }).click()
  await expect(tests).toContainText('não tem um ambiente Python')
})

test('explora e consulta uma base de dados, com PROD só de leitura', async ({ page, app, fakes, problems }) => {
  test.setTimeout(60_000)
  const postgres = await startPostgres()
  try {
    await postgres.sql("CREATE TABLE pessoas (id int PRIMARY KEY, nome text); INSERT INTO pessoas VALUES (1, 'Ana'), (2, NULL)")
    await openProject(page, app)
    const panel = area(page, 'Painel')
    await panel.getByRole('button', { name: 'Base de dados' }).click()
    await expect(panel).toContainText('Set-DatabaseConnection.ps1 -Project app -Name local')
    const entry = { project: 'app', ...postgres.connection }
    writeFileSync(join(fakes.state.root, 'databases.json'), JSON.stringify([{ ...entry, name: 'local', environment: 'DEV' }, { ...entry, name: 'real', environment: 'PROD' }]))
    await panel.getByRole('button', { name: 'Atualizar' }).click()

    await panel.getByRole('button', { name: 'Ver tabelas' }).click()
    await panel.getByText('pessoas').click()
    await expect(panel).toContainText('id integer, chave')
    await panel.getByRole('button', { name: 'Consultar' }).click()
    const sql = panel.getByRole('textbox', { name: 'SQL' })
    await expect(sql).toContainText('SELECT * FROM "public"."pessoas" LIMIT 100;')
    await expect(panel.getByRole('table')).toHaveCount(0)
    await page.keyboard.press('Control+Enter')
    await expect(panel.getByRole('row')).toHaveText(['idnome', '1Ana', '2NULL'])
    await expect(panel.getByRole('status')).toContainText('2 linhas')

    const replace = async (text: string) => {
      await sql.press('Control+a')
      // Ao escrever por cima da seleção, o Edge tenta copiar-lhe o estilo e a CSP bloqueia-o.
      await page.keyboard.press('Delete')
      await page.keyboard.type(text)
      await page.keyboard.press('Escape')
      await page.keyboard.press('Control+Enter')
    }
    await replace('DELETE FROM pessoas')
    await expect(panel.getByRole('alert')).toContainText('Em só leitura')
    const questions: string[] = []
    let accept = false
    page.on('dialog', (dialog) => (questions.push(dialog.message()), accept ? dialog.accept() : dialog.dismiss()))
    await panel.getByLabel('Permitir alterações').check()
    await sql.press('Control+Enter')
    await expect.poll(() => questions.length).toBe(1)
    expect(questions[0]).toContain('DELETE FROM pessoas')
    expect(await postgres.sql('SELECT count(*)::int FROM pessoas')).toEqual([[2]])
    accept = true
    await sql.press('Control+Enter')
    await expect(panel.getByRole('status')).toContainText('2 linhas alteradas')
    expect(await postgres.sql('SELECT count(*)::int FROM pessoas')).toEqual([[0]])

    await panel.getByLabel('Ligação').selectOption('real')
    await expect(panel.getByText('PROD', { exact: true })).toBeVisible()
    await expect(panel.getByLabel('Permitir alterações')).toHaveCount(0)
    await replace('SELECT pg_sleep(20)')
    await panel.getByRole('button', { name: 'Cancelar' }).click()
    await expect(panel.getByRole('alert')).toHaveText('Consulta cancelada.')
    expect(problems.splice(0).filter((text) => !text.includes('422'))).toEqual([])
  } finally {
    postgres.stop()
  }
})

test('o Claude vê o editor, abre ficheiros e pede autorização', async ({ page, app, fakes }) => {
  const entry = { host: '127.0.0.1', port: 1, database: 'dados', user: 'u', project: 'app' }
  writeFileSync(join(fakes.state.root, 'databases.json'), JSON.stringify([{ ...entry, name: 'real', environment: 'PROD' }]))
  writeFileSync(join(fakes.state.root, 'projeto', 'test_x.py'), 'def test_bem():\n    pass\n')
  const { explorer, editor, code } = await openProject(page, app)
  const claude = area(page, 'Claude')
  const screen = claude.locator('.xterm-rows')
  await claude.getByRole('button', { name: 'Começar conversa' }).click()
  await expect(screen).toContainText('pronto em projeto')
  const say = async (text: string) => {
    await claude.locator('.xterm-helper-textarea').focus()
    await page.keyboard.type(text)
    await page.keyboard.press('Enter')
  }

  await explorer.getByRole('button', { name: 'LEIAME.md' }).click()
  await expect(editor.locator('.cm-activeLine')).toContainText('# Projeto')
  await code.press('Control+a')
  await expect(async () => {
    await say('mcp context')
    await expect(screen).toContainText('Ficheiro ativo: LEIAME.md', { timeout: 1000 })
  }).toPass()
  await expect(screen).toContainText('# Projeto')

  await say('mcp editor_open {"path":"src/contas.py","line":2}')
  await expect(editor.getByRole('tab', { name: 'contas.py' })).toHaveAttribute('aria-selected', 'true')
  await expect(editor.locator('.cm-activeLine:visible')).toContainText('return a + b')

  const dialog = page.getByRole('dialog')
  await say('mcp db_query {"connection":"real","sql":"SELECT 1"}')
  await expect(dialog).toContainText('Consultar em real (PROD)')
  await expect(dialog).toContainText('SELECT 1')
  await expect(dialog.getByRole('button', { name: 'Recusar' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(screen).toContainText('recusou o pedido')

  await say('mcp tests_run {"target":"all"}')
  await expect(dialog).toContainText('Todos os testes do projeto')
  await dialog.getByRole('button', { name: 'Permitir' }).click()
  await expect(area(page, 'Painel').getByRole('status')).toHaveText('Todos os testes passaram.', { timeout: 20_000 })
})

test('usa a base de dados de um projeto sem abrir uma tarefa dele', async ({ page, app, fakes }) => {
  const postgres = await startPostgres()
  try {
    writeFileSync(join(fakes.state.root, 'databases.json'), JSON.stringify([{ project: 'outro', name: 'local', environment: 'DEV', ...postgres.connection }]))
    await open(page, app)
    const panel = area(page, 'Painel')
    const project = panel.getByLabel('Projeto')
    await panel.getByRole('button', { name: 'Base de dados' }).click()
    // Sem tarefa, começa no projeto que tem ligações.
    await expect(project).toHaveValue('outro')
    await expect(project.locator('option')).toHaveText(['app (sem ligações)', 'outro (1 ligação)'])

    await area(page, 'Explorador').getByRole('button', { name: 'DEV-3' }).click()
    await expect(project).toHaveValue('app')
    await expect(panel).toContainText('O projeto app não tem ligações')
    await project.selectOption('outro')
    await panel.getByRole('textbox', { name: 'SQL' }).click()
    await page.keyboard.type('SELECT 42 AS resposta')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Control+Enter')
    await expect(panel.getByRole('row')).toHaveText(['resposta', '42'])
    await expect(page.getByTestId('current-task')).toHaveText('DEV-3 em app')
  } finally {
    postgres.stop()
  }
})
