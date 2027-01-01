import { WebSocketServer, type WebSocket } from 'ws'
import { TERMINAL_CLOSED, TERMINAL_PROTOCOL } from '../shared/rpc.ts'
import type { Conversations, TerminalSize, Viewer } from './conversations.ts'

const MAX_MESSAGE = 1024 * 1024

export const createTerminalServer = (): WebSocketServer =>
  new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE, handleProtocols: () => TERMINAL_PROTOCOL })

export function parseSize(cols: unknown, rows: unknown): TerminalSize | null {
  const valid = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 2 && Number(value) <= 500
  return valid(cols) && valid(rows) ? { cols, rows } : null
}

/** Liga um WebSocket já autenticado à conversa de uma tarefa. */
export function connectTerminal(socket: WebSocket, conversations: Conversations, key: string, size: TerminalSize): void {
  const viewer: Viewer = {
    write: (data) => socket.send(data),
    close: (reason) => socket.close(TERMINAL_CLOSED[reason]),
  }
  socket.on('error', () => socket.terminate())
  socket.on('close', () => conversations.detach(key, viewer))
  socket.on('message', (raw) => {
    try {
      const message = JSON.parse(String(raw)) as Record<string, unknown>
      const resized = parseSize(message['cols'], message['rows'])
      if (typeof message['input'] === 'string') conversations.input(key, message['input'])
      else if (resized) conversations.resize(key, resized)
      else socket.close(1008)
    } catch {
      socket.close(1008)
    }
  })
  if (!conversations.attach(key, size, viewer)) socket.close(TERMINAL_CLOSED.ended)
}
