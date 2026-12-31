export type AreaId = 'tasks' | 'editor' | 'assistant' | 'panel'

export interface Area {
  id: AreaId
  title: string
  /** Algarismo do atalho Ctrl+N. */
  digit?: string
  description: string
}

export const AREAS: Record<AreaId, Area> = {
  tasks: { id: 'tasks', title: 'Tarefas', digit: '1', description: 'As tuas tarefas do Jira, com o PR e a branch de cada uma.' },
  editor: { id: 'editor', title: 'Editor', digit: '2', description: 'Ficheiros, pesquisa e diferenças do projeto atual.' },
  assistant: { id: 'assistant', title: 'Claude', digit: '3', description: 'Uma conversa por tarefa, que continua onde ficou.' },
  panel: { id: 'panel', title: 'Painel', description: 'Terminal, testes e consola de base de dados.' },
}

export const areaElementId = (id: AreaId): string => `area-${id}`

export function focusArea(id: AreaId): void {
  document.getElementById(areaElementId(id))?.focus()
}
