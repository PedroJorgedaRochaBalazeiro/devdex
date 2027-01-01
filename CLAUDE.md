# DevDex

Skills do Claude Code (PowerShell, em `skills` e `scripts`) e um IDE local (`app`). Plano em `docs/plano.md`.

- Responder em português de Portugal.
- Repositório público: nunca incluir segredos, dados pessoais ou material de empresas.
- Scripts compatíveis com Windows PowerShell 5.1, guardados em UTF-8 com BOM.
- Pedidos ao Jira sempre por `Invoke-JiraApi` (`scripts/lib/Common.ps1`).
- Mostrar pré-visualização e esperar aprovação antes de criar ou alterar algo no Jira ou no GitHub.
- Issues, etiquetas, milestones e PRs só por `scripts/lib/GitHub.ps1`. Os issues são públicos: nunca levam a descrição nem o endereço do Jira.
- Integrar PRs só com `/task-finish`, depois da aprovação do utilizador.
- Trabalhar em `feature/<KEY>-<resumo>` com PR para `main`; nunca fazer force-push.
- Antes de cada commit: `powershell -ExecutionPolicy Bypass -File tests/Run-Tests.ps1`.

## IDE (`app`)
- Node 24 corre o TypeScript do servidor sem compilar; a interface é React com Vite.
- Verificar com `npm run typecheck`, `npm test` e `npm run e2e` (usa o Edge instalado).
- Pedidos da interface: acrescentar a `shared/rpc.ts` e a `createHandlers` em `server/app.ts`, validando sempre os parâmetros.
- O IDE só lê o Jira, com `JIRA_READ_TOKEN`; nunca usar nele o token das skills (`JIRA_API_TOKEN`).
- Conversas em `server/conversations.ts`; a interface nunca escolhe o programa nem os argumentos. Os testes usam `tests/fake-claude.ts`, nunca o `claude` real.
- Ficheiros sempre por `ProjectFiles` (`server/files.ts`), que recusa o que está fora do projeto, ignorado pelo Git ou protegido. Nunca alterar o Git a partir do IDE.
- Python em `server/python.ts`: Pyright (corre no Node) e pytest com o `.venv` do projeto aberto. Os testes desse projeto só correm a pedido do utilizador, porque podem usar a base de dados de DEV.
- Os testes do IDE precisam de `app/.venv` com o pytest: em `app`, `python -m venv .venv` e `.venv\Scripts\python.exe -m pip install "pytest>=9,<10"`.
- Bases de dados em `server/databases.ts`. Não enfraquecer a proteção: PROD só de leitura, `BEGIN READ ONLY` mais a lista de instruções permitidas, uma instrução por pedido e TLS fora deste PC. Passwords só no Gestor de Credenciais.
- Os testes de bases de dados criam um PostgreSQL temporário (`tests/postgres.ts`); nunca usar as ligações do utilizador.
- MCP em `server/mcp.ts`, só para as conversas que o DevDex arranca: um token por conversa, nunca em ficheiros nem na linha de comandos, e só o projeto dessa tarefa. Consultas sempre só de leitura. PROD e `tests_run` passam por `Approvals`; nunca os tornar automáticos.
- Segredos só no servidor. Ao utilizador, só mensagens de `SafeError`; os detalhes ficam na consola.
- Não enfraquecer as verificações de Host, Origin, token e CSP.
- O Smart App Control bloqueia executáveis não assinados: testar neste PC qualquer dependência nativa e nunca contornar a proteção.
