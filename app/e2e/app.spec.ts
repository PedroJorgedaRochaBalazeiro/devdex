import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test as base, type Locator, type Page } from '@playwright/test'
import { startApp, type App } from '../server/app.ts'
import { SettingsStore } from '../server/settings.ts'

const test = base.extend<{ app: App; problems: string[] }>({
  app: async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'devdex-'))
    const app = await startApp({ distDir: 'dist', settings: new SettingsStore(join(dir, 'settings.json')) })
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
