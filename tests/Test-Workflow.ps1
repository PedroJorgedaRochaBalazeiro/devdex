# Testes de /task-start e /to-testing com um GitHub e um Jira simulados. Não usa a rede.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
. (Join-Path $root 'scripts\lib\Common.ps1')
. (Join-Path $root 'scripts\lib\Workflow.ps1')
$script:failed = 0
function Assert { param([string]$Name, [bool]$Ok) if ($Ok) { "ok    $Name" } else { $script:failed++; "FALHA $Name" } }
function Get-ErrorText { param([scriptblock]$Action) try { & $Action | Out-Null; '' } catch { $_.Exception.Message } }

$temp = Join-Path ([IO.Path]::GetTempPath()) ('devdex-' + [guid]::NewGuid())
New-Item -ItemType Directory $temp, "$temp\projetos", "$temp\skills" | Out-Null
$old = @{}
foreach ($name in 'JIRA_EMAIL', 'JIRA_API_TOKEN', 'DEVDEX_CONFIG', 'DEVDEX_GH', 'DEVDEX_TEST_LOG') { $old[$name] = [Environment]::GetEnvironmentVariable($name) }
try {
    $env:JIRA_EMAIL = 'teste@example.com'; $env:JIRA_API_TOKEN = 'segredo-de-teste'
    $env:DEVDEX_CONFIG = "$temp\config.json"; $env:DEVDEX_GH = "$temp\gh.ps1"; $env:DEVDEX_TEST_LOG = "$temp\gh.log"
    @{ jira = @{ site = 'https://exemplo.atlassian.net'; cloudId = [guid]::Empty; projectKey = 'DEV' }; projectsRoot = "$temp\projetos" } | ConvertTo-Json | Set-Content $env:DEVDEX_CONFIG -Encoding UTF8
    # GitHub simulado, com estado: issues e PRs partilham números, como no verdadeiro.
    [IO.File]::WriteAllText($env:DEVDEX_GH, @'
$path = $env:DEVDEX_TEST_LOG
$db = [IO.File]::ReadAllText($path) | ConvertFrom-Json
function Save { [IO.File]::WriteAllText($path, ($db | ConvertTo-Json -Depth 10)) }
function Out-List($items) { $items = @($items | Where-Object { $_ }); if ($items.Count) { ConvertTo-Json $items -Depth 10 } else { '[]' } }
$url = [string]$args[1]
$method = if ($args -contains '--method') { $args[[array]::IndexOf($args, '--method') + 1] } else { 'GET' }
$body = if ($args -contains '--input') { [IO.File]::ReadAllText($args[[array]::IndexOf($args, '--input') + 1]) | ConvertFrom-Json }
if ($method -ne 'GET') { $db.writes += "$method $url" }
if ($args[0] -eq 'repo') { '{"nameWithOwner":"dono/app","isPrivate":false}'; exit 0 }
if ($url -eq 'user') { '{"login":"dono"}'; exit 0 }
if ($args[0] -eq 'pr') {
    $pulls = @($db.items | Where-Object { $_.pull_request })
    if ($url -eq 'list') { Out-List @($pulls | ForEach-Object { @{ number = $_.number; state = $_.pr; headRefName = $_.head; isCrossRepository = $false } }); exit 0 }
    $id = [int]$args[2]; $pull = @($pulls | Where-Object { $_.number -eq $id })[0]
    if ($url -eq 'view') {
        @{ number = $pull.number; title = $pull.title; url = $pull.html_url; state = $pull.pr; isDraft = $false; headRefName = $pull.head; headRefOid = $db.sha
            baseRefName = 'main'; mergeable = $db.mergeable; reviewDecision = ''; statusCheckRollup = @($db.checks | ForEach-Object { @{ status = 'COMPLETED'; conclusion = $_ } }) } | ConvertTo-Json -Depth 5
        exit 0
    }
    $db.writes += "merge $($args -join ' ')"; $pull.pr = 'MERGED'; $pull.state = 'closed'; Save; exit 0
}
if ($url -match '/pulls\?') { Out-List @($db.items | Where-Object { $_.pull_request -and $_.pr -eq 'OPEN' }); exit 0 }
if ($url -match '/(labels|milestones|issues|pulls)(?:/(\d+))?(?:\?|$)') {
    $kind = $Matches[1]; $number = [int]$Matches[2]
    if ($method -eq 'POST') {
        if ($db.fail -eq $kind) { exit 1 }
        if ($kind -eq 'labels') { $db.labels += $body; Save; '{}'; exit 0 }
        if ($kind -eq 'milestones') { $item = [pscustomobject]@{ number = 1; title = $body.title }; $db.milestones += $item }
        else {
            $id = @($db.items).Count + 1
            $item = [pscustomobject]@{ number = $id; title = $body.title; body = $body.body; html_url = "https://exemplo/$id"; labels = @(); assignees = @(); milestone = $null; state = 'open'; head = $body.head; base = $body.base; pr = $null; pull_request = $null }
            if ($kind -eq 'pulls') { $item.pull_request = @{ url = 'x' }; $item.pr = 'OPEN' }
            $db.items += $item
        }
        Save; $item | ConvertTo-Json -Depth 10; exit 0
    }
    if ($number) {
        $item = @($db.items | Where-Object { $_.number -eq $number })[0]
        if ($method -eq 'PATCH') {
            foreach ($field in $body.PSObject.Properties) {
                if ($field.Name -eq 'labels') { $item.labels = @($field.Value | ForEach-Object { @{ name = $_ } }) }
                elseif ($field.Name -eq 'assignees') { $item.assignees = @($field.Value | ForEach-Object { @{ login = $_ } }) }
                elseif ($field.Name -ne 'state_reason') { $item.($field.Name) = $field.Value }
            }
            Save
        }
        $item | ConvertTo-Json -Depth 10; exit 0
    }
    Out-List $(if ($kind -eq 'issues') { $db.items } else { $db.$kind }); exit 0
}
exit 1
'@)
    $db = @{ items = @(); labels = @(@{ name = 'bug' }); milestones = @(); writes = @(); checks = @('SUCCESS', 'SKIPPED'); mergeable = 'MERGEABLE'; sha = ''; fail = '' }
    function Get-Db { [IO.File]::ReadAllText($env:DEVDEX_TEST_LOG) | ConvertFrom-Json }
    function Set-Db { param([hashtable]$Values) $now = Get-Db; foreach ($k in $Values.Keys) { $now.$k = $Values[$k] }; [IO.File]::WriteAllText($env:DEVDEX_TEST_LOG, ($now | ConvertTo-Json -Depth 10)) }
    [IO.File]::WriteAllText($env:DEVDEX_TEST_LOG, ($db | ConvertTo-Json -Depth 10))
    $jira = @{ status = 'A fazer'; moves = @(); epic = 'Fase 1: Base' }
    $category = @{ 'A fazer' = 'new'; 'Em Progresso' = 'indeterminate'; 'In Review' = 'indeterminate'; 'Concluído' = 'done' }
    function Invoke-RestMethod {
        param($Uri, $Method, $Headers, $TimeoutSec, $Body, $ContentType)
        if ($Method -eq 'POST') {
            $jira.status = @{ '2' = 'Em Progresso'; '3' = 'In Review'; '9' = 'Concluído' }[([Text.Encoding]::UTF8.GetString($Body) | ConvertFrom-Json).transition.id]
            $jira.moves += $jira.status
            return
        }
        if ($Uri -match '/transitions$') { return '{"transitions":[{"id":"9","to":{"name":"Concluído","statusCategory":{"key":"done"}}},{"id":"3","to":{"name":"In Review"}},{"id":"2","to":{"name":"Em Progresso"}}]}' | ConvertFrom-Json }
        if ($Uri -match '/myself$') { return [pscustomobject]@{ accountId = 'eu' } }
        $parent = if ($jira.epic) { [pscustomobject]@{ fields = [pscustomobject]@{ summary = $jira.epic; issuetype = [pscustomobject]@{ hierarchyLevel = 1 } } } }
        [pscustomobject]@{ fields = [pscustomobject]@{ summary = 'Início de sessão: opção "lembrar"'; labels = @('app', 'outra'); parent = $parent; assignee = [pscustomobject]@{ accountId = 'eu' }
            status = [pscustomobject]@{ name = $jira.status; statusCategory = [pscustomobject]@{ key = $category[$jira.status] } } } }
    }

    Assert 'cria nomes de branch simples' ((ConvertTo-Slug 'Criação de Relatórios: versão 2!') -eq 'criacao-de-relatorios-versao-2')
    Assert 'corta nomes longos entre palavras' ((ConvertTo-Slug 'uma frase bastante comprida para uma branch de teste') -eq 'uma-frase-bastante-comprida-para-uma')

    $repo = "$temp\projetos\app"
    git init -q --bare -b main "$temp\origin.git"; git init -q -b main $repo
    git -C $repo remote add origin "$temp\origin.git"
    foreach ($pair in 'user.name=teste', 'user.email=1+teste@users.noreply.github.com', 'commit.gpgsign=false', 'core.autocrlf=false', 'core.hooksPath=/dev/null') { $k, $v = $pair -split '=', 2; git -C $repo config $k $v }
    function Add-Commit { param([string]$File, [string]$Text, [string]$Message) [IO.File]::WriteAllText("$repo\$File", $Text); git -C $repo add -f -- $File; git -C $repo commit -q -m $Message }
    Add-Commit 'a.txt' 'a' 'inicio'; git -C $repo push -q origin main

    foreach ($name in 'task-start', 'to-testing', 'task-finish') { New-Item -ItemType Junction "$temp\skills\$name" -Target "$root\skills\$name" | Out-Null }
    $start = "$temp\skills\task-start\scripts\Start-Task.ps1"; $send = "$temp\skills\to-testing\scripts\Publish-Task.ps1"; $finish = "$temp\skills\task-finish\scripts\Complete-Task.ps1"
    $branch = 'feature/DEV-7-inicio-de-sessao-opcao-lembrar'

    # /task-start
    $plan = (& $start -Key dev-7) -join "`n"
    Assert 'o plano não altera nada' ($plan -match [regex]::Escape($branch) -and (git -C $repo branch --show-current) -eq 'main' -and -not $jira.moves -and -not (Get-Db).writes)
    Assert 'o plano mostra o issue público, a etiqueta, o responsável e a milestone' ($plan -match 'criar em dono/app \(público\)' -and $plan -match 'Etiqueta: +em progresso' -and $plan -match 'Responsável: dono' -and $plan -match 'Milestone: +Fase 1: Base')
    [IO.File]::WriteAllText("$repo\solto.txt", 'x')
    Assert 'recusa alterações por guardar' ((Get-ErrorText { & $start -Key DEV-7 -Apply }) -match 'por guardar' -and (Test-Path "$repo\solto.txt"))
    Remove-Item "$repo\solto.txt"
    $null = & $start -Key DEV-7 -Apply
    Assert 'cria a branch, a nota e move a tarefa' ((git -C $repo branch --show-current) -eq $branch -and (Test-Path "$repo\.claude\tasks\DEV-7.md") -and $jira.status -eq 'Em Progresso')
    $now = Get-Db; $issue = @($now.items)[0]
    Assert 'cria o issue com etiqueta, responsável e milestone' (@($now.items).Count -eq 1 -and $issue.title -eq 'DEV-7 Início de sessão: opção "lembrar"' -and $issue.labels[0].name -eq 'em progresso' -and $issue.assignees[0].login -eq 'dono' -and $issue.milestone -eq 1 -and $now.milestones[0].title -eq 'Fase 1: Base')
    Assert 'o issue público não leva o endereço do Jira' ($issue.body -notmatch 'http|atlassian')
    $issue.labels += @{ name = 'bug' }; Set-Db @{ items = @($issue) }
    git -C $repo switch -q main; $null = & $start -Key DEV-7 -Apply
    $now = Get-Db
    Assert 'repetir não duplica issue, etiquetas nem milestone' (@($now.items).Count -eq 1 -and @($now.labels).Count -eq 3 -and @($now.milestones).Count -eq 1)
    Assert 'mantém as outras etiquetas' ((@($now.items[0].labels | ForEach-Object name) | Sort-Object) -join ',' -eq 'bug,em progresso')
    Assert 'reutiliza a branch e não repete a mudança de estado' ((git -C $repo branch --show-current) -eq $branch -and $jira.moves.Count -eq 1)
    $jira.status = 'In Review'; $null = & $start -Key DEV-7 -Apply
    Assert 'não anda para trás no Jira nem no GitHub' ($jira.status -eq 'In Review' -and (Get-Db).items[0].labels.name -contains 'em revisão')
    $jira.epic = $null; Assert 'avisa quando falta o épico' (((& $start -Key DEV-7) -join "`n") -match 'AVISO: DEV-7 não tem épico'); $jira.epic = 'Fase 1: Base'
    $jira.status = 'Concluído'
    Assert 'recusa tarefas concluídas' ((Get-ErrorText { & $start -Key DEV-7 }) -match 'já está')
    $jira.status = 'Em Progresso'

    # /to-testing
    $spec = "$temp\pr.json"; [IO.File]::WriteAllText($spec, '{"title":"DEV-7 Opção \"lembrar\"","body":"## Motivo\nDescrição"}')
    $publish = @{ Key = 'DEV-7'; Spec = $spec; Project = $repo }
    Assert 'recusa sem commits' ((Get-ErrorText { & $send @publish }) -match 'Não há commits')
    Add-Commit 'b.txt' 'b' 'DEV-7 Adicionar opção'
    [IO.File]::WriteAllText("$repo\debug.txt", 'x')
    $preview = (& $send @publish) -join "`n"
    $onRemote = { git -C "$temp\origin.git" for-each-ref --format='%(objectname)' "refs/heads/$branch" }
    Assert 'a pré-visualização não publica' ($preview -match 'Adicionar opção' -and -not (& $onRemote) -and @((Get-Db).items).Count -eq 1)
    Assert 'indica o que fica de fora' ($preview -match 'AVISO: ficam de fora[^\n]*\n[^\n]*debug\.txt')
    $code = [regex]::Match($preview, 'Código: (\w+)').Groups[1].Value
    Add-Commit 'c.txt' 'c' 'DEV-7 Outra'
    Assert 'exige nova pré-visualização se houver mais commits' ((Get-ErrorText { & $send @publish -Publish $code }) -match 'mudaram' -and -not (& $onRemote))
    $code = [regex]::Match(((& $send @publish) -join "`n"), 'Código: (\w+)').Groups[1].Value
    Set-Db @{ fail = 'pulls' }
    Assert 'uma falha a meio é explicada' ((Get-ErrorText { & $send @publish -Publish $code }) -match 'GitHub recusou')
    Set-Db @{ fail = '' }
    $null = & $send @publish -Publish $code
    $now = Get-Db; $sent = @($now.items)[1]
    Assert 'publica a branch, o PR e move a tarefa' ((& $onRemote) -eq (git -C $repo rev-parse HEAD) -and $sent.title -eq 'DEV-7 Opção "lembrar"' -and $sent.base -eq 'main' -and $jira.status -eq 'In Review')
    Assert 'o PR fecha o issue e ambos ficam em revisão' ($sent.body.StartsWith('Closes #1') -and $sent.milestone -eq 1 -and $sent.labels[0].name -eq 'em revisão' -and $now.items[0].labels.name -contains 'em revisão' -and $now.items[0].labels.name -notcontains 'em progresso')
    Assert 'associa a branch à do GitHub' ((git -C $repo for-each-ref --format='%(upstream:short)' "refs/heads/$branch") -eq "origin/$branch")
    Assert 'não apaga o que ficou de fora' (Test-Path "$repo\debug.txt")
    $null = & $send @publish -Publish $code
    Assert 'repetir não duplica o PR' (@((Get-Db).items).Count -eq 2)

    Add-Commit 'd.txt' ('gh' + 'p_' + 'a' * 36) 'DEV-7 Segredo'; Add-Commit 'd.txt' 'limpo' 'DEV-7 Limpar'
    $message = Get-ErrorText { & $send @publish }
    Assert 'recusa segredos no histórico sem os mostrar' ($message -match 'possível segredo' -and $message -notmatch 'aaaa')
    git -C $repo reset -q --hard HEAD~2; Add-Commit '.env' 'X=1' 'DEV-7 Env'
    Assert 'recusa ficheiros sensíveis' ((Get-ErrorText { & $send @publish }) -match '\.env')
    git -C $repo reset -q --hard HEAD~2
    Assert 'recusa quando seria preciso force-push' ((Get-ErrorText { & $send @publish }) -match 'commits que não estão no PC')
    git -C $repo switch -q main
    Assert 'recusa publicar a partir da main' ((Get-ErrorText { & $send @publish }) -match 'branch atual')

    # /task-finish
    git -C $repo switch -q $branch; git -C $repo reset -q --hard "origin/$branch"; Remove-Item "$repo\debug.txt"
    Set-Db @{ sha = (git -C $repo rev-parse HEAD); checks = @('SUCCESS', 'FAILURE') }
    Assert 'recusa com verificações a falhar' ((Get-ErrorText { & $finish -Key DEV-7 }) -match 'a falhar')
    Set-Db @{ checks = @() }
    Assert 'recusa sem verificações' ((Get-ErrorText { & $finish -Key DEV-7 }) -match 'não tem verificações')
    Set-Db @{ checks = @('SUCCESS'); mergeable = 'CONFLICTING' }
    Assert 'recusa com conflitos' ((Get-ErrorText { & $finish -Key DEV-7 }) -match 'conflitos')
    Set-Db @{ mergeable = 'MERGEABLE' }
    $preview = (& $finish -Key dev-7) -join "`n"; $code = [regex]::Match($preview, 'Código: (\w+)').Groups[1].Value
    Assert 'a pré-visualização não integra' ($preview -match '#1 fica fechado' -and -not ((Get-Db).writes -match '^merge') -and $jira.status -eq 'In Review')
    Assert 'recusa integrar com um código errado' ((Get-ErrorText { & $finish -Key DEV-7 -Merge 'errado' }) -match 'mudou')
    Add-Commit 'e.txt' 'e' 'DEV-7 Por enviar'
    Assert 'recusa com commits por enviar' ((Get-ErrorText { & $finish -Key DEV-7 -Merge $code }) -match 'não é igual')
    git -C $repo push -q origin $branch; Set-Db @{ sha = (git -C $repo rev-parse HEAD) }
    Assert 'um commit novo invalida a aprovação' ((Get-ErrorText { & $finish -Key DEV-7 -Merge $code }) -match 'mudou' -and -not ((Get-Db).writes -match '^merge'))
    $code = [regex]::Match(((& $finish -Key DEV-7) -join "`n"), 'Código: (\w+)').Groups[1].Value
    git -C "$temp\origin.git" branch -q -D $branch # O GitHub apaga-a no merge.
    $null = & $finish -Key DEV-7 -Merge $code
    $now = Get-Db; $call = [string]@($now.writes -match '^merge')[0]
    Assert 'integra só o commit aprovado' ($call -match "--squash .*--match-head-commit $($now.sha)" -and $call -notmatch '--admin|--auto')
    Assert 'fecha o issue, tira a etiqueta e conclui no Jira' ($now.items[0].state -eq 'closed' -and (@($now.items[0].labels | ForEach-Object name) -join ',') -eq 'bug' -and -not @($now.items[1].labels) -and $jira.status -eq 'Concluído')
    Assert 'limpa a referência da branch apagada' (-not (git -C $repo branch -r --list "origin/$branch"))
    Assert 'volta à main' ((git -C $repo branch --show-current) -eq 'main')
    $jira.status = 'In Review'
    $preview = (& $finish -Key DEV-7) -join "`n"; $null = & $finish -Key DEV-7 -Merge $code
    Assert 'repetir completa o que falta sem novo merge' ($preview -match 'já foi feito' -and @((Get-Db).writes -match '^merge').Count -eq 1 -and $jira.status -eq 'Concluído')

    # Um projeto do Jira por repositório
    $config = '{"jira":{"projectKey":"DEV","projects":{"app":"APP","outro":"JOB"}},"projectsRoot":""}' | ConvertFrom-Json; $config.projectsRoot = "$temp\projetos"
    Assert 'cada repositório usa o seu projeto' ((Get-ProjectKey $config 'app') -eq 'APP' -and (Get-ProjectKey $config 'novo') -eq 'DEV' -and (Get-ProjectKey $config) -eq 'DEV')
    Assert 'sem etiqueta, usa o repositório do projeto' ((Split-Path (Resolve-TaskRepository -Key 'APP-1' -Config $config) -Leaf) -eq 'app')

    # Acentos lidos como UTF-8 por outro processo, tal como no Bash
    $info = New-Object Diagnostics.ProcessStartInfo 'powershell.exe', "-NoProfile -ExecutionPolicy Bypass -Command `". '$root\scripts\lib\Common.ps1'; Set-Utf8Output; 'Concluído'`""
    $info.UseShellExecute = $false; $info.RedirectStandardOutput = $true; $info.StandardOutputEncoding = [Text.Encoding]::UTF8; $info.CreateNoWindow = $true
    $process = [Diagnostics.Process]::Start($info); $text = $process.StandardOutput.ReadToEnd(); $process.WaitForExit()
    Assert 'a saída das skills é UTF-8' ($text.Trim() -eq 'Concluído')
} finally {
    foreach ($name in $old.Keys) { [Environment]::SetEnvironmentVariable($name, $old[$name]) }
    foreach ($name in 'task-start', 'to-testing', 'task-finish') { if (Test-Path "$temp\skills\$name") { [IO.Directory]::Delete("$temp\skills\$name") } }
    Remove-Item $temp -Recurse -Force
}
"$($script:failed) falha(s) no fluxo de tarefas"
exit $script:failed
