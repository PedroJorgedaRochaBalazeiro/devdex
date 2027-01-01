import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Group, Panel, Separator } from 'react-resizable-panels'
import type { EditorSelection, Layout } from '../shared/rpc.ts'
import { ApprovalDialog } from './ApprovalDialog.tsx'
import { AREAS, areaElementId, focusArea, type Area } from './areas.ts'
import { Changes, FileTree, Search, SEARCH_INPUT } from './Explorer.tsx'
import { DatabasePanel } from './DatabasePanel.tsx'
import { EditorTabs } from './EditorTabs.tsx'
import { ConversationView } from './ConversationView.tsx'
import { Palette } from './Palette.tsx'
import { rpc } from './rpc.ts'
import { diffTab, fileTab, TASK_TAB, type Tab } from './tabs.ts'
import { isPython } from './pythonEditor.ts'
import { TaskList } from './TaskList.tsx'
import { TaskView } from './TaskView.tsx'
import { TestsPanel } from './TestsPanel.tsx'
import { useAssistant } from './useAssistant.ts'
import { useLoad } from './useLoad.ts'

const SAVE_DELAY = 200
const EDITOR_DELAY = 150

const loadTasks = () => rpc('tasks.list', null)
const loadRunning = () => rpc('conversation.running', null)

const VIEWS = { tasks: 'Tarefas', files: 'Ficheiros', changes: 'Alterações', search: 'Pesquisa' } as const
type View = keyof typeof VIEWS

const PANELS = { tests: 'Testes', database: 'Base de dados' } as const
type PanelView = keyof typeof PANELS

