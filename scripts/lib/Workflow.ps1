# Funções de Git e de estados do Jira usadas por /task-start, /to-testing e /task-finish. Requer Common.ps1.

function Invoke-Git {
    # Corre o Git no repositório e falha com uma mensagem segura. Com -AllowFail devolve $null.
    param([Parameter(Mandatory)][string]$Repo, [Parameter(Mandatory)][string[]]$Arguments, [switch]$AllowFail)
    $ErrorActionPreference = 'Continue'
    $output = & git -C $Repo @Arguments 2>$null
    if ($LASTEXITCODE -ne 0) {
        if ($AllowFail) { return $null }
        throw "O Git falhou em: git $($Arguments[0]). Corre-o à mão no repositório para veres o detalhe."
    }
    $output
}

function Resolve-TaskRepository {
    # Usa a pasta indicada, a etiqueta da tarefa que corresponda a uma pasta em projectsRoot ou, sem etiqueta,
    # o único repositório ligado ao projeto do Jira.
    param([string]$Project, [string[]]$Labels, [string]$Key, [Parameter(Mandatory)]$Config)
    if ($Project) { $folders = @((Resolve-Path -LiteralPath $Project).Path) }
    else {
        $folders = @(foreach ($label in $Labels) {
            if ($label -match '^[\w.-]+$' -and $label -notmatch '^\.+$') {
                $path = Join-Path $Config.projectsRoot $label
                if (Test-Path -LiteralPath (Join-Path $path '.git')) { $path }
            }
        })
        if (-not $folders -and $Key -and $Config.jira.projects) {
            $folders = @($Config.jira.projects.PSObject.Properties | Where-Object { $_.Value -eq ($Key -replace '-\d+$') } |
                ForEach-Object { Join-Path $Config.projectsRoot $_.Name } | Where-Object { Test-Path -LiteralPath (Join-Path $_ '.git') })
        }
    }
    if ($folders.Count -ne 1) { throw 'Não consigo identificar um único repositório pelas etiquetas. Indica-o com -Project.' }
    $root = Invoke-Git $folders[0] 'rev-parse', '--show-toplevel' -AllowFail
    if (-not $root) { throw "$($folders[0]) não é um repositório Git." }
    (Resolve-Path -LiteralPath $root).Path
}

function Get-DefaultBranch {
    # Atualiza as referências do origin e devolve o nome da branch principal.
    param([Parameter(Mandatory)][string]$Repo)
    if (-not (Invoke-Git $Repo 'remote', 'get-url', 'origin' -AllowFail)) { throw 'O repositório não tem o remote origin.' }
    $null = Invoke-Git $Repo 'fetch', '--quiet', '--prune', 'origin'
    $head = Invoke-Git $Repo 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD' -AllowFail
    if ($head) { return $head -replace '^origin/', '' }
    foreach ($name in 'main', 'master') {
        if (Invoke-Git $Repo 'rev-parse', '--verify', '--quiet', "refs/remotes/origin/$name" -AllowFail) { return $name }
    }
    throw 'Não encontrei a branch principal no origin.'
}

function ConvertTo-Slug {
    param([string]$Text, [int]$Max = 40)
    $plain = -join ($Text.Normalize([Text.NormalizationForm]::FormD).ToCharArray() |
        Where-Object { [Globalization.CharUnicodeInfo]::GetUnicodeCategory($_) -ne 'NonSpacingMark' })
    $slug = ($plain.ToLowerInvariant() -replace '[^a-z0-9]+', '-').Trim('-')
    if ($slug.Length -gt $Max) {
        $cut = $slug.Substring(0, $Max + 1)
        $slug = if ($cut.LastIndexOf('-') -gt 0) { $cut.Substring(0, $cut.LastIndexOf('-')) } else { $slug.Substring(0, $Max) }
    }
    $slug
}

function Get-StatusRank {
    # Ordem do fluxo: por fazer (0), em progresso (1), em revisão (2), concluído (3).
    param($Status, [Parameter(Mandatory)]$Names)
    if ($Status.statusCategory.key -eq 'done') { return 3 }
    if ($Status.name -eq $Names.review) { return 2 }
    if ($Status.name -eq $Names.inProgress) { return 1 }
    if ($Status.statusCategory.key -eq 'indeterminate') { return 1 }
    0
}

function Get-StatusNames {
    param([Parameter(Mandatory)]$Config)
    $set = $Config.jira.statuses
    @{
        inProgress = if ($set.inProgress) { $set.inProgress } else { 'Em Progresso' }
        review     = if ($set.review) { $set.review } else { 'In Review' }
    }
}

function Move-JiraTask {
    # Escolhe a transição pelo estado de destino e nunca anda para trás.
    param([Parameter(Mandatory)][string]$Key, [Parameter(Mandatory)][ValidateSet('inProgress', 'review', 'done')][string]$To, [Parameter(Mandatory)]$Config)
    $names = Get-StatusNames $Config
    $rank = @{ inProgress = 1; review = 2; done = 3 }[$To]
    $current = (Invoke-JiraApi "rest/api/3/issue/$($Key)?fields=status" -Config $Config).fields.status
    if ((Get-StatusRank $current $names) -ge $rank) { return "Jira: $Key continua em $($current.name)" }
    $transition = @((Invoke-JiraApi "rest/api/3/issue/$Key/transitions" -Config $Config).transitions | Where-Object {
        if ($To -eq 'done') { $_.to.statusCategory.key -eq 'done' } else { $_.to.name -eq $names[$To] }
    })[0]
    $target = if ($To -eq 'done') { 'um estado concluído' } else { $names[$To] }
    if (-not $transition) { throw "Não há transição de $($current.name) para $target em $Key. Confirma as colunas do board no Jira." }
    $null = Invoke-JiraApi "rest/api/3/issue/$Key/transitions" -Method POST -Body @{ transition = @{ id = $transition.id } } -Config $Config
    "Jira: $Key passou para $($transition.to.name)"
}
