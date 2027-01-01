---
name: to-testing
description: Fase final de uma tarefa - revê as alterações da branch, faz os commits, abre o PR, passa a tarefa para In Review no Jira e atualiza o issue no GitHub, com pré-visualização. Usar quando o utilizador diz que terminou uma tarefa ou pede para a enviar para testes ou revisão.
argument-hint: "<KEY>"
---

# Enviar uma tarefa para revisão

Tarefa: $ARGUMENTS (sem chave, usa a da branch atual)

1. **Rever.** Lê a nota `.claude/tasks/<KEY>.md`, os critérios de aceitação da tarefa e todas as alterações: `git status`, `git diff`, `git diff --cached` e os commits da branch.
   - Procura erros, critérios por cumprir, código de debug, configuração local, segredos e ficheiros sem relação com a tarefa.
   - O que não pertence fica **fora do commit, sem ser apagado nem revertido**, e é indicado ao utilizador.
   - Se faltar algo importante, para e diz o quê.
2. **Testar** com os comandos do `CLAUDE.md` do projeto. Se falharem, para. Não corras testes que usem bases de dados partilhadas sem autorização.
3. **Fazer os commits**, só no PC:
   - Nunca na `main`; adiciona os ficheiros pelo nome, nunca com `git add -A` ou `git add .`.
   - Um commit por alteração lógica, com `<KEY> <resumo no infinitivo>` e o porquê no corpo quando não for óbvio.
4. **Escrever o PR** num ficheiro JSON em UTF-8, na pasta temporária da sessão: `{"title": "<KEY> <resumo>", "body": "..."}`. O texto tem estas secções:
   - O script junta `Closes #<issue>` ao início; não o escrevas.
   - `## Motivo`, `## Alterações`, `## Testes` (só o que foi mesmo corrido) e `## Por validar` (se houver).
5. **Pré-visualizar** (não publica nada):

   ```
   powershell -NoProfile -ExecutionPolicy Bypass -File "${CLAUDE_SKILL_DIR}/scripts/Publish-Task.ps1" -Key <KEY> -Spec "<ficheiro>" -Project "<repositório>"
   ```
6. **Mostrar ao utilizador** a pré-visualização completa, os avisos e o que ficou de fora. Espera aprovação explícita.
7. **Publicar**, só depois da aprovação: o mesmo comando com `-Publish <código>`. Envia a branch, abre o PR, que fecha o issue quando for integrado, e passa o issue, o PR e a tarefa para revisão.
8. Atualiza a nota com o link do PR e o que falta validar. Não integres o PR: isso é feito com `/task-finish`, depois de o utilizador o aprovar.

Nunca faças force-push nem reescrevas commits já publicados. Se a publicação falhar a meio, corrige a causa e repete: o script não duplica o PR.
