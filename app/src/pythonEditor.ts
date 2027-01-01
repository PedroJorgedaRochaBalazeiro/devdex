import { autocompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete'
import { linter, type Diagnostic } from '@codemirror/lint'
import { Prec, type Extension, type Text } from '@codemirror/state'
import { EditorView, hoverTooltip, keymap } from '@codemirror/view'
import type { TextPosition } from '../shared/rpc.ts'
import { rpc } from './rpc.ts'

export const isPython = (path: string): boolean => /\.pyi?$/.test(path)

const CHECK_DELAY = 500

/** Nomes que o CodeMirror conhece para os tipos de sugestão do protocolo LSP. */
const KINDS: Record<number, string> = {
  2: 'method', 3: 'function', 4: 'class', 5: 'property', 6: 'variable', 7: 'class', 8: 'interface', 9: 'namespace',
  10: 'property', 13: 'enum', 14: 'keyword', 20: 'enum', 21: 'constant', 22: 'class', 25: 'type',
}

function toPosition(doc: Text, offset: number): TextPosition {
  const line = doc.lineAt(offset)
  return { line: line.number - 1, character: offset - line.from }
}

function toOffset(doc: Text, { line, character }: TextPosition): number {
  if (line >= doc.lines) return doc.length
  const { from, to } = doc.line(line + 1)
  return Math.min(from + character, to)
}

function documentation(text: string): HTMLElement {
  const element = document.createElement('div')
  element.className = 'code-doc'
  element.textContent = text
  return element
}

interface Options {
  repository: string
  path: string
  onOpen: (path: string, line: number) => void
  onMessage: (message: string | null) => void
}

/** Sugestões, erros, informação e definições, dados pelo Pyright no servidor. */
export function pythonSupport({ repository, path, onOpen, onMessage }: Options): Extension {
  async function complete(context: CompletionContext): Promise<CompletionResult | null> {
    const word = context.matchBefore(/[\p{L}\p{N}_]*$/u)
    const from = word?.from ?? context.pos
    const afterDot = context.state.sliceDoc(Math.max(0, from - 1), from) === '.'
    if (!context.explicit && !afterDot && from === context.pos) return null
    const { doc } = context.state
    const result = await rpc('python.complete', { repository, path, content: doc.toString(), position: toPosition(doc, context.pos) })
    if (!result.ok || context.aborted) return null
    const { batch, items } = result.data
    const options = items.map(({ label, kind, sortText }, index): Completion => ({
      label,
      sortText,
      ...(KINDS[kind] && { type: KINDS[kind] }),
      info: async () => {
        const reply = await rpc('python.describe', { repository, batch, index })
        return reply.ok && reply.data ? documentation(reply.data) : null
      },
    }))
    return { from, options, validFor: /^[\p{L}\p{N}_]*$/u }
  }

  async function check(view: EditorView): Promise<Diagnostic[]> {
    const { doc } = view.state
    const result = await rpc('python.problems', { repository, path, content: doc.toString() })
    if (!result.ok) {
      onMessage(result.error)
      return []
    }
    return result.data.map(({ start, end, severity, message, rule }) => ({
      from: toOffset(doc, start),
      to: toOffset(doc, end),
      severity,
      message,
      ...(rule && { source: rule }),
    }))
  }

  const hover = hoverTooltip(async (view, pos) => {
    const word = view.state.wordAt(pos)
    if (!word) return null
    const { doc } = view.state
    const result = await rpc('python.hover', { repository, path, content: doc.toString(), position: toPosition(doc, pos) })
    const text = result.ok ? result.data : null
    return text ? { pos: word.from, end: word.to, create: () => ({ dom: documentation(text) }) } : null
  })

  async function goToDefinition(view: EditorView, offset: number): Promise<void> {
    const { doc } = view.state
    const result = await rpc('python.definition', { repository, path, content: doc.toString(), position: toPosition(doc, offset) })
    if (!result.ok) return onMessage(result.error)
    if (result.data.found === 'inside') {
      onMessage(null)
      onOpen(result.data.path, result.data.line)
    } else onMessage(result.data.found === 'outside' ? 'A definição está fora do projeto.' : 'Não encontrei a definição.')
  }

  return [
    autocompletion({ override: [complete] }),
    linter(check, { delay: CHECK_DELAY }),
    hover,
    Prec.high(
      keymap.of([
        {
          key: 'F12',
          run: (view) => {
            void goToDefinition(view, view.state.selection.main.head)
            return true
          },
        },
      ]),
    ),
  ]
}
