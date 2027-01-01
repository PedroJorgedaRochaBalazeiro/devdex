# Pré-visualiza os commits e o PR da branch atual. Só publica com -Publish <código da pré-visualização>.
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z][A-Za-z0-9_]+-\d+$')][string]$Key,
    [Parameter(Mandatory)][string]$Spec,
    [string]$Project = '.',
    [string]$Publish
)
$ErrorActionPreference = 'Stop'
$skill = Get-Item -LiteralPath (Split-Path $PSScriptRoot)
$skillPath = if ($skill.LinkType) { @($skill.Target)[0] } else { $skill.FullName }
$lib = Join-Path (Split-Path (Split-Path $skillPath)) 'scripts\lib'
. (Join-Path $lib 'Common.ps1')
. (Join-Path $lib 'Workflow.ps1')
. (Join-Path $lib 'GitHub.ps1')
Set-Utf8Output

$config = Get-DevDexConfig
$Key = $Key.ToUpperInvariant()
$repo = Resolve-TaskRepository -Project $Project -Config $config
$raw = [IO.File]::ReadAllText((Resolve-Path -LiteralPath $Spec).Path)
$pr = $raw | ConvertFrom-Json
if (-not ([string]$pr.title).StartsWith("$Key ") -or $pr.title -match '[\r\n]') { throw "O título do PR tem de começar por '$Key ' e ocupar uma só linha." }
if (-not ([string]$pr.body).Trim()) { throw 'Falta a descrição do PR.' }

$base = Get-DefaultBranch $repo
$branch = Invoke-Git $repo 'branch', '--show-current'
if ($branch -eq $base -or $branch -notlike "feature/$Key-*") { throw "A branch atual tem de ser feature/$Key-<resumo>." }
$range = "origin/$base..HEAD"
$commits = @(Invoke-Git $repo 'log', '--reverse', '--format=%h %s', $range)
if (-not $commits) { throw 'Não há commits para publicar.' }
$sha = Invoke-Git $repo 'rev-parse', 'HEAD'

# O histórico remoto tem de estar contido no local: nunca é preciso force-push.
if (Invoke-Git $repo 'rev-parse', '--verify', '--quiet', "refs/remotes/origin/$branch" -AllowFail) {
    if ([int](Invoke-Git $repo 'rev-list', '--count', "HEAD..origin/$branch")) { throw 'A branch no GitHub tem commits que não estão no PC. Integra-os primeiro.' }
}

# Segredos em qualquer commit da branch, mesmo que apagados depois. Nunca mostra o valor.
$names = @(Invoke-Git $repo '-c', 'core.quotePath=false', 'log', '--format=', '--name-only', '--diff-filter=ACMR', $range | Where-Object { $_ } | Select-Object -Unique)
$blocked = @($names | Where-Object { ($_ -match '(^|/)\.env($|\.)' -and $_ -notmatch '(^|/)\.env\.example$') -or $_ -match '\.(pem|key|pfx)$|\.local\.json$' })
if ($blocked) { throw "Há ficheiros sensíveis nos commits: $($blocked -join ', ')." }
$token = 'ATATT[A-Za-z0-9_=-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----'
$added = @(Invoke-Git $repo 'log', '--format=%B', '-p', '--no-ext-diff', '--no-textconv', $range) -join "`n"
if ($added -cmatch $token -or $raw -cmatch $token) { throw 'Há um possível segredo nos commits ou no texto do PR. Retira-o do histórico antes de publicar.' }

$task = (Invoke-JiraApi "rest/api/3/issue/$($Key)?fields=summary,status,assignee,parent").fields
if ($task.status.statusCategory.key -eq 'done') { throw "$Key já está em $($task.status.name)." }
$github = Get-GitHubTask $repo $Key $task
$pulls = "repos/$($github.name)/pulls"
$owner = $github.name.Split('/')[0]
$open = @(Invoke-Gh $repo 'api', "$($pulls)?state=open&head=$([uri]::EscapeDataString("${owner}:$branch"))" -Json)[0]
$algorithm = [Security.Cryptography.SHA256]::Create()
$hash = $algorithm.ComputeHash([Text.Encoding]::UTF8.GetBytes("$($github.name)`n$branch`n$base`n$sha`n$($github.title)`n$($github.milestone)`n$raw"))
$code = [BitConverter]::ToString($hash, 0, 4).Replace('-', '').ToLowerInvariant()

if (-not $Publish) {
    'PRÉ-VISUALIZAÇÃO (nada foi publicado)'
    ''
    "Repositório:  $($github.name) ($(if ($github.private) { 'privado' } else { 'público' }))"
    "Branch:       $branch -> $base"
    "Commits:      $($commits.Count)"
    $commits | ForEach-Object { "  $_" }
    'Ficheiros:'
    Invoke-Git $repo '-c', 'core.quotePath=false', 'diff', '--stat=100', "origin/$base...HEAD" | ForEach-Object { " $_" }
    $behind = [int](Invoke-Git $repo 'rev-list', '--count', "HEAD..origin/$base")
    if ($behind) { "AVISO: a branch está $behind commit(s) atrás de $base." }
    $left = @(Invoke-Git $repo '-c', 'core.quotePath=false', 'status', '--porcelain')
    if ($left) { 'AVISO: ficam de fora, por não estarem em commits:'; $left | ForEach-Object { "  $_" } }
    $emails = @(Invoke-Git $repo 'log', '--format=%ae%n%ce', $range | Where-Object { $_ -notlike '*@users.noreply.github.com' -and $_ -ne 'noreply@github.com' })
    if ($emails -and -not $github.private) { 'AVISO: há commits com um email pessoal, que ficará público.' }
    ''
    if ($open) { "PR:           já existe, só recebe os commits novos: $($open.html_url)" }
    else { "PR:           $($pr.title)"; ''; $pr.body }
    ''
    Show-GitHubTask $github 'review'
    '  O PR fica com a mesma etiqueta, responsável e milestone, e fecha o issue quando for integrado.'
    "Jira:         $Key passa para $((Get-StatusNames $config).review), se ainda estiver antes"
    "Código: $code"
    return
}
if ($Publish -ne $code) { throw 'Os commits ou o PR mudaram desde a pré-visualização. Mostra-a outra vez antes de publicar.' }

$null = Invoke-Git $repo 'push', '--quiet', 'origin', "$($sha):refs/heads/$branch"
# Como se envia o commit aprovado e não a branch, a associação faz-se à parte.
$null = Invoke-Git $repo 'branch', '--quiet', "--set-upstream-to=origin/$branch", $branch
"Git: $branch enviada"
# O issue primeiro: o PR precisa do número dele para o fechar no merge.
$issue = Sync-GitHubIssue $github 'review'
"Issue: $($issue.html_url)"
$closes = "Closes #$($issue.number)"
if (-not $open) {
    $open = Invoke-Gh $repo 'api', $pulls, '--method', 'POST' -Body @{ title = $pr.title; body = "$closes`n`n$($pr.body)"; head = $branch; base = $base } -Json
} elseif ([string]$open.body -notmatch "(?m)^$([regex]::Escape($closes))\b") {
    $open = Invoke-Gh $repo 'api', "$pulls/$($open.number)", '--method', 'PATCH' -Body @{ body = "$closes`n`n$($open.body)" } -Json
}
$item = Invoke-Gh $repo 'api', "repos/$($github.name)/issues/$($open.number)" -Json
$null = Set-GitHubState $github $item 'review'
"PR: $($open.html_url)"
Move-JiraTask -Key $Key -To review -Config $config
