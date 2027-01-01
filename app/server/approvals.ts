import { randomUUID } from 'node:crypto'
import type { Approval } from '../shared/rpc.ts'
import { SafeError } from './errors.ts'

const TIMEOUT = 5 * 60_000

/** Pedidos do Claude que esperam por "Permitir" no DevDex. Sem resposta, são recusados. */
export class Approvals {
  readonly #pending = new Map<string, { approval: Approval; answer: (allowed: boolean) => void }>()
  readonly #timeout: number

  constructor(timeout = TIMEOUT) {
    this.#timeout = timeout
  }

  list(): Approval[] {
    return [...this.#pending.values()].map(({ approval }) => approval)
  }

  /** Só termina com sucesso se o utilizador permitir. */
  async ask(request: Omit<Approval, 'id'>, signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw new SafeError(409, 'O pedido foi cancelado.')
    const id = randomUUID()
    const { promise, resolve, reject } = Promise.withResolvers<boolean>()
    const timer = setTimeout(() => reject(new SafeError(403, 'O utilizador não respondeu a tempo, por isso o pedido foi recusado.')), this.#timeout)
    const abort = (): void => reject(new SafeError(409, 'O pedido foi cancelado.'))
    signal.addEventListener('abort', abort)
    this.#pending.set(id, { approval: { ...request, id }, answer: resolve })
    try {
      if (!(await promise)) throw new SafeError(403, 'O utilizador recusou o pedido no DevDex. Não o repitas sem falares com ele.')
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      this.#pending.delete(id)
    }
  }

  /** Um pedido que já expirou é ignorado. */
  answer(id: string, allowed: boolean): void {
    this.#pending.get(id)?.answer(allowed)
  }
}
