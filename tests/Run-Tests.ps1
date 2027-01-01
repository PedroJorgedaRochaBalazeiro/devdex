# Testes sem rede nem dependências.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
. (Join-Path $root 'scripts\lib\Common.ps1')
. (Join-Path $root 'scripts\lib\Adf.ps1')
$script:failed = 0
function Assert { param([string]$Name, [bool]$Ok) if ($Ok) { "ok    $Name" } else { $script:failed++; "FALHA $Name" } }
function Get-ErrorText { param([scriptblock]$Action) try { & $Action | Out-Null; '' } catch { $_.Exception.Message } }

$temp = Join-Path ([IO.Path]::GetTempPath()) ('devdex-' + [guid]::NewGuid())
New-Item -ItemType Directory $temp | Out-Null
$oldEmail = $env:JIRA_EMAIL; $oldToken = $env:JIRA_API_TOKEN; $oldConfig = $env:DEVDEX_CONFIG
try {
    Get-ChildItem $root -Recurse -Filter *.ps1 | ForEach-Object {
        $errors = $null
        [void][Management.Automation.Language.Parser]::ParseFile($_.FullName, [ref]$null, [ref]$errors)
        Assert "sintaxe $($_.Name)" (-not $errors)
    }

    Assert 'config em falta dá erro claro' ((Get-ErrorText { Get-DevDexConfig "$temp\nada.json" }) -match 'devdex.example.json')
    $config = Get-DevDexConfig (Join-Path $root 'config\devdex.example.json')

    $env:JIRA_EMAIL = 'teste@example.com'; $env:JIRA_API_TOKEN = 'segredo-de-teste'
    function Invoke-RestMethod { param($Uri, $Method, $Headers, $TimeoutSec, $Body, $ContentType) $script:call = $PSBoundParameters }
    $null = Invoke-JiraApi '/rest/api/3/myself' -Config $config
    Assert 'usa o gateway da Atlassian' ($call.Uri -eq "https://api.atlassian.com/ex/jira/$($config.jira.cloudId)/rest/api/3/myself")
    $null = Invoke-JiraApi 'x' -Method POST -Body @{ t = 'Descrição' } -Config $config
    Assert 'envia o corpo em UTF-8' ([Text.Encoding]::UTF8.GetString($call.Body) -eq '{"t":"Descrição"}')
    function Invoke-RestMethod { throw 'detalhe segredo-de-teste' }
    $message = Get-ErrorText { Invoke-JiraApi 'x' -Config $config }
    Assert 'o erro não revela segredos' ($message -match 'O Jira recusou' -and $message -notmatch 'segredo')

    New-Item -ItemType Directory "$temp\repo\scripts", "$temp\repo\skills\exemplo", "$temp\repo\skills\ocupada", "$temp\alvo\ocupada" | Out-Null
    Copy-Item "$root\scripts\Install-Skills.ps1" "$temp\repo\scripts"
    'x' | Set-Content "$temp\repo\skills\exemplo\SKILL.md"; 'x' | Set-Content "$temp\repo\skills\ocupada\SKILL.md"
    1..2 | ForEach-Object { & "$temp\repo\scripts\Install-Skills.ps1" -Target "$temp\alvo" 3>$null 6>$null }
    Assert 'liga a skill' (Test-Path "$temp\alvo\exemplo\SKILL.md")
    Assert 'não substitui uma skill existente' (-not (Test-Path "$temp\alvo\ocupada\SKILL.md"))

    # Texto <-> ADF
    $text = "Olá **mundo**`n- um ``x```n- dois`n1. três`n```````n`$a = 1`n`n`$b`n``````"
    $adf = @{ type = 'doc'; content = @(ConvertTo-AdfBlocks $text) } | ConvertTo-Json -Depth 20 | ConvertFrom-Json
    Assert 'converte blocos para ADF' ((@($adf.content | ForEach-Object type) -join ',') -eq 'paragraph,bulletList,orderedList,codeBlock')
    Assert 'converte ADF para Markdown' ((ConvertFrom-Adf $adf) -eq "Olá **mundo**`n`n- um ``x```n- dois`n`n1. três`n`n```````n`$a = 1`n`n`$b`n``````")
    $rich = '{"content":[{"type":"table","content":[{"content":[{"content":[{"type":"paragraph","content":[{"type":"text","text":"A|B"}]}]}]}]},{"type":"paragraph","content":[{"type":"mention","attrs":{"text":"@Ana"}},{"type":"novo","content":[{"type":"text","text":" fim"}]}]}]}' | ConvertFrom-Json
    Assert 'lê tabelas, menções e tipos desconhecidos' ((ConvertFrom-Adf $rich) -eq "| A\|B |`n|---|`n`n@Ana fim")

    # Skills, com o Jira simulado e através de uma junction
    @{ jira = @{ site = 'https://exemplo.atlassian.net'; cloudId = [guid]::Empty; projectKey = 'DEV' }; projectsRoot = "$temp\repo" } | ConvertTo-Json | Set-Content "$temp\config.json" -Encoding UTF8
    $env:DEVDEX_CONFIG = "$temp\config.json"
    # Objeto partilhado: $script: apontaria para o script da skill, não para este.
    $mock = @{ posts = @(); bug = $false; open = 'Outra' }
    function Invoke-RestMethod {
        param($Uri, $Method, $Headers, $TimeoutSec, $Body, $ContentType)
        if ($Method -eq 'POST') { $mock.posts += [Text.Encoding]::UTF8.GetString($Body); return [pscustomobject]@{ key = 'DEV-9' } }
        $json = switch -Regex ($Uri) {
            '/project/DEV$' { '{"issueTypes":[{"id":"1","name":"Tarefa"},{"id":"3","name":"Épico","hierarchyLevel":1}' + $(if ($mock.bug) { ",{`"id`":`"2`",`"name`":`"$($mock.bug)`"}" }) + ']}' }
            'nextPageToken' { '{"issues":[{"key":"DEV-2","fields":{"summary":"' + $mock.open + '"}}]}'; break }
            '/search/jql' { '{"issues":[{"key":"DEV-1","fields":{"summary":"Primeira"}}],"nextPageToken":"p2"}' }
            '/myself$' { '{"accountId":"eu","displayName":"Teste"}' }
            '/comment' { '{"total":1,"comments":[{"author":{"displayName":"Ana"},"created":"2026-01-02T03:04:05","body":{"content":[{"type":"paragraph","content":[{"type":"text","text":"Boa ideia"}]}]}}]}' }
            '/issue/DEV-9\?' { '{"fields":{"summary":"Título","issuetype":{"name":"Tarefa"},"status":{"name":"A fazer"},"labels":["skills","..","nada"],"subtasks":[],"issuelinks":[],"attachment":[],"description":{"content":[{"type":"paragraph","content":[{"type":"text","text":"Descrição"}]}]}}}' }
        }
        $json | ConvertFrom-Json
    }
    New-Item -ItemType Junction "$temp\alvo\jira-task" -Target "$root\skills\jira-task" | Out-Null
    New-Item -ItemType Junction "$temp\alvo\task-analyse" -Target "$root\skills\task-analyse" | Out-Null
    $new = "$temp\alvo\jira-task\scripts\New-JiraTask.ps1"; $spec = "$temp\spec.json"
    $task = @{ type = 'Tarefa'; summary = 'Criar relatório'; repository = 'devdex'; labels = @(); priority = 'High'; sections = @{ objetivo = 'Ação'; descricao = '- um'; criterios = '- feito' } }
    function Save-Spec { [IO.File]::WriteAllText($spec, ($task | ConvertTo-Json -Depth 5)) }
    Save-Spec
    $preview = (& $new -Spec $spec) -join "`n"
    Assert 'a pré-visualização não cria nada' ($mock.posts.Count -eq 0 -and $preview -match 'Título: +Criar relatório' -and $preview -match '> Ação')
    $code = [regex]::Match($preview, 'Código: (\w+)').Groups[1].Value
    Assert 'recusa um código errado' ((Get-ErrorText { & $new -Spec $spec -Create 'errado' }) -match 'mudou' -and $mock.posts.Count -eq 0)
    $created = & $new -Spec $spec -Create $code
    $sent = $mock.posts[0]; $fields = ($sent | ConvertFrom-Json).fields
    Assert 'cria com o código aprovado' ($created -match 'CRIADA DEV-9' -and $mock.posts.Count -eq 1 -and $fields.assignee.accountId -eq 'eu' -and $fields.priority.name -eq 'High')
    Assert 'envia listas JSON corretas' ($sent -match '"labels":\["devdex"\]' -and $sent -notmatch '"Count"|\{\{' -and $fields.description.content[0].type -eq 'panel')
    $task.sections.objetivo = 'Outra coisa'; Save-Spec
    Assert 'exige nova pré-visualização se o conteúdo mudar' ((Get-ErrorText { & $new -Spec $spec -Create $code }) -match 'mudou')
    $mock.open = 'Criar relatório'
    Assert 'recusa títulos duplicados em qualquer página' ((Get-ErrorText { & $new -Spec $spec }) -match 'DEV-2')
    $mock.open = 'Outra'; $task.sections.criterios = ''; Save-Spec
    Assert 'exige as secções obrigatórias' ((Get-ErrorText { & $new -Spec $spec }) -match 'criterios')
    $epic = @{ type = 'Épico'; summary = 'Fase 2'; repository = 'devdex'; sections = @{ objetivo = 'Meta' } }
    [IO.File]::WriteAllText($spec, ($epic | ConvertTo-Json -Depth 5))
    Assert 'pré-visualiza um épico' (((& $new -Spec $spec) -join "`n") -match 'Tipo: +Épico')
    $task.sections.criterios = '- feito'; $task.parent = 'JOB-1'; Save-Spec
    Assert 'recusa um épico de outro projeto' ((Get-ErrorText { & $new -Spec $spec }) -match 'não é do projeto DEV')
    $task.Remove('parent'); Save-Spec
    Assert 'sem épico, avisa e lista os que há' (((& $new -Spec $spec) -join "`n") -match 'AVISO: sem épico[^\n]*\n  DEV-1 Primeira')
    $task.type = 'Bug'; $task.sections = @{ problema = 'Falha'; passos = '1. abrir'; atual = 'erro'; esperado = 'ok' }; Save-Spec
    Assert 'explica quando falta o tipo Bug' ((Get-ErrorText { & $new -Spec $spec }) -match 'não tem o tipo Bug')
    foreach ($name in 'Bug', 'Problema') {
        $mock.bug = $name
        Assert "pré-visualiza um Bug chamado $name" (((& $new -Spec $spec) -join "`n") -match 'Passos para reproduzir')
    }
    $read = (& "$temp\alvo\task-analyse\scripts\Get-JiraTask.ps1" -Key dev-9) -join "`n"
    Assert 'lê a tarefa, os comentários e o repositório' ($read -match '# DEV-9: Título' -and $read -match 'Boa ideia' -and $read -match 'Repositório local: .*\\repo\\skills\n' -and $mock.posts.Count -eq 1)

    $global = "$temp\claude\CLAUDE.md"
    $install = "$root\scripts\Install-GlobalContext.ps1"
    & $install -Target $global 6>$null
    Assert 'instala as regras globais' ((Get-FileHash $global).Hash -eq (Get-FileHash "$root\templates\CLAUDE.global.md").Hash)
    'meu' | Set-Content $global
    Assert 'não substitui regras globais diferentes' ((Get-ErrorText { & $install -Target $global }) -match '-Force' -and (Get-Content $global) -eq 'meu')
    & $install -Target $global -Force 6>$null
    Assert 'com -Force guarda uma cópia' ((Get-Content "$global.*.bak") -eq 'meu')

    $repo = "$temp\git"; git init -q $repo
    & "$root\scripts\New-ProjectContext.ps1" -Project $repo 6>$null
    Assert 'cria o CLAUDE.md do projeto' ((Get-Content "$repo\CLAUDE.md" -TotalCount 1) -eq '# git')
    'meu' | Set-Content "$repo\CLAUDE.md"; & "$root\scripts\New-ProjectContext.ps1" -Project $repo 6>$null
    Assert 'não substitui o CLAUDE.md do projeto' ((Get-Content "$repo\CLAUDE.md") -eq 'meu')
    New-Item -ItemType Directory "$repo\sub" | Out-Null
    & "$root\scripts\New-TaskNote.ps1" -Key dev-7 -Project "$repo\sub" -Summary 'Sessão $1' 6>$null
    $note = "$repo\.claude\tasks\DEV-7.md"
    Assert 'cria a nota na raiz do projeto' ((Get-Content $note -TotalCount 1 -Encoding UTF8) -eq '# DEV-7: Sessão $1')
    'meu' | Set-Content $note; & "$root\scripts\New-TaskNote.ps1" -Key DEV-7 -Project $repo 6>$null
    Assert 'não substitui uma nota' ((Get-Content $note) -eq 'meu')
    Assert 'a nota fica fora do Git' (-not (git -C $repo status --porcelain -uall | Select-String 'tasks'))
    Assert 'exclui a pasta uma só vez' (@(Get-Content "$repo\.git\info\exclude" | Where-Object { $_ -eq '/.claude/tasks/' }).Count -eq 1)
    Assert 'recusa chaves inválidas' ((Get-ErrorText { & "$root\scripts\New-TaskNote.ps1" -Key '..\x' -Project $repo }) -ne '')

    git -C $repo config user.name teste; git -C $repo config user.email teste@example.com
    git -C $repo config commit.gpgsign false
    git -C $repo config core.hooksPath ((Join-Path $root '.githooks') -replace '\\', '/')
    $ErrorActionPreference = 'Continue'
    'ola' | Set-Content "$repo\a.txt"; git -C $repo add .; git -C $repo commit -qm a 2>$null
    Assert 'o hook aceita um commit normal' ($LASTEXITCODE -eq 0)
    'X=1' | Set-Content "$repo\.env"; git -C $repo add -f .env; git -C $repo commit -qm b 2>$null
    Assert 'o hook recusa .env' ($LASTEXITCODE -ne 0)
    git -C $repo rm -qf --cached .env
    ('gh' + 'p_' + 'a' * 36) | Set-Content "$repo\b.txt"; git -C $repo add b.txt; git -C $repo commit -qm c 2>$null
    Assert 'o hook recusa tokens' ($LASTEXITCODE -ne 0)
    # Ligações a bases de dados: password no Gestor de Credenciais, nunca no ficheiro nem na saída
    $ErrorActionPreference = 'Stop'
    $project = 'teste-' + [guid]::NewGuid().ToString('N')
    $connections = "$temp\databases.json"
    $set = "$root\scripts\Set-DatabaseConnection.ps1"
    New-Item -ItemType Directory "$temp\repo\$project\.git" | Out-Null
    "A=1`nDATABASE_URL=`"postgresql+psycopg://ana:s%40gr%C3%A9do@127.0.0.1:5433/loja?x=1`"`nMAU=postgresql://ana:segredo" | Set-Content "$temp\repo\$project\.env" -Encoding UTF8
    try {
        $output = & $set -Project $project -Name DEV -Environment DEV -FromEnv DATABASE_URL -Path $connections 6>&1 | Out-String
        $output += & $set -Project $project -Name OUTRA -Environment TEST -FromEnv DATABASE_URL -Path $connections 6>&1 | Out-String
        $file = Get-Content $connections -Raw -Encoding UTF8
        $saved = @($file | ConvertFrom-Json | ForEach-Object { $_ })
        Assert 'guarda a ligação a partir do .env' ($saved.Count -eq 2 -and $saved[0].host -eq '127.0.0.1' -and $saved[0].port -eq 5433 -and $saved[0].database -eq 'loja')
        Assert 'não mostra nem escreve a password' (($output + $file) -notmatch 's(@|%40)gr')
        $password = & powershell -NoProfile -ExecutionPolicy Bypass -File "$root\scripts\Get-DatabasePassword.ps1" -Target "DevDex:$project/DEV"
        Assert 'lê a password do Gestor de Credenciais' ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($password)) -ceq 's@grédo')
        $message = Get-ErrorText { & $set -Project $project -Name X -Environment DEV -FromEnv MAU -Path $connections }
        Assert 'um endereço inválido não revela a password' ($message -match 'MAU' -and $message -notmatch 'segredo')
        Assert 'exige o ambiente' ((Get-ErrorText { & $set -Project $project -Name X -FromEnv DATABASE_URL -Path $connections }) -match 'ambiente')
    } finally {
        foreach ($name in 'DEV', 'OUTRA') { & $set -Project $project -Name $name -Remove -Path $connections 6>$null }
    }
    $null = & powershell -NoProfile -ExecutionPolicy Bypass -File "$root\scripts\Get-DatabasePassword.ps1" -Target "DevDex:$project/DEV"
    Assert 'remove a ligação e a password' ($LASTEXITCODE -eq 1 -and @(Get-Content $connections -Raw | ConvertFrom-Json | ForEach-Object { $_ }).Count -eq 0)
} finally {
    $env:JIRA_EMAIL = $oldEmail; $env:JIRA_API_TOKEN = $oldToken; $env:DEVDEX_CONFIG = $oldConfig
    foreach ($link in 'exemplo', 'jira-task', 'task-analyse') {
        if (Test-Path "$temp\alvo\$link") { [IO.Directory]::Delete("$temp\alvo\$link") }
    }
    Remove-Item $temp -Recurse -Force
}
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'Test-Workflow.ps1')
$script:failed += $LASTEXITCODE
"$($script:failed) falha(s)"
exit $script:failed
