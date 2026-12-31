import type { ReactNode } from 'react'
import type { AdfNode } from '../shared/rpc.ts'
import { rpc } from './rpc.ts'

export function ExternalLink({ url, children }: { url: string; children: ReactNode }) {
  // Abre no browser do utilizador: a janela do DevDex tem um perfil à parte, sem sessões.
  return (
    <button type="button" className="link" title={url} onClick={() => void rpc('external.open', { url })}>
      {children}
    </button>
  )
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

function isWebUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\//i.test(value)
}

function TextNode({ node }: { node: AdfNode }) {
  let result: ReactNode = node.text
  for (const { type, attrs } of node.marks ?? []) {
    if (type === 'strong') result = <strong>{result}</strong>
    else if (type === 'em') result = <em>{result}</em>
    else if (type === 'code') result = <code>{result}</code>
    else if (type === 'strike') result = <s>{result}</s>
    else if (type === 'underline') result = <u>{result}</u>
    else if (type === 'link' && isWebUrl(attrs?.['href'])) result = <ExternalLink url={attrs['href']}>{result}</ExternalLink>
  }
  return result
}

/**
 * Mostra o texto formatado do Jira com elementos React, nunca como HTML.
 * Um tipo desconhecido mostra o conteúdo que tiver.
 */
export function Adf({ nodes }: { nodes: AdfNode[] | undefined }) {
  return nodes?.map((node, index) => <Node key={index} node={node} />)
}

function Node({ node }: { node: AdfNode }): ReactNode {
  const { attrs = {}, content } = node
  const children = <Adf nodes={content} />
  switch (node.type) {
    case 'text':
      return <TextNode node={node} />
    case 'paragraph':
      return <p>{children}</p>
    case 'heading':
      return <h4>{children}</h4>
    case 'bulletList':
      return <ul>{children}</ul>
    case 'orderedList':
      return <ol start={typeof attrs['order'] === 'number' ? attrs['order'] : 1}>{children}</ol>
    case 'listItem':
      return <li>{children}</li>
    case 'taskList':
      return <ul className="checklist">{children}</ul>
    case 'taskItem':
      return (
        <li>
          <input type="checkbox" checked={attrs['state'] === 'DONE'} disabled readOnly /> {children}
        </li>
      )
    case 'codeBlock':
      return (
        <pre>
          <code>{children}</code>
        </pre>
      )
    case 'panel':
      return <aside data-kind={text(attrs['panelType'])}>{children}</aside>
    case 'blockquote':
      return <blockquote>{children}</blockquote>
    case 'rule':
      return <hr />
    case 'hardBreak':
      return <br />
    case 'table':
      return (
        <table>
          <tbody>{children}</tbody>
        </table>
      )
    case 'tableRow':
      return <tr>{children}</tr>
    case 'tableHeader':
      return <th>{children}</th>
    case 'tableCell':
      return <td>{children}</td>
    case 'mention':
      return <strong>@{text(attrs['text']).replace(/^@/, '')}</strong>
    case 'emoji':
      return text(attrs['text']) || text(attrs['shortName'])
    case 'status':
      return <span className="badge">{text(attrs['text'])}</span>
    case 'date':
      return new Date(Number(attrs['timestamp'])).toLocaleDateString('pt-PT', { timeZone: 'UTC' })
    case 'inlineCard':
    case 'blockCard':
    case 'embedCard':
      return isWebUrl(attrs['url']) ? <ExternalLink url={attrs['url']}>{attrs['url']}</ExternalLink> : null
    case 'mediaSingle':
    case 'mediaGroup':
      return <p className="muted">[anexo: vê-o no Jira]</p>
    default:
      return children
  }
}
