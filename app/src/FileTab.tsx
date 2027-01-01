import { Compartment, EditorState, type Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { basicSetup } from 'codemirror'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { EditorSelection, FileContent } from '../shared/rpc.ts'
import { appearance, blameGutter, languageFor } from './codeMirror.ts'
import { isPython, pythonSupport } from './pythonEditor.ts'
import { rpc } from './rpc.ts'
import { usePolling } from './usePolling.ts'

const POLL = 3000
const MAX_SELECTION = 20_000

function selectionOf({ doc, selection: { main } }: EditorState): EditorSelection {
  const to = Math.min(main.to, main.from + MAX_SELECTION)
  return { from: doc.lineAt(main.from).number, to: doc.lineAt(main.to).number, text: doc.sliceString(main.from, to) }
}

interface Props {
  repository: string
  path: string
  active: boolean
  /** Linha a mostrar. Um objeto novo volta a saltar para lá. */
  target: { line: number } | null
  onDirty: (dirty: boolean) => void
  onSelection: (selection: EditorSelection) => void
  onOpenFile: (path: string, line: number) => void
}

export function FileTab({ repository, path, active, target, onDirty, onSelection, onOpenFile }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView>(null)
  const blameSlot = useRef(new Compartment())
  const version = useRef('')
  const savedDoc = useRef<Text>(null)
  const busy = useRef(false)
  const notifyDirty = useRef(onDirty)
  notifyDirty.current = onDirty
  const notifySelection = useRef(onSelection)
  notifySelection.current = onSelection
  const openFile = useRef(onOpenFile)
  openFile.current = onOpenFile

  const [loaded, setLoaded] = useState(false)
  const [savedVersion, setSavedVersion] = useState('')
  const [readOnly, setReadOnly] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [onDisk, setOnDisk] = useState<FileContent | null>(null)
  const [showBlame, setShowBlame] = useState(false)

  useEffect(() => notifyDirty.current(dirty), [dirty])
  useEffect(() => () => notifyDirty.current(false), [])

  const accept = useCallback((file: FileContent) => {
    const editor = view.current!
    const { main } = editor.state.selection
    const length = file.content.length
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: file.content },
      selection: { anchor: Math.min(main.anchor, length), head: Math.min(main.head, length) },
    })
    version.current = file.version
    savedDoc.current = editor.state.doc
    setSavedVersion(file.version)
    setReadOnly(file.readOnly)
    setDirty(false)
    setOnDisk(null)
  }, [])

  useEffect(() => {
    let disposed = false
    void rpc('files.read', { repository, path }).then((result) => {
      if (disposed) return
      if (!result.ok) return setError(result.error)
      const file = result.data
      view.current = new EditorView({
        parent: container.current!,
        state: EditorState.create({
          doc: file.content,
          extensions: [
            blameSlot.current.of([]),
            basicSetup,
            languageFor(path),
            isPython(path)
              ? pythonSupport({ repository, path, onMessage: setMessage, onOpen: (file, line) => openFile.current(file, line) })
              : [],
            appearance,
            EditorState.readOnly.of(file.readOnly !== null),
            EditorView.contentAttributes.of({ 'aria-label': path }),
            EditorView.updateListener.of((update) => {
              if (update.selectionSet || update.docChanged) notifySelection.current(selectionOf(update.state))
              if (update.docChanged) setDirty(!savedDoc.current?.eq(update.state.doc))
            }),
          ],
        }),
      })
      version.current = file.version
      savedDoc.current = view.current.state.doc
      setSavedVersion(file.version)
      setReadOnly(file.readOnly)
      notifySelection.current(selectionOf(view.current.state))
      setLoaded(true)
    })
    return () => {
      disposed = true
      view.current?.destroy()
      view.current = null
    }
  }, [repository, path])

  useEffect(() => {
    const editor = view.current
    if (!loaded || !editor || !active) return
    if (target) {
      const { from } = editor.state.doc.line(Math.max(1, Math.min(target.line, editor.state.doc.lines)))
      editor.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'center' }) })
    }
    editor.focus()
  }, [loaded, active, target])

  const check = useCallback(async () => {
    if (busy.current || !view.current) return
    const result = await rpc('files.read', { repository, path })
    if (busy.current || !view.current) return
    if (!result.ok) return setError(result.error)
    setError(null)
    if (result.data.version === version.current) setOnDisk(null)
    // Sem alterações por guardar, acompanha o disco; com elas, é o utilizador que escolhe.
    else if (savedDoc.current?.eq(view.current.state.doc)) accept(result.data)
    else setOnDisk(result.data)
  }, [repository, path, accept])
  usePolling(check, POLL, active && loaded)

  const save = useCallback(async () => {
    const editor = view.current
    if (!editor || busy.current || editor.state.readOnly || savedDoc.current?.eq(editor.state.doc)) return
    busy.current = true
    const { doc } = editor.state
    const result = await rpc('files.write', { repository, path, content: doc.toString(), version: version.current })
    busy.current = false
    if (!result.ok) return setError(result.error)
    setError(null)
    if (!result.data.saved) return void check()
    version.current = result.data.version
    savedDoc.current = doc
    setSavedVersion(result.data.version)
    setDirty(view.current ? !doc.eq(view.current.state.doc) : false)
  }, [repository, path, check])

  useEffect(() => {
    if (!active) return
    function onKeyDown(event: KeyboardEvent): void {
      if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') void save()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, save])

  // O blame é do ficheiro guardado: com alterações, as linhas deixariam de corresponder.
  const blameVisible = showBlame && !dirty && loaded
  useEffect(() => {
    if (!blameVisible) return
    let current = true
    void rpc('files.blame', { repository, path }).then((result) => {
      if (!current) return
      if (result.ok) view.current?.dispatch({ effects: blameSlot.current.reconfigure(blameGutter(result.data)) })
      else {
        setError(result.error)
        setShowBlame(false)
      }
    })
    return () => {
      current = false
      view.current?.dispatch({ effects: blameSlot.current.reconfigure([]) })
    }
  }, [blameVisible, savedVersion, repository, path])

  return (
    <>
      <div className="toolbar">
        <code className="path">{path}</code>
        <button type="button" className="small" disabled={!dirty} onClick={() => void save()}>
          Guardar
        </button>
        <button
          type="button"
          className="small"
          aria-pressed={showBlame}
          disabled={!loaded || dirty}
          title={dirty ? 'Guarda o ficheiro para veres o blame' : 'Autor, data e commit de cada linha'}
          onClick={() => setShowBlame((value) => !value)}
        >
          Blame
        </button>
      </div>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="notice muted" role="status">
          {message}
        </p>
      )}
      {readOnly && <p className="notice warning">{readOnly}</p>}
      {onDisk && (
        <div className="notice warning" role="alert">
          O ficheiro mudou no disco e tens alterações por guardar.
          <div className="choices">
            <button type="button" className="small" onClick={() => accept(onDisk)}>
              Usar a versão do disco
            </button>
            <button
              type="button"
              className="small"
              onClick={() => {
                version.current = onDisk.version
                setOnDisk(null)
              }}
            >
              Manter a minha
            </button>
          </div>
        </div>
      )}
      <div ref={container} className="code" />
    </>
  )
}
