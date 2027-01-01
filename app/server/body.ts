import type { IncomingMessage } from 'node:http'
import { SafeError } from './errors.ts'

/** Lê um pedido JSON até ao tamanho indicado. */
export async function readJson(request: IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  if (request.headers['content-type'] !== 'application/json') throw new SafeError(415, 'Pedido inválido.')
  if (Number(request.headers['content-length']) > limit) throw new SafeError(413, 'Pedido demasiado grande.')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > limit) throw new SafeError(413, 'Pedido demasiado grande.')
    chunks.push(chunk)
  }
  let body: unknown
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new SafeError(400, 'Pedido inválido.')
  }
  if (typeof body !== 'object' || body === null) throw new SafeError(400, 'Pedido inválido.')
  return body as Record<string, unknown>
}
