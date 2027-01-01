// Faz de claude nos testes: mostra como foi chamado e repete o que recebe.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const hidden = ['--settings', '--mcp-config']
const shown = args.filter((value, index) => !hidden.includes(value) && !hidden.includes(args[index - 1]!))

/** Usa uma ferramenta do DevDex como o Claude: lê a configuração e troca a variável pelo token. */
async function callTool(name: string, params: string): Promise<string> {
  const config = readFileSync(args[args.indexOf('--mcp-config') + 1]!, 'utf8').replace(/\$\{(\w+)\}/g, (_, variable: string) => process.env[variable] ?? '')
  const { url, headers } = JSON.parse(config).mcpServers.devdex as { url: string; headers: Record<string, string> }
  const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: JSON.parse(params || '{}') } }
  const response = await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return JSON.parse(/^data: (.+)$/m.exec(await response.text())![1]!).result.content[0].text
}
console.log(`\x1b[38;2;156;224;219mpronto\x1b[0m em ${basename(process.cwd())}`)
console.log(`argumentos: ${shown.join(' ')}`)
console.log(`token do IDE: ${process.env['JIRA_READ_TOKEN'] ?? 'ausente'}`)
createInterface({ input: process.stdin, output: process.stdout }).on('line', (line) => {
  if (line === 'sair') process.exit(0)
  const [, tool, params] = /^mcp (\w+) ?(.*)$/.exec(line) ?? []
  if (tool) return void callTool(tool, params!).then((text) => console.log(`resposta: ${text}`))
  if (line === 'filho') {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
    return console.log(`filho: ${child.pid}.`)
  }
  console.log(line === 'tamanho' ? `tamanho: ${process.stdout.columns}x${process.stdout.rows}` : `disseste: ${line}`)
})
