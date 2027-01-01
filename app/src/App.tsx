import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Group, Panel, Separator } from 'react-resizable-panels'
import type { Layout } from '../shared/rpc.ts'
import { AREAS, areaElementId, focusArea, type Area } from './areas.ts'
import { ConversationView } from './ConversationView.tsx'
import { Palette } from './Palette.tsx'
import { rpc } from './rpc.ts'
import { TaskList } from './TaskList.tsx'
import { TaskView } from './TaskView.tsx'
import { useLoad } from './useLoad.ts'

const SAVE_DELAY = 200

const loadTasks = () => rpc('tasks.list', null)
const loadRunning = () => rpc('conversation.running', null)

function AreaView({ area, actions, children }: { area: Area; actions?: ReactNode; children?: ReactNode }) {
  return (
    <section id={areaElementId(area.id)} className="area" tabIndex={-1} aria-labelledby={`${area.id}-title`}>
      <header>
        <h2 id={`${area.id}-title`}>{area.title}</h2>
        {actions}
        {area.digit && <kbd>Ctrl+{area.digit}</kbd>}
      </header>
      {children ?? (
        <div className="empty">
          <p>{area.description}</p>
          <p className="muted">Ainda não disponível.</p>
        </div>
      )}
    </section>
  )
}

export function App({ initialLayout, initialTask }: { initialLayout: Layout; initialTask: string | null }) {
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState(initialTask)
  const [round, setRound] = useState(0)
  const tasks = useLoad(loadTasks)
  const running = useLoad(loadRunning)
  const current = tasks.result?.ok ? tasks.result.data.find(({ key }) => key === selected) : undefined
  const layout = useRef(initialLayout)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      // Ctrl+Alt é o AltGr dos teclados portugueses: não é um atalho.
      if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return
      const area = Object.values(AREAS).find(({ digit }) => digit && event.code === `Digit${digit}`)
      if (area) {
        event.preventDefault()
        event.stopPropagation()
        document.querySelector('dialog')?.close()
        focusArea(area.id)
      } else if (event.key.toLowerCase() === 'p') {
        event.preventDefault()
        event.stopPropagation()
        setPaletteOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [])

  const select = useCallback(async (key: string) => {
    setSelected(key)
    const result = await rpc('selection.set', { key })
    setError(result.ok ? null : result.error)
  }, [])

  function refresh(): void {
    tasks.reload()
    running.reload()
    setRound((value) => value + 1)
  }

  function save(change: Partial<Layout>): void {
    layout.current = { ...layout.current, ...change }
    clearTimeout(timer.current)
    timer.current = setTimeout(async () => {
      const result = await rpc('layout.set', layout.current)
      setError(result.ok ? null : result.error)
    }, SAVE_DELAY)
  }

  return (
    <div className="app">
      <header className="topbar">
        <h1>DevDex</h1>
        {selected ? (
          <span data-testid="current-task">
            {selected}
            {current?.repository && <span className="muted"> em {current.repository}</span>}
          </span>
        ) : (
          <span className="muted">Nenhuma tarefa selecionada</span>
        )}
        <button type="button" onClick={() => setPaletteOpen(true)}>
          Procurar <kbd>Ctrl+P</kbd>
        </button>
      </header>
      <main>
        <Group
          orientation="vertical"
          defaultLayout={initialLayout.rows}
          onLayoutChanged={(rows, { isUserInteraction }) => isUserInteraction && save({ rows: rows as Layout['rows'] })}
        >
          <Panel id="main" minSize={160}>
            <Group
              defaultLayout={initialLayout.columns}
              onLayoutChanged={(columns, { isUserInteraction }) =>
                isUserInteraction && save({ columns: columns as Layout['columns'] })
              }
            >
              <Panel id="tasks" minSize={180}>
                <AreaView
                  area={AREAS.tasks}
                  actions={
                    <button type="button" className="small" onClick={refresh} disabled={tasks.loading}>
                      {tasks.loading ? 'A atualizar…' : 'Atualizar'}
                    </button>
                  }
                >
                  <TaskList
                    result={tasks.result}
                    running={running.result?.ok ? running.result.data : []}
                    selected={selected}
                    onSelect={(key) => void select(key)}
                  />
                </AreaView>
              </Panel>
              <Separator className="separator" aria-label="Largura das tarefas" />
              <Panel id="editor" minSize={260}>
                <AreaView area={AREAS.editor}>
                  {selected ? (
                    <TaskView key={selected} taskKey={selected} round={round} />
                  ) : (
                    <p className="notice muted">Escolhe uma tarefa para a veres aqui.</p>
                  )}
                </AreaView>
              </Panel>
              <Separator className="separator" aria-label="Largura do Claude" />
              <Panel id="assistant" minSize={220}>
                <AreaView area={AREAS.assistant}>
                  {current?.repository ? (
                    <ConversationView
                      key={`${current.key} ${current.repository}`}
                      taskKey={current.key}
                      repository={current.repository}
                      round={round}
                      onChange={running.reload}
                    />
                  ) : (
                    <p className="notice muted">
                      {current
                        ? 'As etiquetas desta tarefa não indicam um repositório local, por isso não há onde abrir a conversa.'
                        : 'Escolhe uma tarefa para falares com o Claude sobre ela.'}
                    </p>
                  )}
                </AreaView>
              </Panel>
            </Group>
          </Panel>
          <Separator className="separator" aria-label="Altura do painel" />
          <Panel id="panel" minSize={90}>
            <AreaView area={AREAS.panel} />
          </Panel>
        </Group>
      </main>
      <footer className="statusbar" role="status" data-error={error !== null}>
        {error ?? 'Ligado'}
      </footer>
      {paletteOpen && <Palette onClose={() => setPaletteOpen(false)} />}
    </div>
  )
}
