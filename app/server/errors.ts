/** Erro cuja mensagem pode ser mostrada ao utilizador. */
export class SafeError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
