import '@xterm/xterm/css/xterm.css'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { useEffect, useRef, useState } from 'react'
import { TERMINAL_CLOSED, type TerminalMessage } from '../shared/rpc.ts'
import { openTerminalSocket, rpc } from './rpc.ts'
import './cspStyles.ts'

const THEME = {
  background: '#06062e',
  foreground: '#f4f4ff',
  cursor: '#9ce0db',
  selectionBackground: '#3a3a80',
}

/** Devolve false nas teclas que ficam para o browser ou que já foram tratadas. */
function handleKey(event: KeyboardEvent, terminal: Terminal, send: (data: string) => void): boolean {
  const ctrl = event.ctrlKey && !event.altKey && !event.metaKey
  const key = event.key.toLowerCase()
  // Colar, e copiar quando há texto selecionado. Sem seleção, Ctrl+C interrompe.
  if (ctrl && key === 'v') return false
  if (ctrl && key === 'c' && terminal.hasSelection()) {
    if (event.type === 'keydown') setTimeout(() => terminal.clearSelection())
    return false
  }
  // Shift+Enter muda de linha sem enviar a mensagem.
  if (event.key === 'Enter' && event.shiftKey) {
    event.preventDefault()
    if (event.type === 'keydown') send('\x1b\r')
    return false
  }
  return true
}

export function TerminalView({ taskKey, onEnded }: { taskKey: string; onEnded: () => void }) {
  const container = useRef<HTMLDivElement>(null)
  const ended = useRef(onEnded)
  ended.current = onEnded
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    const element = container.current!
    const terminal = new Terminal({
      fontFamily: "'Cascadia Mono', Consolas, monospace",
      fontSize: 13,
      scrollback: 5000,
      theme: THEME,
      linkHandler: { activate: (_event, url) => void rpc('external.open', { url }) },
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(element)
    fit.fit()

    const socket = openTerminalSocket(taskKey, terminal.cols, terminal.rows)
    const send = (message: TerminalMessage): void => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
    }
    let disposed = false
    socket.onopen = () => {
      send({ cols: terminal.cols, rows: terminal.rows })
      terminal.focus()
    }
    socket.onmessage = ({ data }) => terminal.write(String(data))
    socket.onclose = ({ code }) => {
      if (disposed) return
      terminal.options.disableStdin = true
      if (code === TERMINAL_CLOSED.ended) ended.current()
      else setProblem(code === TERMINAL_CLOSED.replaced ? 'A conversa está aberta noutra janela.' : 'A ligação ao DevDex caiu.')
    }
    terminal.attachCustomKeyEventHandler((event) => handleKey(event, terminal, (input) => send({ input })))
    terminal.onData((input) => send({ input }))
    terminal.onResize(({ cols, rows }) => send({ cols, rows }))
    const observer = new ResizeObserver(() => fit.fit())
    observer.observe(element)
    return () => {
      disposed = true
      observer.disconnect()
      socket.close()
      terminal.dispose()
    }
  }, [taskKey])

  return (
    <>
      {problem && (
        <p className="notice error" role="alert">
          {problem}
        </p>
      )}
      <div ref={container} className="terminal" />
    </>
  )
}
