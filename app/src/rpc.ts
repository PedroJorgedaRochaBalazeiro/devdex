import { TERMINAL_PROTOCOL, type RpcMethod, type RpcMethods, type RpcResult } from '../shared/rpc.ts'

const TOKEN_KEY = 'devdex-token'
const NO_CONNECTION = 'Sem ligação ao DevDex. Abre-o outra vez.'

async function post<T>(path: string, body: unknown, token?: string): Promise<RpcResult<T>> {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
    })
    return (await response.json()) as RpcResult<T>
  } catch {
    return { ok: false, error: NO_CONNECTION }
  }
}

/** Troca o código de uso único do endereço pelo token, guardado só enquanto a janela existir. */
export async function startSession(): Promise<RpcResult<null>> {
  const code = new URLSearchParams(location.hash.slice(1)).get('code')
  history.replaceState(null, '', '/')
  if (!code) {
    return sessionStorage.getItem(TOKEN_KEY)
      ? { ok: true, data: null }
      : { ok: false, error: 'Sessão inválida. Abre o DevDex outra vez.' }
  }
  const result = await post<{ token: string }>('/api/session', { code })
  if (!result.ok) return result
  sessionStorage.setItem(TOKEN_KEY, result.data.token)
  return { ok: true, data: null }
}

export function rpc<M extends RpcMethod>(method: M, params: RpcMethods[M]['params']): Promise<RpcResult<RpcMethods[M]['data']>> {
  return post('/api/rpc', { method, params }, sessionStorage.getItem(TOKEN_KEY) ?? '')
}

export function openTerminalSocket(key: string, cols: number, rows: number): WebSocket {
  const query = new URLSearchParams({ key, cols: String(cols), rows: String(rows) })
  return new WebSocket(`ws://${location.host}/terminal?${query}`, [TERMINAL_PROTOCOL, sessionStorage.getItem(TOKEN_KEY) ?? ''])
}
