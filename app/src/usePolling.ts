import { useEffect } from 'react'

/** Repete enquanto estiver ativo e a janela visível, para acompanhar o que o Claude muda no disco. */
export function usePolling(action: () => void, interval: number, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    const timer = setInterval(() => document.visibilityState === 'visible' && action(), interval)
    return () => clearInterval(timer)
  }, [action, interval, enabled])
}
