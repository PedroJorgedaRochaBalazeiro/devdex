# Plano

Cada fase termina com testes, commit e validação manual antes da seguinte.

## Parte A: contexto e skills

- [x] **0. Base:** repositório, ligações ao GitHub e ao Jira, instalação das skills
- [x] **1. Contexto:** `CLAUDE.md` global e por projeto, nota por tarefa
- [x] **2. Jira:** `/jira-task` e `/task-analyse`
- [x] **3. GitHub:** `/task-start`, `/to-testing` e `/task-finish`, com issues, etiquetas e milestones
- [x] **4. Projeto-piloto:** [job-tracker](https://github.com/PedroJorgedaRochaBalazeiro/job-tracker), API em Python com PostgreSQL e testes automáticos

## Parte B: IDE

Servidor local em Node com a interface numa janela do Edge. O Electron foi posto de parte porque o executável não é assinado e o Smart App Control do Windows bloqueia-o.

- [x] **1. Esqueleto:** layout, tema e atalhos
- [x] **2. Tarefas:** Jira, PR e estado da branch
- [x] **3. Terminais:** conversa Claude persistente por tarefa
- [x] **4. Editor:** ficheiros, pesquisa, diff e blame
- [x] **5. Python:** autocomplete, diagnósticos e pytest
- [x] **6. PostgreSQL:** explorador e consola com proteção de PROD
- [x] **7. Servidor MCP:** contexto, editor, testes e bases de dados disponíveis para o Claude

Mais tarde: Teams e `/kickoff`.
