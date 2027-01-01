import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { markdown } from '@codemirror/lang-markdown'
import { python } from '@codemirror/lang-python'
import { sql, PostgreSQL } from '@codemirror/lang-sql'
import { yaml } from '@codemirror/lang-yaml'
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language'
import { powerShell } from '@codemirror/legacy-modes/mode/powershell'
import { properties } from '@codemirror/legacy-modes/mode/properties'
import { shell } from '@codemirror/legacy-modes/mode/shell'
import { toml } from '@codemirror/legacy-modes/mode/toml'
import type { Extension } from '@codemirror/state'
import { EditorView, gutter, GutterMarker } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import type { Blame } from '../shared/rpc.ts'

const LANGUAGES: Record<string, () => Extension> = {
  ts: () => javascript({ typescript: true }),
  tsx: () => javascript({ typescript: true, jsx: true }),
  js: () => javascript({ jsx: true }),
  py: python,
  json,
  md: () => markdown(),
  css: () => css(),
  html: () => html(),
  svg: () => html(),
  sql: () => sql({ dialect: PostgreSQL }),
  yml: () => yaml(),
  ps1: () => StreamLanguage.define(powerShell),
  sh: () => StreamLanguage.define(shell),
  toml: () => StreamLanguage.define(toml),
  ini: () => StreamLanguage.define(properties),
}
const ALIASES: Record<string, string> = {
  mts: 'ts', cts: 'ts', mjs: 'js', cjs: 'js', jsx: 'js', pyi: 'py', yaml: 'yml', psm1: 'ps1', psd1: 'ps1', cfg: 'ini', htm: 'html', xml: 'html',
}

export function languageFor(path: string): Extension {
  const extension = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? ''
  return LANGUAGES[ALIASES[extension] ?? extension]?.() ?? []
}

const theme = EditorView.theme(
  {
    '&': { height: '100%', fontSize: '13px', color: 'var(--text)', backgroundColor: 'transparent' },
    '.cm-scroller': { fontFamily: "'Cascadia Mono', Consolas, monospace", lineHeight: '1.5' },
    '.cm-content': { caretColor: 'var(--accent)' },
    '.cm-cursor': { borderLeftColor: 'var(--accent)' },
    '&.cm-focused': { outline: 'none' },
    '.cm-gutters': { color: 'var(--muted)', backgroundColor: 'var(--surface)', borderRight: '1px solid var(--line)' },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: '#ffffff0a' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: '#3a3a80' },
    '.cm-selectionMatch': { backgroundColor: '#9ce0db2e' },
    '.cm-panels, .cm-tooltip': { color: 'var(--text)', backgroundColor: 'var(--raised)', borderColor: 'var(--line)' },
    '.cm-button, .cm-textfield': { backgroundImage: 'none', backgroundColor: 'var(--bg)', borderColor: 'var(--line)' },
    '.cm-changedLine, .cm-insertedLine': { backgroundColor: '#9ce0db1f !important' },
    '.cm-deletedChunk': { backgroundColor: '#ff9d9d1f !important' },
    '.cm-changedText': { background: '#9ce0db40 !important' },
    '.cm-deletedText, .cm-deletedChunk .cm-deletedText': { background: '#ff9d9d40 !important' },
    // Os desenhos de origem são endereços data:, que a CSP bloqueia.
    '.cm-lintRange-error, .cm-lintRange-warning, .cm-lintRange-info, .cm-lintRange-hint': { backgroundImage: 'none', paddingBottom: '0' },
    '.cm-lintRange-error': { textDecoration: 'underline wavy var(--danger)' },
    '.cm-lintRange-warning': { textDecoration: 'underline wavy #f2d08b' },
    '.cm-lintRange-info': { textDecoration: 'underline dotted var(--muted)' },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': { color: 'var(--text)', backgroundColor: '#3a3a80' },
    '.cm-completionInfo': { maxWidth: '420px' },
    '.cm-collapsedLines': { color: 'var(--muted)', background: 'var(--raised)' },
    '.cm-blame': { maxWidth: '190px', fontSize: '11px' },
    '.cm-blame .cm-gutterElement': { padding: '0 8px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  },
  { dark: true },
)

const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword], color: '#c4a7ff' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: '#f2d08b' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#ffb38a' },
  { tag: [tags.comment, tags.meta], color: '#8e8eb8', fontStyle: 'italic' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: '#8fc7ff' },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName], color: '#9ce0db' },
  { tag: [tags.propertyName, tags.attributeName], color: '#c9e4ff' },
  { tag: tags.heading, color: '#9ce0db', fontWeight: 'bold' },
  { tag: tags.strong, fontWeight: 'bold' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: [tags.link, tags.url], color: '#8fc7ff' },
  { tag: tags.invalid, color: '#ff9d9d' },
])

export const appearance: Extension = [theme, syntaxHighlighting(highlight)]

class BlameMarker extends GutterMarker {
  readonly #text: string
  readonly #title: string
  constructor(text: string, title: string) {
    super()
    this.#text = text
    this.#title = title
  }
  override toDOM(): Node {
    const element = document.createElement('span')
    element.textContent = this.#text
    element.title = this.#title
    return element
  }
}

const formatDate = (time: number): string => new Date(time).toLocaleDateString('pt-PT', { day: '2-digit', month: '2-digit', year: '2-digit' })

/** Data e autor de cada linha; a primeira de cada bloco mostra o texto, todas têm o commit na dica. */
export function blameGutter({ commits, lines }: Blame): Extension {
  return gutter({
    class: 'cm-blame',
    lineMarker(view, block) {
      const index = view.state.doc.lineAt(block.from).number - 1
      const id = lines[index]
      const commit = id === undefined ? undefined : commits[id]
      if (!id || !commit) return null
      const first = lines[index - 1] !== id
      if (!commit.committed) return new BlameMarker(first ? 'Por guardar em commit' : ' ', 'Ainda não está em commit')
      const date = formatDate(commit.time)
      return new BlameMarker(first ? `${date} ${commit.author}` : ' ', `${id.slice(0, 7)} ${commit.summary}\n${commit.author}, ${date}`)
    },
  })
}
