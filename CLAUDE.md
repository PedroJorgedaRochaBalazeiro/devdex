# DevDex

Skills do Claude Code (PowerShell) e, mais tarde, um IDE em Electron. Plano em `docs/plano.md`.

- Responder em português de Portugal.
- Repositório público: nunca incluir segredos, dados pessoais ou material de empresas.
- Scripts compatíveis com Windows PowerShell 5.1, guardados em UTF-8 com BOM.
- Pedidos ao Jira sempre por `Invoke-JiraApi` (`scripts/lib/Common.ps1`).
- Mostrar pré-visualização e esperar aprovação antes de criar ou alterar algo no Jira ou no GitHub.
- Trabalhar em `feature/<KEY>-<resumo>` com PR para `main`; nunca fazer force-push.
- Antes de cada commit: `powershell -ExecutionPolicy Bypass -File tests/Run-Tests.ps1`.
