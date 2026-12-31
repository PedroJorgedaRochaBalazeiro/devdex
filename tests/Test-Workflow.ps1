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
    [IO.File]::WriteAllText($env:DEVDEX_GH, @'
if ($args[0] -eq 'repo') { '{"nameWithOwner":"dono/app","isPrivate":false}'; exit 0 }
if ($args -contains 'POST') {
    [IO.File]::AppendAllText($env:DEVDEX_TEST_LOG, [IO.File]::ReadAllText($args[$args.IndexOf('--input') + 1]))
    '{"html_url":"https://exemplo/pr/1"}'; exit 0
}
if (Test-Path $env:DEVDEX_TEST_LOG) { '[{"html_url":"https://exemplo/pr/1"}]' } else { '[]' }
exit 0
'@)
    $jira = @{ status = 'A fazer'; moves = @() }
    $category = @{ 'A fazer' = 'new'; 'Em Progresso' = 'indeterminate'; 'In Review' = 'indeterminate'; 'Concluído' = 'done' }
    function Invoke-RestMethod {
        param($Uri, $Method, $Headers, $TimeoutSec, $Body, $ContentType)
        if ($Method -eq 'POST') {
            $jira.status = @{ '2' = 'Em Progresso'; '3' = 'In Review' }[([Text.Encoding]::UTF8.GetString($Body) | ConvertFrom-Json).transition.id]
            $jira.moves += $jira.status
            return
        }
        if ($Uri -match '/transitions$') { return '{"transitions":[{"id":"9","to":{"name":"Concluído"}},{"id":"3","to":{"name":"In Review"}},{"id":"2","to":{"name":"Em Progresso"}}]}' | ConvertFrom-Json }
        [pscustomobject]@{ fields = [pscustomobject]@{ summary = 'Início de sessão: opção "lembrar"'; labels = @('app', 'outra')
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

    foreach ($name in 'task-start', 'to-testing') { New-Item -ItemType Junction "$temp\skills\$name" -Target "$root\skills\$name" | Out-Null }
    $start = "$temp\skills\task-start\scripts\Start-Task.ps1"; $send = "$temp\skills\to-testing\scripts\Publish-Task.ps1"
    $branch = 'feature/DEV-7-inicio-de-sessao-opcao-lembrar'

    # /task-start
    $plan = (& $start -Key dev-7) -join "`n"
    Assert 'o plano não altera nada' ($plan -match [regex]::Escape($branch) -and (git -C $repo branch --show-current) -eq 'main' -and -not $jira.moves)
    [IO.File]::WriteAllText("$repo\solto.txt", 'x')
    Assert 'recusa alterações por guardar' ((Get-ErrorText { & $start -Key DEV-7 -Apply }) -match 'por guardar' -and (Test-Path "$repo\solto.txt"))
    Remove-Item "$repo\solto.txt"
    $null = & $start -Key DEV-7 -Apply
    Assert 'cria a branch, a nota e move a tarefa' ((git -C $repo branch --show-current) -eq $branch -and (Test-Path "$repo\.claude\tasks\DEV-7.md") -and $jira.status -eq 'Em Progresso')
    git -C $repo switch -q main; $null = & $start -Key DEV-7 -Apply
    Assert 'reutiliza a branch e não repete a mudança de estado' ((git -C $repo branch --show-current) -eq $branch -and $jira.moves.Count -eq 1)
    $jira.status = 'In Review'; $null = & $start -Key DEV-7 -Apply
    Assert 'não anda para trás no Jira' ($jira.status -eq 'In Review')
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
    Assert 'a pré-visualização não publica' ($preview -match 'Adicionar opção' -and -not (& $onRemote) -and -not (Test-Path $env:DEVDEX_TEST_LOG))
    Assert 'indica o que fica de fora' ($preview -match 'AVISO: ficam de fora[^\n]*\n[^\n]*debug\.txt')
    $code = [regex]::Match($preview, 'Código: (\w+)').Groups[1].Value
    Add-Commit 'c.txt' 'c' 'DEV-7 Outra'
    Assert 'exige nova pré-visualização se houver mais commits' ((Get-ErrorText { & $send @publish -Publish $code }) -match 'mudaram' -and -not (& $onRemote))
    $code = [regex]::Match(((& $send @publish) -join "`n"), 'Código: (\w+)').Groups[1].Value
    $null = & $send @publish -Publish $code
    $sent = [IO.File]::ReadAllText($env:DEVDEX_TEST_LOG) | ConvertFrom-Json
    Assert 'publica a branch, o PR e move a tarefa' ((& $onRemote) -eq (git -C $repo rev-parse HEAD) -and $sent.title -eq 'DEV-7 Opção "lembrar"' -and $sent.base -eq 'main' -and $jira.status -eq 'In Review')
    Assert 'associa a branch à do GitHub' ((git -C $repo for-each-ref --format='%(upstream:short)' "refs/heads/$branch") -eq "origin/$branch")
    Assert 'não apaga o que ficou de fora' (Test-Path "$repo\debug.txt")
    $null = & $send @publish -Publish $code
    Assert 'repetir não duplica o PR' (([regex]::Matches([IO.File]::ReadAllText($env:DEVDEX_TEST_LOG), '"title"')).Count -eq 1)

    Add-Commit 'd.txt' ('gh' + 'p_' + 'a' * 36) 'DEV-7 Segredo'; Add-Commit 'd.txt' 'limpo' 'DEV-7 Limpar'
    $message = Get-ErrorText { & $send @publish }
    Assert 'recusa segredos no histórico sem os mostrar' ($message -match 'possível segredo' -and $message -notmatch 'aaaa')
    git -C $repo reset -q --hard HEAD~2; Add-Commit '.env' 'X=1' 'DEV-7 Env'
    Assert 'recusa ficheiros sensíveis' ((Get-ErrorText { & $send @publish }) -match '\.env')
    git -C $repo reset -q --hard HEAD~2
    Assert 'recusa quando seria preciso force-push' ((Get-ErrorText { & $send @publish }) -match 'commits que não estão no PC')
    git -C $repo switch -q main
    Assert 'recusa publicar a partir da main' ((Get-ErrorText { & $send @publish }) -match 'branch atual')

    # Acentos lidos como UTF-8 por outro processo, tal como no Bash
    $info = New-Object Diagnostics.ProcessStartInfo 'powershell.exe', "-NoProfile -ExecutionPolicy Bypass -Command `". '$root\scripts\lib\Common.ps1'; Set-Utf8Output; 'Concluído'`""
    $info.UseShellExecute = $false; $info.RedirectStandardOutput = $true; $info.StandardOutputEncoding = [Text.Encoding]::UTF8; $info.CreateNoWindow = $true
    $process = [Diagnostics.Process]::Start($info); $text = $process.StandardOutput.ReadToEnd(); $process.WaitForExit()
    Assert 'a saída das skills é UTF-8' ($text.Trim() -eq 'Concluído')
} finally {
    foreach ($name in $old.Keys) { [Environment]::SetEnvironmentVariable($name, $old[$name]) }
    foreach ($name in 'task-start', 'to-testing') { if (Test-Path "$temp\skills\$name") { [IO.Directory]::Delete("$temp\skills\$name") } }
    Remove-Item $temp -Recurse -Force
}
"$($script:failed) falha(s) no fluxo de tarefas"
exit $script:failed
