import { useCallback, useEffect, useState } from 'react'
import type { RpcResult } from '../shared/rpc.ts'

/**
 * Carrega dados quando a função muda. Durante um reload mantém o resultado anterior,
 * e ignora respostas que chegam depois de já se ter pedido outra coisa.
 */
export function useLoad<T>(load: () => Promise<RpcResult<T>>) {
  const [state, setState] = useState<{ load: typeof load; result: RpcResult<T> } | null>(null)
  const [round, setRound] = useState(0)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let current = true
    setLoading(true)
    void load().then((result) => {
      if (!current) return
      setState({ load, result })
      setLoading(false)
    })
    return () => {
      current = false
    }
  }, [load, round])

  const reload = useCallback(() => setRound((value) => value + 1), [])
  return { result: state?.load === load ? state.result : null, loading, reload }
}
