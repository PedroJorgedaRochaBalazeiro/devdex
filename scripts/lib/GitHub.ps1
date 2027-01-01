# Issues, etiquetas, milestones e PRs no GitHub. Requer Common.ps1 e Workflow.ps1.
# Cada tarefa tem um issue com o título "<KEY> <título>". Repetir qualquer função não duplica nada.

$StateLabels = @{
    inProgress = @{ name = 'em progresso'; color = 'fbca04'; description = 'Tarefa a ser desenvolvida' }
    review     = @{ name = 'em revisão'; color = '1d76db'; description = 'PR aberto, à espera de revisão' }
}

function Invoke-Gh {
    # Corre o gh no repositório. Com -Json devolve objetos, um a um; com -Body envia JSON por ficheiro,
    # porque o PowerShell 5.1 estraga aspas em argumentos.
    param([Parameter(Mandatory)][string]$Repo, [Parameter(Mandatory)][string[]]$Arguments, $Body, [switch]$Json)
    $gh = Get-GhPath
    $file = $null
    $ErrorActionPreference = 'Continue'
    Push-Location -LiteralPath $Repo
    try {
        if ($null -ne $Body) {
            $file = [IO.Path]::GetTempFileName()
            [IO.File]::WriteAllText($file, (ConvertTo-Json $Body -Depth 10), (New-Object Text.UTF8Encoding $false))
            $Arguments += '--input', $file
        }
        $output = & $gh @Arguments 2>$null
        $ok = $LASTEXITCODE -eq 0
    } finally {
        Pop-Location
        if ($file) { Remove-Item -LiteralPath $file -Force }
    }
    if (-not $ok) { throw "O GitHub recusou o pedido: gh $($Arguments[0]) $($Arguments[1])." }
    if ($Json) { $output | Out-String | ConvertFrom-Json | ForEach-Object { $_ } }
}

function Get-GhPages {
    # Todas as páginas de uma lista da API.
    param([Parameter(Mandatory)][string]$Repo, [Parameter(Mandatory)][string]$Path)
    $join = if ($Path.Contains('?')) { '&' } else { '?' }
    for ($page = 1; $page -le 50; $page++) {
        $items = @(Invoke-Gh $Repo 'api', "$Path$($join)per_page=100&page=$page" -Json)
        $items
        if ($items.Count -lt 100) { return }
    }
}

function Get-GitHubTask {
    # O que o GitHub deve mostrar desta tarefa, e o issue se já existir. Só leitura.
    param([Parameter(Mandatory)][string]$Repo, [Parameter(Mandatory)][string]$Key, [Parameter(Mandatory)]$Task)
    $info = Invoke-Gh $Repo 'repo', 'view', '--json', 'nameWithOwner,isPrivate' -Json
    $login = (Invoke-Gh $Repo 'api', 'user' -Json).login
    $notices = @()
    $epic = if ($Task.parent.fields.issuetype.hierarchyLevel -eq 1) { [string]$Task.parent.fields.summary } else { $null }
    if (-not $epic) { $notices += "AVISO: $Key não tem épico no Jira, por isso o issue fica sem milestone." }
    $assignee = if ($Task.assignee -and $Task.assignee.accountId -eq (Invoke-JiraApi 'rest/api/3/myself').accountId) { $login } else { $null }
    if (-not $assignee) { $notices += "AVISO: $Key não está atribuída a ti no Jira, por isso o issue fica sem responsável." }
    # Só issues do próprio: num repositório público, qualquer pessoa pode criar um com o mesmo título.
    $issue = @(Get-GhPages $Repo "repos/$($info.nameWithOwner)/issues?state=all&creator=$login" |
        Where-Object { -not $_.pull_request -and $_.title.StartsWith("$Key ") })[0]
    @{
        repo = $Repo; name = $info.nameWithOwner; private = $info.isPrivate; key = $Key; title = "$Key $($Task.summary)"
        milestone = $epic; assignee = $assignee; issue = $issue; notices = $notices
    }
}

function Show-GitHubTask {
    param([Parameter(Mandatory)]$GitHub, [Parameter(Mandatory)][string]$State)
    $visibility = if ($GitHub.private) { 'privado' } else { 'público' }
    if ($GitHub.issue) { "Issue:        #$($GitHub.issue.number) em $($GitHub.name), já existe" }
    else { "Issue:        criar em $($GitHub.name) ($visibility) com o título `"$($GitHub.title)`"" }
    "  Etiqueta:   $($StateLabels[$State].name)"
    "  Responsável: $(if ($GitHub.assignee) { $GitHub.assignee } else { 'nenhum' })"
    "  Milestone:  $(if ($GitHub.milestone) { $GitHub.milestone } else { 'nenhuma' })"
    $GitHub.notices
}

function Set-GitHubState {
    # Põe a etiqueta do estado, o responsável e a milestone num issue ou PR, sem tirar outras etiquetas.
    param([Parameter(Mandatory)]$GitHub, [Parameter(Mandatory)]$Item, [Parameter(Mandatory)][ValidateSet('inProgress', 'review', 'done')][string]$State)
    $stateNames = @($StateLabels.Values | ForEach-Object { $_.name })
    $labels = @($Item.labels | ForEach-Object { $_.name } | Where-Object { $_ -and $_ -notin $stateNames })
    if ($State -ne 'done') { $labels += $StateLabels[$State].name }
    $body = @{ labels = $labels }
    if ($State -eq 'done') { if (-not $Item.pull_request) { $body.state = 'closed'; $body.state_reason = 'completed' } }
    else {
        if ($GitHub.assignee) { $body.assignees = @(@($Item.assignees | ForEach-Object { $_.login }) + $GitHub.assignee | Where-Object { $_ } | Select-Object -Unique) }
        if ($GitHub.milestoneNumber) { $body.milestone = $GitHub.milestoneNumber }
    }
    Invoke-Gh $GitHub.repo 'api', "repos/$($GitHub.name)/issues/$($Item.number)", '--method', 'PATCH' -Body $body -Json
}

function Sync-GitHubIssue {
    # Cria o que faltar (etiquetas, milestone e issue) e acerta o estado do issue. Devolve-o.
    param([Parameter(Mandatory)]$GitHub, [Parameter(Mandatory)][ValidateSet('inProgress', 'review')][string]$State)
    $api = "repos/$($GitHub.name)"
    $existing = @(Get-GhPages $GitHub.repo "$api/labels" | ForEach-Object { $_.name })
    foreach ($label in $StateLabels.Values) {
        if ($label.name -notin $existing) { $null = Invoke-Gh $GitHub.repo 'api', "$api/labels", '--method', 'POST' -Body $label }
    }
    if ($GitHub.milestone) {
        $milestone = @(Get-GhPages $GitHub.repo "$api/milestones?state=all" | Where-Object { $_.title -eq $GitHub.milestone })[0]
        if (-not $milestone) { $milestone = Invoke-Gh $GitHub.repo 'api', "$api/milestones", '--method', 'POST' -Body @{ title = $GitHub.milestone } -Json }
        $GitHub.milestoneNumber = $milestone.number
    }
    if (-not $GitHub.issue) {
        # Público: só a chave e o título. A descrição e o endereço do Jira ficam de fora.
        $body = @{ title = $GitHub.title; body = "Acompanha a tarefa $($GitHub.key) do Jira." }
        $GitHub.issue = Invoke-Gh $GitHub.repo 'api', "$api/issues", '--method', 'POST' -Body $body -Json
    }
    $GitHub.issue = Set-GitHubState $GitHub $GitHub.issue $State
    $GitHub.issue
}
