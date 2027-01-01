# Prepara uma tarefa: branch, nota, estado no Jira e issue no GitHub. Sem -Apply só mostra o que faria.
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z][A-Za-z0-9_]+-\d+$')][string]$Key,
    [string]$Project,
    [string]$Slug,
    [switch]$Apply
)
$ErrorActionPreference = 'Stop'
$skill = Get-Item -LiteralPath (Split-Path $PSScriptRoot)
$skillPath = if ($skill.LinkType) { @($skill.Target)[0] } else { $skill.FullName }
$scripts = Join-Path (Split-Path (Split-Path $skillPath)) 'scripts'
. (Join-Path $scripts 'lib\Common.ps1')
. (Join-Path $scripts 'lib\Workflow.ps1')
. (Join-Path $scripts 'lib\GitHub.ps1')
Set-Utf8Output

$config = Get-DevDexConfig
$names = Get-StatusNames $config
$Key = $Key.ToUpperInvariant()
$task = (Invoke-JiraApi "rest/api/3/issue/$($Key)?fields=summary,status,labels,assignee,parent").fields
$rank = Get-StatusRank $task.status $names
if ($rank -eq 3) { throw "$Key já está em $($task.status.name)." }

$repo = Resolve-TaskRepository -Project $Project -Labels @($task.labels) -Key $Key -Config $config
if (Invoke-Git $repo 'status', '--porcelain') { throw "Há alterações por guardar em $repo. Faz commit ou guarda-as antes de começar." }
$base = Get-DefaultBranch $repo

# Reutiliza a branch da tarefa, se já existir no PC ou no GitHub.
$pattern = "feature/$Key-*"
$local = @(Invoke-Git $repo 'for-each-ref', '--format=%(refname:short)', "refs/heads/$pattern")
$remote = @(Invoke-Git $repo 'for-each-ref', '--format=%(refname:short)', "refs/remotes/origin/$pattern" | ForEach-Object { $_ -replace '^origin/', '' })
$existing = @($local + $remote | Where-Object { $_ } | Select-Object -Unique)
if ($existing.Count -gt 1) { throw "Há várias branches para $($Key): $($existing -join ', '). Escolhe uma à mão." }
if ($existing) { $branch = $existing[0]; $action = 'mudar para a branch existente' }
else {
    $name = ConvertTo-Slug $(if ($Slug) { $Slug } else { $task.summary })
    if (-not $name) { throw 'Não consegui criar um nome para a branch. Indica-o com -Slug.' }
    $branch = "feature/$Key-$name"; $action = "criar a partir de origin/$base"
}
# Uma tarefa já em revisão não volta atrás.
$state = if ($rank -ge 2) { 'review' } else { 'inProgress' }
$github = Get-GitHubTask $repo $Key $task
$email = Invoke-Git $repo 'config', 'user.email' -AllowFail

"Tarefa:       $Key - $($task.summary)"
"Estado:       $($task.status.name)"
"Repositório:  $repo"
"Branch:       $branch ($action)"
"Nota:         .claude/tasks/$Key.md"
"Jira:         $(if ($rank -ge 1) { "continua em $($task.status.name)" } else { "passa para $($names.inProgress)" })"
Show-GitHubTask $github $state
if ($email -notlike '*@users.noreply.github.com') { 'AVISO: os commits neste repositório não usam um email noreply do GitHub.' }
if (-not $Apply) { ''; 'Nada foi alterado. Usa -Apply para avançar.'; return }

if ($local -contains $branch) { $null = Invoke-Git $repo 'switch', '--quiet', $branch }
elseif ($existing) { $null = Invoke-Git $repo 'switch', '--quiet', '--track', "origin/$branch" }
else { $null = Invoke-Git $repo 'switch', '--quiet', '--no-track', '-c', $branch, "origin/$base" }
''
"Git: na branch $branch"
& (Join-Path $scripts 'New-TaskNote.ps1') -Key $Key -Project $repo -Summary $task.summary 6>&1 | ForEach-Object { "Nota: $_" }
Move-JiraTask -Key $Key -To inProgress -Config $config
$issue = Sync-GitHubIssue $github $state
"GitHub: issue #$($issue.number) com a etiqueta $($StateLabels[$state].name): $($issue.html_url)"
