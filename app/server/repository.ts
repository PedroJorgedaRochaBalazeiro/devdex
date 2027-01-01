import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { GitState, PullRequest, RepositoryState, RpcResult } from '../shared/rpc.ts'
import { SafeError } from './errors.ts'
import type { Run } from './process.ts'

// Só leitura: sem bloquear o índice e sem correr programas definidos na configuração do repositório.
export const GIT_ENV = { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }
export const GIT_ARGS = ['-c', 'core.fsmonitor=false']

export async function readCurrentBranch(run: Run, path: string): Promise<string | null> {
  try {
    return (await run('git', [...GIT_ARGS, 'branch', '--show-current'], { cwd: path, env: GIT_ENV })).trim() || null
  } catch (error) {
    console.error('Não consegui ler a branch ativa.', error)
    throw new SafeError(500, 'Não consegui ler o Git deste projeto.')
  }
}

export async function readGitState(run: Run, path: string, key: string): Promise<GitState> {
  const git = (...args: string[]): Promise<string> => run('git', [...GIT_ARGS, ...args], { cwd: path, env: GIT_ENV })
  const [current, status, refs] = await Promise.all([
    git('branch', '--show-current'),
    git('status', '--porcelain', '-z', '--no-renames'),
    git(
      'for-each-ref',
      '--format=%(refname)%09%(upstream)%09%(upstream:track,nobracket)',
      `refs/heads/feature/${key}-*`,
      `refs/remotes/origin/feature/${key}-*`,
    ),
  ])
  const branches = refs
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [ref = '', upstream = '', track = ''] = line.split('\t')
      const local = ref.startsWith('refs/heads/')
      const count = (word: string): number => Number(new RegExp(`${word} (\\d+)`).exec(track)?.[1] ?? 0)
      const tracked = local && upstream !== '' && track !== 'gone'
      return {
        name: ref.replace(/^refs\/(heads|remotes\/origin)\//, ''),
        local,
        ahead: tracked ? count('ahead') : null,
        behind: tracked ? count('behind') : null,
      }
    })
  const currentBranch = current.trim() || null
  return {
    currentBranch,
    changedFiles: status.split('\0').filter(Boolean).length,
    // A branch ativa primeiro, depois as que existem no PC.
    branch:
      branches.find(({ local, name }) => local && name === currentBranch) ??
      branches.find(({ local }) => local) ??
      branches[0] ??
      null,
  }
}

interface GhPullRequest {
  number: number
  title: string
  url: string
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  isDraft: boolean
  headRefName: string
}
interface GhCheck {
  status?: string
  conclusion?: string
  state?: string
}

export function countChecks(checks: GhCheck[]): PullRequest['checks'] {
  const result = { passing: 0, failing: 0, pending: 0 }
  for (const check of checks) {
    // Um CheckRun tem status e conclusion; um StatusContext antigo só tem state.
    const outcome = check.state ?? (check.status === 'COMPLETED' ? check.conclusion : 'PENDING')
    if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(outcome ?? '')) result.passing++
    else if (['PENDING', 'EXPECTED'].includes(outcome ?? '')) result.pending++
    else result.failing++
  }
  return result
}

export async function readPullRequest(run: Run, gh: string, path: string, key: string): Promise<PullRequest | null> {
  const json = async <T>(...args: string[]): Promise<T> =>
    JSON.parse(await run(gh, args, { cwd: path, env: { GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } })) as T
  const all = await json<GhPullRequest[]>(
    'pr', 'list', '--state', 'all', '--limit', '100', '--json', 'number,title,url,state,isDraft,headRefName',
  )
  const mine = all.filter(({ headRefName }) => headRefName.startsWith(`feature/${key}-`))
  // Um PR aberto interessa mais do que os anteriores; entre iguais, o mais recente.
  const found = mine.find(({ state }) => state === 'OPEN') ?? mine.sort((a, b) => b.number - a.number)[0]
  if (!found) return null
  const { statusCheckRollup } = await json<{ statusCheckRollup: GhCheck[] | null }>(
    'pr', 'view', String(found.number), '--json', 'statusCheckRollup',
  )
  return {
    number: found.number,
    title: found.title,
    url: found.url,
    state: found.state === 'OPEN' ? (found.isDraft ? 'draft' : 'open') : found.state === 'MERGED' ? 'merged' : 'closed',
    checks: countChecks(statusCheckRollup ?? []),
  }
}

export function findGh(): string {
  const local = join(process.env['LOCALAPPDATA'] ?? '', 'Programs', 'gh', 'bin', 'gh.exe')
  return existsSync(local) ? local : 'gh'
}

async function settle<T>(work: Promise<T>, message: string): Promise<RpcResult<T>> {
  try {
    return { ok: true, data: await work }
  } catch (error) {
    if (error instanceof SafeError) return { ok: false, error: error.message }
    console.error(message, error)
    return { ok: false, error: message }
  }
}

export async function readRepositoryState(run: Run, gh: string, path: string, key: string): Promise<RepositoryState> {
  const [git, pullRequest] = await Promise.all([
    settle(readGitState(run, path, key), 'Não consegui ler o Git deste projeto.'),
    settle(readPullRequest(run, gh, path, key), 'Não consegui ler o PR no GitHub. Confirma a rede e a sessão do gh.'),
  ])
  return { git, pullRequest }
}
