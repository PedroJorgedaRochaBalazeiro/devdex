import type { AdfNode } from '../shared/rpc.ts'

const BLOCKS = new Set(['paragraph', 'heading', 'codeBlock', 'listItem', 'taskItem', 'tableRow', 'rule'])

/** Texto simples de um documento do Jira. */
export function adfToText(node: AdfNode | null): string {
  if (!node) return ''
  const write = ({ type, text, attrs, content = [] }: AdfNode): string => {
    if (text !== undefined) return text
    if (type === 'hardBreak') return '\n'
    if (type === 'mention' || type === 'emoji' || type === 'status') return String(attrs?.['text'] ?? '')
    if (type === 'inlineCard') return String(attrs?.['url'] ?? '')
    const inner = content.map(write).join(type === 'tableRow' ? ' | ' : '')
    if (type === 'heading') return `\n## ${inner}\n`
    if (type === 'listItem' || type === 'taskItem') return `- ${inner.trim()}\n`
    return BLOCKS.has(type) ? `${inner}\n` : inner
  }
  return write(node).replace(/\n{3,}/g, '\n\n').trim()
}
