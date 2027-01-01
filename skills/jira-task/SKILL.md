---
name: jira-task
description: Cria uma Tarefa, um Bug ou um Épico no Jira a partir de uma ideia ou especificação, com modelo próprio e pré-visualização. Usar quando o utilizador pede para criar, abrir ou registar uma tarefa, um bug ou um épico no Jira.
argument-hint: "[descrição da tarefa ou caminho de uma especificação]"
---

# Criar tarefa no Jira

Pedido: $ARGUMENTS

1. **Reunir a informação.** Usa o pedido, a conversa e, se ajudar, o código (só leitura). Não inventes requisitos: pergunta apenas o que for indispensável e assinala as suposições.
2. **Escrever o ficheiro JSON** em UTF-8, na pasta temporária da sessão e nunca no repositório:

   ```json
   {
     "type": "Tarefa",
     "summary": "Título curto que começa por um verbo",
     "repository": "nome-da-pasta-do-projeto",
     "labels": [],
     "priority": "Medium",
     "dueDate": null,
     "parent": "DEV-15",
     "sections": {
       "objetivo": "O resultado pretendido, numa frase.",
       "contexto": "Porque é preciso.",
       "descricao": "O que fazer.\n- Ponto um\n- Ponto dois",
       "criterios": "- Condição que se pode verificar",
       "fora_ambito": "O que não será feito."
     }
   }
   ```

   - Num **Bug**, as secções são `problema`, `passos`, `atual`, `esperado`, `criterios` e `notas`.
   - `parent` é o épico (a fase do projeto). O nome dele é a milestone do issue no GitHub. Sem ele, a pré-visualização lista os épicos em aberto: propõe o adequado, ou a criação de um.
   - Num **Épico**, as secções são `objetivo` (obrigatória) e `descricao`; o título é o nome da milestone.
   - Obrigatórias na Tarefa: `objetivo`, `descricao`, `criterios`. No Bug: `problema`, `passos`, `atual`, `esperado`.
   - `repository` é o nome da pasta em `projectsRoot`; fica como etiqueta e escolhe o projeto do Jira, segundo `jira.projects` em `config/devdex.local.json`.
   - `priority`: `Highest`, `High`, `Medium`, `Low` ou `Lowest`. `dueDate`: `AAAA-MM-DD`.
   - O texto aceita parágrafos, listas (`- ` e `1. `), `**negrito**`, `` `código` `` e blocos de código.
   - Sem segredos nem dados pessoais.
3. **Pré-visualizar** (não cria nada):

   ```
   powershell -NoProfile -ExecutionPolicy Bypass -File "${CLAUDE_SKILL_DIR}/scripts/New-JiraTask.ps1" -Spec "<ficheiro>"
   ```
4. **Mostrar a pré-visualização completa ao utilizador** e esperar aprovação explícita. Se pedir alterações, volta ao passo 2.
5. **Criar**, só depois da aprovação, com o código da pré-visualização aprovada: o mesmo comando com `-Create <código>`.
6. Indicar a chave e o link. Não mudar o estado nem criar branches.

Se o script falhar, mostra a mensagem dele e não contornes a validação. Se a criação ficar sem resposta, verifica se a tarefa existe antes de tentar de novo.