const baseName = (path: string): string => path.split('/').at(-1)!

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
  // Uma tarefa entretanto concluída sai da lista e deixa de ser a atual.
  const shown = tasks.result?.ok && !current ? null : selected
  const repository = current?.repository ?? null
  const [view, setView] = useState<View>('tasks')
  const [panel, setPanel] = useState<PanelView>('tests')
  const [tabs, setTabs] = useState<Tab[]>([])
  const [activeTab, setActiveTab] = useState(TASK_TAB)
  const [dirty, setDirty] = useState<ReadonlySet<string>>(new Set())
  const activePath = tabs.find(({ id }) => id === activeTab)?.path
  const layout = useRef(initialLayout)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      // Ctrl+Alt é o AltGr dos teclados portugueses: não é um atalho.
      if (!event.ctrlKey || event.altKey || event.metaKey) return
      const key = event.key.toLowerCase()
      if (event.shiftKey) {
        if (key !== 'f') return
        event.preventDefault()
        event.stopPropagation()
        setView('search')
        document.getElementById(SEARCH_INPUT)?.focus()
        return
      }
      // Quem guarda é o separador ativo; aqui só se evita a caixa de guardar página do Edge.
      if (key === 's') event.preventDefault()
      const area = Object.values(AREAS).find(({ digit }) => digit && event.code === `Digit${digit}`)
      if (area) {
        event.preventDefault()
        event.stopPropagation()
        document.querySelector('dialog')?.close()
        focusArea(area.id)
      } else if (key === 'p') {
        event.preventDefault()
        event.stopPropagation()
        setPaletteOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [])

  useEffect(() => {
    if (dirty.size === 0) return
    const warn = (event: BeforeUnloadEvent): void => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const markDirty = useCallback((id: string, value: boolean) => {
    setDirty((previous) => {
      if (previous.has(id) === value) return previous
      const next = new Set(previous)
      if (value) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const openTab = useCallback((tab: Tab) => {
    setTabs((previous) => (previous.some(({ id }) => id === tab.id) ? previous.map((old) => (old.id === tab.id ? tab : old)) : [...previous, tab]))
    setActiveTab(tab.id)
  }, [])
  const openFile = useCallback((path: string, line?: number) => repository && openTab(fileTab(repository, path, line)), [repository, openTab])

  // O Claude fica a saber que ficheiro e que linhas o utilizador tem à frente.
  const selections = useRef(new Map<string, EditorSelection>())
  const editorTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const publish = useRef(() => undefined as void)
  publish.current = () =>
    void rpc('editor.set', {
      repository,
      active: activePath ?? null,
      selection: selections.current.get(activeTab) ?? null,
      open: [...new Set(tabs.map(({ path }) => path))],
      unsaved: tabs.filter(({ id }) => dirty.has(id)).map(({ path }) => path),
    })
  const publishSoon = useCallback(() => {
    clearTimeout(editorTimer.current)
    editorTimer.current = setTimeout(() => publish.current(), EDITOR_DELAY)
  }, [])
  useEffect(publishSoon, [repository, tabs, activeTab, dirty, publishSoon])
  const onSelection = useCallback(
    (id: string, selection: EditorSelection) => {
      selections.current.set(id, selection)
      publishSoon()
    },
    [publishSoon],
  )
  const { approval, answer } = useAssistant((target) => target.repository === repository && openFile(target.path, target.line ?? undefined))

  function closeTab(id: string): void {
    const index = tabs.findIndex((tab) => tab.id === id)
    if (dirty.has(id) && !confirm(`Fechar ${baseName(tabs[index]!.path)} sem guardar as alterações?`)) return
    if (id === activeTab) setActiveTab((tabs[index + 1] ?? tabs[index - 1])?.id ?? TASK_TAB)
    setTabs(tabs.filter((tab) => tab.id !== id))
  }

  async function select(key: string): Promise<void> {
    const next = tasks.result?.ok ? (tasks.result.data.find((task) => task.key === key)?.repository ?? null) : null
    // Os ficheiros abertos só fazem sentido no projeto a que pertencem.
    const leaving = tabs.filter((tab) => tab.repository !== next)
    const unsaved = leaving.filter(({ id }) => dirty.has(id)).map(({ path }) => baseName(path))
    if (unsaved.length && !confirm(`Mudar de projeto sem guardar as alterações?\n\n${unsaved.join('\n')}`)) return
    setTabs(tabs.filter((tab) => tab.repository === next))
    setActiveTab(TASK_TAB)
    setSelected(key)
    const result = await rpc('selection.set', { key })
    setError(result.ok ? null : result.error)
  }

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
        {shown ? (
          <span data-testid="current-task">
            {shown}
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
                  <div className="views" role="group" aria-label="Vistas">
                    {Object.entries(VIEWS).map(([id, title]) => (
                      <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id as View)}>
                        {title}
                      </button>
                    ))}
                  </div>
                  {view === 'tasks' ? (
                    <TaskList
                      result={tasks.result}
                      running={running.result?.ok ? running.result.data : []}
                      selected={selected}
                      onSelect={(key) => void select(key)}
                    />
                  ) : !repository ? (
                    <p className="notice muted">Escolhe uma tarefa com um repositório local para veres os ficheiros.</p>
                  ) : view === 'files' ? (
                    <FileTree key={repository} repository={repository} onOpen={openFile} />
                  ) : view === 'changes' ? (
                    <Changes key={repository} repository={repository} onOpen={(path, scope) => openTab(diffTab(repository, path, scope))} />
                  ) : (
                    <Search key={repository} repository={repository} onOpen={openFile} />
                  )}
                </AreaView>
              </Panel>
              <Separator className="separator" aria-label="Largura do explorador" />
              <Panel id="editor" minSize={260}>
                <AreaView area={AREAS.editor}>
                  <EditorTabs
                    tabs={tabs}
                    active={activeTab}
                    dirty={dirty}
                    onSelect={setActiveTab}
                    onClose={closeTab}
                    onDirty={markDirty}
                    onSelection={onSelection}
                    onOpenFile={(project, path, line) => openTab(fileTab(project, path, line))}
                  >
                    {shown ? (
                      <TaskView key={shown} taskKey={shown} round={round} />
                    ) : (
                      <p className="notice muted">Escolhe uma tarefa para a veres aqui.</p>
                    )}
                  </EditorTabs>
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
            <AreaView area={AREAS.panel}>
              <div className="views" role="group" aria-label="Painéis">
                {Object.entries(PANELS).map(([id, title]) => (
                  <button key={id} type="button" aria-pressed={panel === id} onClick={() => setPanel(id as PanelView)}>
                    {title}
                  </button>
                ))}
              </div>
              {repository ? (
                <>
                  <div className="tab-panel" hidden={panel !== 'tests'}>
                    <TestsPanel
                      key={repository}
                      repository={repository}
                      activeFile={activePath && isPython(activePath) ? activePath : null}
                      onOpen={openFile}
                    />
                  </div>
                  <div className="tab-panel" hidden={panel !== 'database'}>
                    <DatabasePanel key={repository} repository={repository} />
                  </div>
                </>
              ) : (
                <p className="notice muted">Escolhe uma tarefa com um repositório local para usares os testes e as bases de dados dele.</p>
              )}
            </AreaView>
          </Panel>
        </Group>
      </main>
      <footer className="statusbar" role="status" data-error={error !== null}>
        {error ?? 'Ligado'}
      </footer>
      {approval && <ApprovalDialog key={approval.id} approval={approval} onAnswer={(allow) => void answer(approval.id, allow)} />}
      {paletteOpen && <Palette repository={repository} onOpenFile={openFile} onClose={() => setPaletteOpen(false)} />}
    </div>
  )
}
