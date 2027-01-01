import { useCallback, useEffect, useRef, useState } from 'react'
import type { Approval, EditorTarget } from '../shared/rpc.ts'
import { rpc } from './rpc.ts'

const POLL = 1000

/** Pedidos do Claude à janela: autorizações e ficheiros para mostrar. */
export function useAssistant(onOpen: (target: EditorTarget) => void) {
  const [approvals, setApprovals] = useState<Approval[]>([])
  const answered = useRef(new Set<string>())
  const open = useRef(onOpen)
  open.current = onOpen

  useEffect(() => {
    let busy = false
    const timer = setInterval(async () => {
      if (busy) return
      busy = true
      const result = await rpc('assistant.poll', null)
      busy = false
      if (!result.ok) return
      const waiting = result.data.approvals.filter(({ id }) => !answered.current.has(id))
      setApprovals((previous) => (previous.length === 0 && waiting.length === 0 ? previous : waiting))
      result.data.open.forEach((target) => open.current(target))
    }, POLL)
    return () => clearInterval(timer)
  }, [])

  const answer = useCallback(async (id: string, allow: boolean) => {
    if (answered.current.has(id)) return
    answered.current.add(id)
    setApprovals((previous) => previous.filter((approval) => approval.id !== id))
    await rpc('assistant.answer', { id, allow })
  }, [])

  return { approval: approvals[0], answer }
}
