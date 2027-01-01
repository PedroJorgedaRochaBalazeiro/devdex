import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { PythonSupport } from '../server/python.ts'

// Ambiente só para os testes do DevDex: python -m venv .venv e pip install pytest.
const PYTHON = join(import.meta.dirname, '..', '.venv', 'Scripts', 'python.exe')
if (!existsSync(PYTHON)) throw new Error('Falta o ambiente app/.venv com o pytest. Vê o CLAUDE.md.')

const WAIT = { timeout: 20_000, interval: 50 }
let dir: string
let root: string
let python: PythonSupport
const write = (path: string, content: string) => writeFileSync(join(root, path), content)

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'devdex-'))
  root = join(dir, 'projeto')
  mkdirSync(join(root, 'tests'), { recursive: true })
  execFileSync('git', ['init', '-q', root])
  write('contas.py', 'def soma(a: int, b: int) -> int:\n    """Soma dois números."""\n    return a + b\n')
  write('.env', 'X=1')
  write('tests/test_contas.py', [
    'import os, sys, time', 'import pytest', '', 'def test_bem():', '    assert "JIRA_READ_TOKEN" not in os.environ', '',
    'def test_mal():', '    valor = 1', '    assert valor == 2, "não é 2"', '', '@pytest.mark.skip', 'def test_saltado(): ...', '',
  ].join('\n'))
  write('tests/test_lento.py', 'import time\n\ndef test_lento():\n    time.sleep(60)\n')
  python = new PythonSupport(() => PYTHON)
})
afterAll(async () => {
  await python.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

const USE = 'from contas import soma\n\nsoma("1", 2)\nso\n'

test('assinala erros no texto do editor e acompanha o disco', async () => {
  write('usa.py', '')
  const language = python.language(root)
  const problems = await language.problems('usa.py', USE)
  expect(problems.map(({ start, severity }) => [start.line, severity])).toContainEqual([2, 'error'])
  expect(problems.find(({ start }) => start.line === 2)!.message).toContain('int')

  expect(await language.problems('usa.py', 'from contas import soma\nsoma(1, 2)\n')).toEqual([])
  write('contas.py', 'def soma(a: int) -> int:\n    return a\n')
  await vi.waitFor(async () => expect(await language.problems('usa.py', 'from contas import soma\nsoma(1, 2)\n')).toHaveLength(1), WAIT)
  write('contas.py', 'def soma(a: int, b: int) -> int:\n    """Soma dois números."""\n    return a + b\n')
  await vi.waitFor(async () => expect(await language.problems('usa.py', 'from contas import soma\nsoma(1, 2)\n')).toEqual([]), WAIT)
}, 60_000)

test('sugere, explica e encontra a definição só dentro do projeto', async () => {
  const language = python.language(root)
  const { batch, items } = await language.complete('usa.py', USE, { line: 3, character: 2 })
  const index = items.findIndex(({ label }) => label === 'soma')
  expect(await language.describe(batch, index)).toContain('Soma dois números.')
  expect(await language.describe(batch - 1, index)).toBeNull()

  const on = { line: 2, character: 1 }
  expect(await language.hover('usa.py', USE, on)).toContain('soma')
  expect(await language.definition('usa.py', USE, on)).toEqual({ found: 'inside', path: 'contas.py', line: 1 })
  expect(await language.definition('usa.py', 'import os\nos.getcwd()\n', { line: 1, character: 5 })).toEqual({ found: 'outside' })
  expect(await language.definition('usa.py', '\n', { line: 0, character: 0 })).toEqual({ found: 'none' })
  await expect(language.problems('../fora.py', '')).rejects.toThrow('protegido')
}, 60_000)

const finished = () => vi.waitFor(() => {
  const state = python.testState(root)
  expect(state.status).toBe('finished')
  return state
}, WAIT)

test('corre o pytest e diz onde falhou', async () => {
  vi.stubEnv('JIRA_READ_TOKEN', 'segredo')
  await python.startTests(root, { target: 'file', path: 'tests/test_contas.py' })
  vi.unstubAllEnvs()
  await expect(python.startTests(root, { target: 'all' })).rejects.toThrow('Já há testes a correr')
  const { results, total, summary, output } = await finished()

  expect({ total, summary }).toEqual({ total: 3, summary: 'Há testes a falhar.' })
  expect(results.map(({ id, outcome }) => `${id.split('::')[1]} ${outcome}`)).toEqual(['test_bem passed', 'test_mal failed', 'test_saltado skipped'])
  expect(results[1]).toMatchObject({ path: 'tests/test_contas.py', line: 9, message: expect.stringContaining('não é 2') })
  expect(output).toContain('1 failed')

  await python.startTests(root, { target: 'failed' })
  expect((await finished()).results.map(({ id }) => id)).toEqual(['tests/test_contas.py::test_mal'])
}, 60_000)

test('mostra erros de importação e recusa ficheiros protegidos', async () => {
  write('tests/test_partido.py', 'import nao_existe\n')
  await python.startTests(root, { target: 'file', path: 'tests/test_partido.py' })
  const { results } = await finished()
  rmSync(join(root, 'tests', 'test_partido.py'))
  expect(results).toMatchObject([{ outcome: 'error', path: 'tests/test_partido.py', message: expect.stringContaining('nao_existe') }])
  await expect(python.startTests(root, { target: 'file', path: '../x.py' })).rejects.toThrow('protegido')
}, 30_000)

test('parar termina os testes', async () => {
  await python.startTests(root, { target: 'file', path: 'tests/test_lento.py' })
  await vi.waitFor(() => expect(python.testState(root).total).toBe(1), WAIT)
  await python.stopTests(root)
  expect(python.testState(root)).toMatchObject({ status: 'finished', summary: 'Testes parados.' })
}, 30_000)
