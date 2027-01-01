import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SafeError } from './errors.ts'

export interface Config {
  site: string
  cloudId: string
  projectKey: string
  /** Projeto do Jira de cada repositório que não usa o principal. */
  projects: Record<string, string>
  projectsRoot: string
}

const PROJECT_KEY = /^[A-Z][A-Z0-9_]+$/

export function readConfig(path: string): Config {
  let raw: { jira?: Partial<Config>; projectsRoot?: unknown }
  try {
    raw = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
  } catch (error) {
    console.error('Não consegui ler a configuração.', error)
    throw new SafeError(500, 'Falta ou está ilegível o ficheiro config/devdex.local.json.')
  }
  const { site, cloudId, projectKey, projects = {} } = raw.jira ?? {}
  const { projectsRoot } = raw
  if (
    typeof site !== 'string' ||
    !/^https:\/\/[\w.-]+$/.test(site) ||
    typeof cloudId !== 'string' ||
    !/^[\w-]+$/.test(cloudId) ||
    typeof projectKey !== 'string' ||
    !PROJECT_KEY.test(projectKey) ||
    typeof projects !== 'object' ||
    projects === null ||
    !Object.values(projects).every((key) => typeof key === 'string' && PROJECT_KEY.test(key)) ||
    typeof projectsRoot !== 'string'
  ) {
    throw new SafeError(500, 'O ficheiro config/devdex.local.json está incompleto.')
  }
  return { site, cloudId, projectKey, projects, projectsRoot }
}

/** Nomes dos repositórios Git que estão diretamente dentro de projectsRoot. */
export function listRepositories(projectsRoot: string): string[] {
  try {
    return readdirSync(projectsRoot)
      .filter((name) => repositoryPath(projectsRoot, name) !== null)
      .sort((a, b) => a.localeCompare(b, 'pt'))
  } catch (error) {
    console.error('Não consegui ler a pasta dos projetos.', error)
    throw new SafeError(500, 'Não consegui ler a pasta dos projetos.')
  }
}

/** Pasta de um projeto, só se for um repositório Git diretamente dentro de projectsRoot. */
export function repositoryPath(projectsRoot: string, name: string): string | null {
  if (!/^[\w.-]+$/.test(name) || /^\.+$/.test(name)) return null
  const path = join(projectsRoot, name)
  return existsSync(join(path, '.git')) ? path : null
}
