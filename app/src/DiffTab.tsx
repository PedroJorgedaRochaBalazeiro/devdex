import { unifiedMergeView } from '@codemirror/merge'
import { EditorState } from '@codemirror/state'
import { EditorView, lineNumbers } from '@codemirror/view'
import { useCallback, useEffect, useRef } from 'react'
import type { ChangeScope } from '../shared/rpc.ts'
import { appearance, languageFor } from './codeMirror.ts'
import { rpc } from './rpc.ts'
import { useLoad } from './useLoad.ts'
import { usePolling } from './usePolling.ts'

const POLL = 4000

function Diff({ path, before, after }: { path: string; before: string; after: string }) {
  const container = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const view = new EditorView({
      parent: container.current!,
      state: EditorState.create({
        doc: after,
        extensions: [
          lineNumbers(),
          languageFor(path),
          appearance,
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          EditorView.contentAttributes.of({ 'aria-label': `Diferenças de ${path}`, tabindex: '0' }),
          unifiedMergeView({ original: before, mergeControls: false, collapseUnchanged: { margin: 3, minSize: 6 } }),
          EditorState.phrases.of({ '$ unchanged lines': '$ linhas iguais' }),
        ],
      }),
    })
    return () => view.destroy()
  }, [path, before, after])
  return <div ref={container} className="code" />
}

interface Props {
  repository: string
  path: string
  scope: ChangeScope
  active: boolean
  onOpenFile: () => void
}

export function DiffTab({ repository, path, scope, active, onOpenFile }: Props) {
  const load = useCallback(() => rpc('changes.diff', { repository, path, scope }), [repository, path, scope])
  const { result, reload } = useLoad(load)
  usePolling(reload, POLL, active)
  useEffect(() => {
    if (active) reload()
  }, [active, reload])

  const diff = result?.ok ? result.data : null
  return (
    <>
      <div className="toolbar">
        <code className="path">{path}</code>
        <span className="muted">{scope === 'task' ? 'face à main' : 'face ao último commit'}</span>
        {diff?.after != null && (
          <button type="button" className="small" onClick={onOpenFile}>
            Abrir ficheiro
          </button>
        )}
      </div>
      {!result && <p className="notice muted">A comparar…</p>}
      {result && !result.ok && (
        <p className="notice error" role="alert">
          {result.error}
        </p>
      )}
      {diff &&
        (diff.before === diff.after ? (
          <p className="notice muted">Este ficheiro já não tem diferenças.</p>
        ) : (
          <>
            {diff.before === null && <p className="notice muted">Ficheiro novo.</p>}
            {diff.after === null && <p className="notice muted">Ficheiro apagado.</p>}
            <Diff path={path} before={diff.before ?? ''} after={diff.after ?? ''} />
          </>
        ))}
    </>
  )
}
