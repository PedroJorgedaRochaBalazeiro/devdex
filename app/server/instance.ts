import { connect, createServer } from 'node:net'
import { userInfo } from 'node:os'

const PIPE = `\\\\.\\pipe\\devdex-${userInfo().username}`

/**
 * Garante uma só instância. Devolve false se já houver outra, depois de lhe pedir
 * que abra a janela. O pipe não transporta segredos.
 */
export function claimInstance(onOpen: () => void, pipe = PIPE): Promise<boolean> {
  return new Promise((done, fail) => {
    const server = createServer((socket) => {
      socket.on('error', () => undefined)
      socket.end()
      onOpen()
    })
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EADDRINUSE') return fail(error)
      const socket = connect(pipe, () => {
        socket.end()
        done(false)
      })
      socket.on('error', fail)
    })
    server.listen(pipe, () => {
      server.unref()
      done(true)
    })
  })
}
