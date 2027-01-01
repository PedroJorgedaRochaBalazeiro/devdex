# Integra o PR aprovado de uma tarefa, fecha o issue e conclui-a no Jira.
# Sem -Merge só mostra o que faria. -Merge exige o código da pré-visualização, que muda com cada commit.
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z][A-Za-z0-9_]+-\d+$')][string]$Key,
    [string]$Project,
    [string]$Merge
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
$task = (Invoke-JiraApi "rest/api/3/issue/$($Key)?fields=summary,status,labels,assignee,parent").fields
$repo = Resolve-TaskRepository -Project $Project -Labels @($task.labels) -Key $Key -Config $config
$base = Get-DefaultBranch $repo
$github = Get-GitHubTask $repo $Key $task

# Um PR aberto interessa mais do que um já integrado, que só permite completar o que faltou.
$all = @(Invoke-Gh $repo 'pr', 'list', '--state', 'all', '--limit', '200', '--json', 'number,state,headRefName,isCrossRepository' -Json |
    Where-Object { $_.headRefName -like "feature/$Key-*" -and -not $_.isCrossRepository })
$found = @(@($all | Where-Object { $_.state -eq 'OPEN' }) + @($all | Where-Object { $_.state -eq 'MERGED' } | Sort-Object number -Descending))[0]
if (-not $found) { throw "Não encontrei um PR de $Key para integrar. Envia-o primeiro com /to-testing." }
if (@($all | Where-Object { $_.state -eq 'OPEN' }).Count -gt 1) { throw "Há vários PRs abertos para $Key. Fecha os que não interessam." }
$pr = Invoke-Gh $repo 'pr', 'view', "$($found.number)", '--json', 'number,title,url,state,isDraft,headRefName,headRefOid,baseRefName,mergeable,reviewDecision,statusCheckRollup' -Json
$merged = $pr.state -eq 'MERGED'
$branch = $pr.headRefName

if (Invoke-Git $repo 'status', '--porcelain') { throw "Há alterações por guardar em $repo. Faz commit ou guarda-as antes de fechar a tarefa." }
$checks = @($pr.statusCheckRollup | Where-Object { $_ })
if (-not $merged) {
    if ($pr.isDraft) { throw 'O PR ainda é um rascunho.' }
    if ($pr.baseRefName -ne $base) { throw "O PR não é para a $base." }
    if ($pr.reviewDecision -in 'CHANGES_REQUESTED', 'REVIEW_REQUIRED') { throw 'O PR tem uma revisão por resolver no GitHub.' }
    if (-not $checks) { throw 'O PR não tem verificações. Sem testes a passar, não é integrado.' }
    # Um CheckRun tem status e conclusion; um StatusContext antigo só tem state.
    $outcomes = @($checks | ForEach-Object { if ($_.state) { $_.state } elseif ($_.status -eq 'COMPLETED') { $_.conclusion } else { 'PENDING' } })
    if ($outcomes | Where-Object { $_ -in 'PENDING', 'EXPECTED' }) { throw 'As verificações do PR ainda estão a correr.' }
    if ($outcomes | Where-Object { $_ -notin 'SUCCESS', 'NEUTRAL', 'SKIPPED' }) { throw 'Há verificações do PR a falhar.' }
    if ($pr.mergeable -eq 'CONFLICTING') { throw "O PR tem conflitos com a $base." }
    if ($pr.mergeable -ne 'MERGEABLE') { throw 'O GitHub ainda está a ver se o PR pode ser integrado. Repete daqui a pouco.' }
    $local = Invoke-Git $repo 'rev-parse', '--verify', '--quiet', "refs/heads/$branch" -AllowFail
    if ($local -and $local -ne $pr.headRefOid) { throw 'A branch no PC não é igual à do PR. Envia ou traz os commits que faltam.' }
}

$algorithm = [Security.Cryptography.SHA256]::Create()
$hash = $algorithm.ComputeHash([Text.Encoding]::UTF8.GetBytes("$($github.name)`n$($pr.number)`n$($pr.headRefOid)`n$base"))
$code = [BitConverter]::ToString($hash, 0, 4).Replace('-', '').ToLowerInvariant()

if (-not $Merge) {
    'PRÉ-VISUALIZAÇÃO (nada foi integrado)'
    ''
    "PR:           $($pr.title)"
    "              $($pr.url)"
    if ($merged) { "Merge:        já foi feito; falta só confirmar o resto" }
    else {
        "Merge:        $branch ($($pr.headRefOid.Substring(0, 7))) -> $base, num só commit"
        "Verificações: $($checks.Count) a passar"
        "Branch:       apagada no GitHub e no PC"
    }
    "Issue:        $(if ($github.issue) { "#$($github.issue.number) fica fechado" } else { 'não existe' })"
    "Jira:         $Key $(if ($task.status.statusCategory.key -eq 'done') { "já está em $($task.status.name)" } else { 'passa para concluído' })"
    "Código: $code"
    return
}
if ($Merge -ne $code) { throw 'O PR mudou desde a pré-visualização. Mostra-a outra vez antes de integrar.' }

if (-not $merged) {
    # O GitHub volta a confirmar o commit: se alguém enviar outro entretanto, recusa.
    $arguments = 'pr', 'merge', "$($pr.number)", '--squash', '--delete-branch', '--match-head-commit', $pr.headRefOid
    $email = Invoke-Git $repo 'config', 'user.email' -AllowFail
    if ($email) { $arguments += '--author-email', $email }
    $failed = $false
    # O gh também falha se só a limpeza local falhar: o que conta é o estado do PR.
    try { Invoke-Gh $repo $arguments } catch { $failed = $true }
    if ((Invoke-Gh $repo 'pr', 'view', "$($pr.number)", '--json', 'state' -Json).state -ne 'MERGED') { throw 'O GitHub não integrou o PR. Nada mais foi alterado.' }
    if ($failed) { 'AVISO: o PR foi integrado, mas a branch pode não ter sido apagada.' }
}
"PR: integrado na $base"
$item = Invoke-Gh $repo 'api', "repos/$($github.name)/issues/$($pr.number)" -Json
$null = Set-GitHubState $github $item 'done'
if ($github.issue) {
    $null = Set-GitHubState $github $github.issue 'done'
    "Issue: #$($github.issue.number) fechado"
}
Move-JiraTask -Key $Key -To done -Config $config
$null = Invoke-Git $repo 'switch', '--quiet', $base
# Separado do pull: com uma branch indicada, o --prune só limparia essa.
$null = Invoke-Git $repo 'fetch', '--quiet', '--prune', 'origin'
$null = Invoke-Git $repo 'pull', '--quiet', '--ff-only', 'origin', $base
"Git: na $base, atualizada"
