# Regras para todos os projetos

## Comunicação
- Responder em português de Portugal, de forma direta. Código e identificadores em inglês, salvo convenção do projeto.
- Mostrar ao utilizador erros seguros; os detalhes técnicos ficam nos logs.

## Contexto
- Uma tarefa = uma branch = uma conversa = uma nota.
- Numa branch com uma chave do Jira (ex.: `feature/DEV-12-login`), ler primeiro `.claude/tasks/DEV-12.md`, se existir.
- Atualizar a nota quando houver uma decisão, uma mudança de estado e antes de terminar. Substituir o que ficou desatualizado; não fazer um diário.
- A nota orienta, mas o código e o Git é que mandam: confirmar o estado real antes de agir.
- Ler só os ficheiros necessários e não repetir na nota o que o código ou o Git já dizem.

## Segurança
- Nunca mostrar, registar ou guardar segredos em conversas, logs, linhas de comando, notas ou Git.
- Nunca fazer commit de `.env`, chaves ou configuração local.
- Antes de criar ou alterar algo num serviço externo, mostrar uma pré-visualização e esperar aprovação.

## Git
- Trabalhar em `feature/<KEY>-<resumo>` e integrar por PR. Nunca fazer force-push.
- Não apagar nem reverter alterações que o utilizador deixou fora de um commit.
- Correr os testes do projeto antes de cada commit e dizer claramente o que falhou ou ficou por testar.
