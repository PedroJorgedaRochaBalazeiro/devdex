import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { claimInstance } from '../server/instance.ts'

test('a segunda instância pede à primeira que abra a janela', async () => {
  const name = `devdex-${randomUUID()}`
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(tmpdir(), name)
  const open = vi.fn()

  expect(await claimInstance(open, pipe)).toBe(true)
  expect(await claimInstance(() => undefined, pipe)).toBe(false)
  await vi.waitFor(() => expect(open).toHaveBeenCalledOnce())
})
