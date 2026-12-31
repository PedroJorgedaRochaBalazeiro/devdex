import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { parseLayout, SettingsStore } from '../server/settings.ts'
import { DEFAULT_LAYOUT, type Layout } from '../shared/rpc.ts'

const layout: Layout = { columns: { tasks: 25, editor: 45, assistant: 30 }, rows: { main: 60, panel: 40 } }
let dir: string
let path: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'devdex-'))
  path = join(dir, 'sub', 'settings.json')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('usa os tamanhos predefinidos sem ficheiro', () => {
  expect(new SettingsStore(path).layout).toEqual(DEFAULT_LAYOUT)
})

test('guarda e volta a ler, sem perder outras definições', () => {
  new SettingsStore(path).layout = layout
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), outra: 1 }))
  new SettingsStore(path).layout = layout

  expect(new SettingsStore(path).layout).toEqual(layout)
  expect(JSON.parse(readFileSync(path, 'utf8')).outra).toBe(1)
})

test('um ficheiro estragado não impede o arranque e fica guardado', () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const broken = join(dir, 'settings.json')
  writeFileSync(broken, '{"layout":')

  expect(new SettingsStore(broken).layout).toEqual(DEFAULT_LAYOUT)
  expect(readFileSync(`${broken}.bak`, 'utf8')).toBe('{"layout":')
})

test.each([
  null,
  {},
  { ...layout, rows: { main: 100 } },
  { ...layout, rows: { main: 150, panel: -50 } },
  { ...layout, rows: { main: 10, panel: 10 } },
  { ...layout, rows: { main: '60', panel: 40 } },
])('recusa tamanhos inválidos: %j', (value) => {
  expect(parseLayout(value)).toBeNull()
})
