export const COLUMN_IDS = ['tasks', 'editor', 'assistant'] as const
export const ROW_IDS = ['main', 'panel'] as const

/** Tamanhos em percentagem, por identificador de painel. */
export interface Layout {
  columns: Record<(typeof COLUMN_IDS)[number], number>
  rows: Record<(typeof ROW_IDS)[number], number>
}

export const DEFAULT_LAYOUT: Layout = {
  columns: { tasks: 20, editor: 50, assistant: 30 },
  rows: { main: 72, panel: 28 },
}

/** Pedidos da interface ao servidor. */
export interface RpcMethods {
  'layout.get': { params: null; data: Layout }
  'layout.set': { params: Layout; data: null }
}

export type RpcMethod = keyof RpcMethods
export type RpcResult<T> = { ok: true; data: T } | { ok: false; error: string }
