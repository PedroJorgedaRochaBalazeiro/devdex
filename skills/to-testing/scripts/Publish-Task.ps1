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
Set-Utf8Output

function Invoke-Gh {
    param([string[]]$Arguments)
    $ErrorActionPreference = 'Continue'
    Push-Location -LiteralPath $repo
    try { $output = & $gh @Arguments 2>$null; $ok = $LASTEXITCODE -eq 0 } finally { Pop-Location }
    if (-not $ok) { throw "O GitHub recusou o pedido: gh $($Arguments[0]) $($Arguments[1])." }
    $output | Out-String | ConvertFrom-Json
}

$config = Get-DevDexConfig
$Key = $Key.ToUpperInvariant()
$gh = Get-GhPath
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

$info = Invoke-Gh 'repo', 'view', '--json', 'nameWithOwner,isPrivate'
$owner = $info.nameWithOwner.Split('/')[0]
$open = @(Invoke-Gh 'api', "repos/$($info.nameWithOwner)/pulls?state=open&head=$([uri]::EscapeDataString("${owner}:$branch"))" | ForEach-Object { $_ })[0]
$algorithm = [Security.Cryptography.SHA256]::Create()
$hash = $algorithm.ComputeHash([Text.Encoding]::UTF8.GetBytes("$($info.nameWithOwner)`n$branch`n$base`n$sha`n$raw"))
$code = [BitConverter]::ToString($hash, 0, 4).Replace('-', '').ToLowerInvariant()

if (-not $Publish) {
    'PRÉ-VISUALIZAÇÃO (nada foi publicado)'
    ''
    "Repositório:  $($info.nameWithOwner) ($(if ($info.isPrivate) { 'privado' } else { 'público' }))"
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
    if ($emails -and -not $info.isPrivate) { 'AVISO: há commits com um email pessoal, que ficará público.' }
    ''
    if ($open) { "PR:           já existe, só recebe os commits novos: $($open.html_url)" }
    else { "PR:           $($pr.title)"; ''; $pr.body }
    ''
    "Jira:         $Key passa para $((Get-StatusNames $config).review), se ainda estiver antes"
    "Código: $code"
    return
}
if ($Publish -ne $code) { throw 'Os commits ou o PR mudaram desde a pré-visualização. Mostra-a outra vez antes de publicar.' }

$null = Invoke-Git $repo 'push', '--quiet', 'origin', "$($sha):refs/heads/$branch"
# Como se envia o commit aprovado e não a branch, a associação faz-se à parte.
$null = Invoke-Git $repo 'branch', '--quiet', "--set-upstream-to=origin/$branch", $branch
"Git: $branch enviada"
if (-not $open) {
    # Enviado por ficheiro: o PowerShell 5.1 estraga aspas em argumentos.
    $file = [IO.Path]::GetTempFileName()
    try {
        $body = @{ title = $pr.title; body = $pr.body; head = $branch; base = $base } | ConvertTo-Json
        [IO.File]::WriteAllText($file, $body, (New-Object Text.UTF8Encoding $false))
        $open = Invoke-Gh 'api', "repos/$($info.nameWithOwner)/pulls", '--method', 'POST', '--input', $file
    } finally { Remove-Item -LiteralPath $file -Force }
}
"PR: $($open.html_url)"
Move-JiraTask -Key $Key -To review -Config $config
