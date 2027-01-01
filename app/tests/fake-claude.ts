// Faz de claude nos testes: mostra como foi chamado e repete o que recebe.
import { spawn } from 'node:child_process'
import { basename } from 'node:path'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
const shown = args.filter((value, index) => value !== '--settings' && args[index - 1] !== '--settings')
console.log(`\x1b[38;2;156;224;219mpronto\x1b[0m em ${basename(process.cwd())}`)
console.log(`argumentos: ${shown.join(' ')}`)
console.log(`token do IDE: ${process.env['JIRA_READ_TOKEN'] ?? 'ausente'}`)
createInterface({ input: process.stdin, output: process.stdout }).on('line', (line) => {
  if (line === 'sair') process.exit(0)
  if (line === 'filho') {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
    return console.log(`filho: ${child.pid}.`)
  }
  console.log(line === 'tamanho' ? `tamanho: ${process.stdout.columns}x${process.stdout.rows}` : `disseste: ${line}`)
})
