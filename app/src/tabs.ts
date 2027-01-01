import type { ChangeScope } from '../shared/rpc.ts'

export const TASK_TAB = 'task'

interface Base {
  id: string
  repository: string
  path: string
}
export type Tab = (Base & { kind: 'file'; target: { line: number } | null }) | (Base & { kind: 'diff'; scope: ChangeScope })

export const fileTab = (repository: string, path: string, line?: number): Tab => ({
  kind: 'file',
  id: `file:${repository}:${path}`,
  repository,
  path,
  target: line === undefined ? null : { line },
})

export const diffTab = (repository: string, path: string, scope: ChangeScope): Tab => ({
  kind: 'diff',
  id: `diff:${scope}:${repository}:${path}`,
  repository,
  path,
  scope,
})
