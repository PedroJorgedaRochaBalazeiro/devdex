import type { ReactNode } from 'react'
import type { EditorSelection } from '../shared/rpc.ts'
import { DiffTab } from './DiffTab.tsx'
import { FileTab } from './FileTab.tsx'
import { TASK_TAB, type Tab } from './tabs.ts'

interface Props {
  tabs: Tab[]
  active: string
  dirty: ReadonlySet<string>
  onSelect: (id: string) => void
  onClose: (id: string) => void
  onDirty: (id: string, dirty: boolean) => void
  onSelection: (id: string, selection: EditorSelection) => void
  onOpenFile: (repository: string, path: string, line?: number) => void
  /** Conteúdo do primeiro separador, que nunca se fecha. */
  children: ReactNode
}

export function EditorTabs({ tabs, active, dirty, onSelect, onClose, onDirty, onSelection, onOpenFile, children }: Props) {
  return (
    <>
      {tabs.length > 0 && (
        <div className="tabs" role="tablist" aria-label="Separadores">
          <div className="tab" data-active={active === TASK_TAB}>
            <button type="button" role="tab" aria-selected={active === TASK_TAB} onClick={() => onSelect(TASK_TAB)}>
              Tarefa
            </button>
          </div>
          {tabs.map(({ id, kind, path }) => {
            const name = path.split('/').at(-1)
            return (
              <div key={id} className="tab" data-active={id === active} onAuxClick={(event) => event.button === 1 && onClose(id)}>
                <button type="button" role="tab" aria-selected={id === active} title={path} onClick={() => onSelect(id)}>
                  {kind === 'diff' ? `± ${name}` : name}
                  {dirty.has(id) && <span aria-label="por guardar"> ●</span>}
                </button>
                <button type="button" className="tab-close" aria-label={`Fechar ${name}`} onClick={() => onClose(id)}>
                  ×
                </button>
              </div>
            )
          })}
        </div>
      )}
      <div className="tab-panel" hidden={active !== TASK_TAB}>
        {children}
      </div>
      {/* Ficam montados: mudar de separador não perde alterações nem a posição. */}
      {tabs.map((tab) => (
        <div key={tab.id} className="tab-panel" role="tabpanel" aria-label={tab.path} hidden={tab.id !== active}>
          {tab.kind === 'file' ? (
            <FileTab
              repository={tab.repository}
              path={tab.path}
              target={tab.target}
              active={tab.id === active}
              onDirty={(value) => onDirty(tab.id, value)}
              onSelection={(selection) => onSelection(tab.id, selection)}
              onOpenFile={(path, line) => onOpenFile(tab.repository, path, line)}
            />
          ) : (
            <DiffTab
              repository={tab.repository}
              path={tab.path}
              scope={tab.scope}
              active={tab.id === active}
              onOpenFile={() => onOpenFile(tab.repository, tab.path)}
            />
          )}
        </div>
      ))}
    </>
  )
}
