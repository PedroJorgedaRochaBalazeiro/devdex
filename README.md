# DevDex

Ambiente de desenvolvimento local que liga o Claude Code ao Jira e ao GitHub, com foco na gestão de contexto: **uma tarefa = uma branch = uma conversa = uma nota**.

> Em construção. Estado e fases em [docs/plano.md](docs/plano.md).

## Requisitos

Windows com PowerShell 5.1, Git, [GitHub CLI](https://cli.github.com/) e um site Jira Cloud. Não precisa de administrador.

## Instalação

1. Ativa o hook que recusa segredos: `git config core.hooksPath .githooks`
2. Copia `config/devdex.example.json` para `config/devdex.local.json` e preenche-o.
3. Inicia sessão no GitHub: `gh auth login`
4. Guarda o token do Jira: `powershell -ExecutionPolicy Bypass -File scripts/Set-JiraToken.ps1`
5. Liga as skills ao Claude: `powershell -ExecutionPolicy Bypass -File scripts/Install-Skills.ps1`
6. Confirma tudo: `powershell -ExecutionPolicy Bypass -File scripts/Test-Setup.ps1`

`-ExecutionPolicy Bypass` vale só para esse comando; não altera a política do Windows.

Testes: `powershell -ExecutionPolicy Bypass -File tests/Run-Tests.ps1`

## Segurança

Os tokens ficam nas variáveis de ambiente do utilizador e a sessão do GitHub é gerida pelo `gh`. Nada disto entra no repositório.
