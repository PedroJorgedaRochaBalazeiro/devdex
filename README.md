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
6. Instala as regras globais do Claude: `powershell -ExecutionPolicy Bypass -File scripts/Install-GlobalContext.ps1`
7. Confirma tudo: `powershell -ExecutionPolicy Bypass -File scripts/Test-Setup.ps1`

`-ExecutionPolicy Bypass` vale só para esse comando; não altera a política do Windows.

Testes: `powershell -ExecutionPolicy Bypass -File tests/Run-Tests.ps1`

## IDE

```powershell
cd app
npm ci
npm start
```

Abre numa janela própria do Microsoft Edge e termina quando a fechas. Requer Node 24.

| Atalho | Ação |
|---|---|
| `Ctrl+1`, `Ctrl+2`, `Ctrl+3` | Explorador, Editor, Claude |
| `Ctrl+P` | Procura ficheiros por nome |
| `Ctrl+Shift+F` | Procura texto no projeto |
| `Ctrl+S` | Guarda o ficheiro |
| `Ctrl+F` | Procura no ficheiro aberto |
| `F12` | Vai à definição, em Python |

Mostra as tuas tarefas do Jira e, em cada uma, o PR e o estado da branch. Não altera nada no Jira, no GitHub nem no Git. O repositório de uma tarefa é indicado por uma etiqueta com o nome da pasta do projeto.

Precisa de um token do Jira próprio, com scopes e só de leitura (`read:jira-work` e `read:jira-user`):

```powershell
powershell -ExecutionPolicy Bypass -File scripts/Set-JiraToken.ps1 -ReadOnly
```

### Editor

O explorador mostra os ficheiros do projeto da tarefa, as alterações e a pesquisa. Abre um ficheiro para o editares, ou uma alteração para veres as diferenças; **Blame** mostra quem alterou cada linha.

Os ficheiros ignorados pelo Git, os `.env` e as chaves não aparecem nem se abrem. Se um ficheiro mudar no disco enquanto o editas, o DevDex pergunta antes de escrever por cima.

### Python

Nos ficheiros Python há sugestões ao escrever, erros assinalados e informação ao passar o rato. O painel **Testes** corre o pytest e abre a linha que falhou.

Usa o ambiente do projeto, em `.venv` ou `venv`. Os testes só correm quando carregas num botão, porque podem alterar a base de dados de desenvolvimento.

### Bases de dados

O painel **Base de dados** mostra as tabelas e corre SQL em PostgreSQL. Cada ligação é guardada por ti, com a password no Gestor de Credenciais do Windows:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/Set-DatabaseConnection.ps1 -Project job-tracker -Name local -Environment DEV -FromEnv DATABASE_URL
```

Sem `-FromEnv`, o script pergunta os dados. Com `-Remove`, apaga a ligação.

- **PROD** é sempre só de leitura, e qualquer ligação com `prod` no nome, no servidor ou na base de dados conta como PROD.
- **DEV** e **TEST** só alteram dados se ativares **Permitir alterações** e confirmares cada execução.
- Corre uma instrução de cada vez, com um máximo de 500 linhas e 30 segundos. Fora deste PC, exige TLS com um certificado válido.

Uma consulta só de leitura ainda pode chamar funções do servidor. Em PROD, usa também um utilizador do PostgreSQL só com permissão de leitura.

### Conversa do Claude

A coluna Claude tem uma conversa por tarefa, na pasta do projeto, que podes retomar depois de fechar o DevDex. Usa o comando `claude` com a tua conta e as tuas definições, incluindo o modo de permissões:

```powershell
winget install --id Anthropic.ClaudeCode --exact
```

O Claude só arranca quando carregas em **Começar conversa**. Na primeira vez, inicias sessão nessa coluna. Fechar o DevDex termina as conversas a correr.

O servidor escuta apenas em `127.0.0.1` e cria um token novo a cada arranque. As definições ficam em `%LOCALAPPDATA%\DevDex`.

## Skills

| Skill | O que faz |
|---|---|
| `/jira-task` | Cria uma Tarefa ou um Bug a partir de um modelo, com pré-visualização obrigatória |
| `/task-analyse <KEY>` | Analisa uma tarefa contra o código, só em leitura |
| `/task-start <KEY>` | Cria a branch e a nota e passa a tarefa para "Em Progresso" |
| `/to-testing <KEY>` | Revê, faz os commits, abre o PR e passa a tarefa para "In Review", com pré-visualização |

A etiqueta com o nome da pasta do projeto liga a tarefa ao repositório local. Os modelos estão em `skills/jira-task/templates`. Se os estados do teu Jira tiverem outros nomes, define `jira.statuses` na configuração.

## Contexto do Claude

| Nível | Ficheiro | Conteúdo |
|---|---|---|
| Global | `~/.claude/CLAUDE.md` | Regras para todos os projetos |
| Projeto | `CLAUDE.md` | Comandos, estrutura e convenções |
| Tarefa | `.claude/tasks/<KEY>.md` | Objetivo, decisões, estado e próximos passos; só local |

- Novo projeto: `powershell -ExecutionPolicy Bypass -File scripts/New-ProjectContext.ps1 -Project <pasta>`
- Nova tarefa: `powershell -ExecutionPolicy Bypass -File scripts/New-TaskNote.ps1 -Key DEV-12 -Project <pasta>`

Nenhum destes scripts substitui ficheiros existentes; o global só o faz com `-Force` e guarda uma cópia.

## Segurança

Os tokens ficam nas variáveis de ambiente do utilizador e a sessão do GitHub é gerida pelo `gh`. Nada disto entra no repositório.
