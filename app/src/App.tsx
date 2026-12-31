import { useEffect, useRef, useState } from 'react'
import { Group, Panel, Separator } from 'react-resizable-panels'
import type { Layout } from '../shared/rpc.ts'
import { AREAS, areaElementId, focusArea, type Area } from './areas.ts'
import { Palette } from './Palette.tsx'
import { rpc } from './rpc.ts'

const SAVE_DELAY = 200

function AreaView({ area }: { area: Area }) {
  return (
    <section id={areaElementId(area.id)} className="area" tabIndex={-1} aria-labelledby={`${area.id}-title`}>
      <header>
        <h2 id={`${area.id}-title`}>{area.title}</h2>
        {area.digit && <kbd>Ctrl+{area.digit}</kbd>}
      </header>
      <div className="empty">
        <p>{area.description}</p>
        <p className="muted">Ainda não disponível.</p>
      </div>
    </section>
  )
}

export function App({ initialLayout }: { initialLayout: Layout }) {
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const layout = useRef(initialLayout)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      // Ctrl+Alt é o AltGr dos teclados portugueses: não é um atalho.
      if (!event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return
      const area = Object.values(AREAS).find(({ digit }) => digit && event.code === `Digit${digit}`)
      if (area) {
        event.preventDefault()
        document.querySelector('dialog')?.close()
        focusArea(area.id)
      } else if (event.key.toLowerCase() === 'p') {
        event.preventDefault()
        setPaletteOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [])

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
        <span className="muted">Nenhuma tarefa selecionada</span>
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
                <AreaView area={AREAS.tasks} />
              </Panel>
              <Separator className="separator" aria-label="Largura das tarefas" />
              <Panel id="editor" minSize={260}>
                <AreaView area={AREAS.editor} />
              </Panel>
              <Separator className="separator" aria-label="Largura do Claude" />
              <Panel id="assistant" minSize={220}>
                <AreaView area={AREAS.assistant} />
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
