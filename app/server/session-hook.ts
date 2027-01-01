// Corrido pelo Claude ao iniciar, retomar ou limpar uma conversa. Guarda o identificador
// atual, para o DevDex retomar a conversa certa mesmo depois de um /clear.
import { writeFileSync } from 'node:fs'
import { text } from 'node:stream/consumers'

const file = process.env['DEVDEX_SESSION_FILE']
try {
  const { session_id: id } = JSON.parse(await text(process.stdin)) as { session_id?: unknown }
  if (file && typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)) writeFileSync(file, id)
} catch {
  // Uma falha aqui não pode incomodar a conversa.
}
