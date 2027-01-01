import { useEffect, useRef } from 'react'
import type { Approval } from '../shared/rpc.ts'

/** Pedido do Claude à espera do utilizador. Fechar de qualquer forma, incluindo com Esc, recusa. */
export function ApprovalDialog({ approval, onAnswer }: { approval: Approval; onAnswer: (allow: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const refuse = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
    // O foco começa em Recusar: quem está a escrever no terminal nunca permite sem querer.
    refuse.current?.focus()
  }, [])
  return (
    <dialog ref={dialog} className="approval" aria-labelledby="approval-title" data-production={approval.production} onClose={() => onAnswer(false)}>
      <p className="muted">O Claude da {approval.task} pede para:</p>
      <h2 id="approval-title">{approval.title}</h2>
      <pre tabIndex={0}>{approval.detail}</pre>
      {approval.production && <p>O resultado, com dados de produção, é enviado ao Claude.</p>}
      <div className="choices">
        <button ref={refuse} type="button" className="small" onClick={() => onAnswer(false)}>
          Recusar <kbd>Esc</kbd>
        </button>
        <button type="button" className="small" onClick={() => onAnswer(true)}>
          Permitir
        </button>
      </div>
      <p className="muted">Sem resposta em 5 minutos, é recusado.</p>
    </dialog>
  )
}
