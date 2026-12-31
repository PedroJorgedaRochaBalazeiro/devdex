import { defineConfig } from '@playwright/test'

// Usa o Edge instalado: não descarrega nenhum browser.
export default defineConfig({
  testDir: 'e2e',
  forbidOnly: !!process.env['CI'],
  reporter: 'list',
  use: { channel: 'msedge', viewport: { width: 1280, height: 800 } },
})
