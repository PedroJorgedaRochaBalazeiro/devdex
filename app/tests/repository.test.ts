import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { run, type Run } from '../server/process.ts'
import { countChecks, readGitState, readPullRequest, readRepositoryState } from '../server/repository.ts'

let dir: string
let repo: string
const git = (...args: string[]): string => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' })
const commit = (message: string): string => git('commit', '-q', '--allow-empty', '-m', message)

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'devdex-'))
  repo = join(dir, 'repo')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(dir, 'origin.git')])
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  for (const [name, value] of Object.entries({ 'user.name': 't', 'user.email': 't@example.com', 'commit.gpgsign': 'false', 'core.hooksPath': '/dev/null' })) git('config', name, value)
  git('remote', 'add', 'origin', join(dir, 'origin.git'))
  commit('inicio')
  git('push', '-q', 'origin', 'main')
  git('switch', '-q', '-c', 'feature/DEV-1-um')
  commit('a')
  git('push', '-q', '-u', 'origin', 'feature/DEV-1-um')
  commit('b')
  git('switch', '-q', '-c', 'feature/DEV-3-remota', 'main')
  git('push', '-q', 'origin', 'feature/DEV-3-remota')
  git('switch', '-q', 'feature/DEV-1-um')
  git('branch', '-q', '-D', 'feature/DEV-3-remota')
  git('branch', '-q', 'feature/DEV-12-outra', 'main')
  writeFileSync(join(repo, 'ação nova.txt'), 'x')
})
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

test('mostra a branch ativa, as alterações e a diferença para o GitHub', async () => {
  expect(await readGitState(run, repo, 'DEV-1')).toEqual({
    currentBranch: 'feature/DEV-1-um',
    changedFiles: 1,
    branch: { name: 'feature/DEV-1-um', local: true, ahead: 1, behind: 0 },
  })
})

test('distingue branch por enviar, só no GitHub e inexistente', async () => {
  const branch = async (key: string) => (await readGitState(run, repo, key)).branch

  expect(await branch('DEV-12')).toEqual({ name: 'feature/DEV-12-outra', local: true, ahead: null, behind: null })
  expect(await branch('DEV-3')).toEqual({ name: 'feature/DEV-3-remota', local: false, ahead: null, behind: null })
  expect(await branch('DEV-99')).toBeNull()
})

const pr = (number: number, headRefName: string, state = 'MERGED', isDraft = false) => ({ number, title: `PR ${number}`, url: `https://exemplo/${number}`, state, isDraft, headRefName })
const fakeGh = (list: unknown[], checks: unknown = null): Run => async (_file, args) =>
  JSON.stringify(args[1] === 'list' ? list : { statusCheckRollup: checks })

test('escolhe o PR aberto e, sem ele, o mais recente da tarefa', async () => {
  const merged = [pr(3, 'feature/DEV-1-a'), pr(7, 'feature/DEV-1-b'), pr(9, 'feature/DEV-12-c')]

  expect(await readPullRequest(fakeGh(merged), 'gh', repo, 'DEV-1')).toMatchObject({ number: 7, state: 'merged' })
  expect(await readPullRequest(fakeGh([...merged, pr(5, 'feature/DEV-1-d', 'OPEN', true)]), 'gh', repo, 'DEV-1')).toMatchObject({ number: 5, state: 'draft' })
  expect(await readPullRequest(fakeGh(merged), 'gh', repo, 'DEV-4')).toBeNull()
})

test('conta as verificações dos dois formatos do GitHub', () => {
  expect(
    countChecks([
      { status: 'COMPLETED', conclusion: 'SUCCESS' },
      { status: 'COMPLETED', conclusion: 'SKIPPED' },
      { status: 'COMPLETED', conclusion: 'TIMED_OUT' },
      { status: 'IN_PROGRESS', conclusion: '' },
      { state: 'SUCCESS' },
      { state: 'ERROR' },
    ]),
  ).toEqual({ passing: 3, failing: 2, pending: 1 })
})

test('uma falha do GitHub não esconde o Git nem mostra detalhes', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const partial: Run = (file, args, options) => (file === 'gh' ? Promise.reject(new Error('token abc')) : run(file, args, options))

  const state = await readRepositoryState(partial, 'gh', repo, 'DEV-1')

  expect(state.git.ok).toBe(true)
  expect(state.pullRequest).toEqual({ ok: false, error: 'Não consegui ler o PR no GitHub. Confirma a rede e a sessão do gh.' })
})
