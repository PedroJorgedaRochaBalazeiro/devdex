# Pré-visualiza uma tarefa a partir de um ficheiro JSON. Só cria com -Create <código da pré-visualização>.
param([Parameter(Mandatory)][string]$Spec, [string]$Create)
$ErrorActionPreference = 'Stop'
$skill = Get-Item -LiteralPath (Split-Path $PSScriptRoot)
$skillPath = if ($skill.LinkType) { @($skill.Target)[0] } else { $skill.FullName }
$lib = Join-Path (Split-Path (Split-Path $skillPath)) 'scripts\lib'
. (Join-Path $lib 'Common.ps1')
. (Join-Path $lib 'Adf.ps1')
Set-Utf8Output

$raw = [IO.File]::ReadAllText((Resolve-Path -LiteralPath $Spec).Path)
$task = $raw | ConvertFrom-Json
$config = Get-DevDexConfig
$project = Get-ProjectKey $config $task.repository

# Validação
$required = @{ Tarefa = 'objetivo', 'descricao', 'criterios'; Bug = 'problema', 'passos', 'atual', 'esperado'; Épico = @('objetivo') }
if (-not $required.ContainsKey([string]$task.type)) { throw 'O tipo tem de ser Tarefa, Bug ou Épico.' }
$summary = ([string]$task.summary).Trim()
if (-not $summary -or $summary.Length -gt 255 -or $summary -match '[\r\n]') { throw 'O título é obrigatório, numa só linha e até 255 caracteres.' }
$missing = @($required[$task.type] | Where-Object { -not ([string]$task.sections.$_).Trim() })
if ($missing) { throw "Faltam secções: $($missing -join ', ')." }
$labels = @(@($task.repository) + @($task.labels) | Where-Object { $_ } | Select-Object -Unique)
if ($labels | Where-Object { $_ -match '\s' }) { throw 'As etiquetas não podem ter espaços.' }

$template = [IO.File]::ReadAllText((Join-Path $skillPath "templates\$(@{ Tarefa = 'tarefa'; Bug = 'bug'; Épico = 'epico' }[[string]$task.type]).json"))
$description = Expand-AdfTemplate ($template | ConvertFrom-Json) $task.sections
$sha = [Security.Cryptography.SHA256]::Create()
$hash = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes("$project`n$raw`n$template"))
$code = [BitConverter]::ToString($hash, 0, 4).Replace('-', '').ToLowerInvariant()

# Jira: tipo disponível e duplicados em aberto (só leitura)
$names = @{ Tarefa = 'Tarefa', 'Task'; Bug = 'Bug', 'Erro', 'Problema'; Épico = 'Épico', 'Epic' }[[string]$task.type]
$types = (Invoke-JiraApi "rest/api/3/project/$project").issueTypes
$type = @($types | Where-Object { $_.name -in $names })[0]
if (-not $type) { throw "O projeto $project não tem o tipo $($task.type). Adiciona-o nas definições do projeto no Jira." }
$parent = if ($task.parent) {
    if (([string]$task.parent -replace '-\d+$') -ne $project) { throw "O épico $($task.parent) não é do projeto $project." }
    (Invoke-JiraApi "rest/api/3/issue/$($task.parent)?fields=summary").fields.summary
}
$epicType = @($types | Where-Object { $_.hierarchyLevel -eq 1 })[0]
$jql = [uri]::EscapeDataString("project = `"$project`" AND statusCategory != Done")
$page = ''
do {
    $result = Invoke-JiraApi "rest/api/3/search/jql?jql=$jql&fields=summary&maxResults=100$page"
    $same = @($result.issues | Where-Object { $_.fields.summary -eq $summary })[0]
    if ($same) { throw "Já existe uma tarefa aberta com este título: $($same.key)." }
    $page = "&nextPageToken=$([uri]::EscapeDataString([string]$result.nextPageToken))"
} while ($result.nextPageToken)
$me = Invoke-JiraApi 'rest/api/3/myself'

if (-not $Create) {
    "PRÉ-VISUALIZAÇÃO (nada foi criado)"
    ''
    "Projeto:      $project"
    "Tipo:         $($type.name)"
    "Título:       $summary"
    "Responsável:  $($me.displayName)"
    "Prioridade:   $(if ($task.priority) { $task.priority } else { 'predefinida' })"
    "Etiquetas:    $(if ($labels) { $labels -join ', ' } else { 'nenhuma' })"
    "Prazo:        $(if ($task.dueDate) { $task.dueDate } else { 'sem prazo' })"
    if ($task.type -ne 'Épico') {
        "Épico:        $(if ($task.parent) { "$($task.parent) $parent" } else { 'nenhum' })"
        if (-not $task.parent) {
            'AVISO: sem épico, o issue do GitHub fica sem milestone. Épicos em aberto:'
            $epicJql = [uri]::EscapeDataString("project = `"$project`" AND issuetype = $($epicType.id) AND statusCategory != Done")
            $epics = if ($epicType) { @((Invoke-JiraApi "rest/api/3/search/jql?jql=$epicJql&fields=summary&maxResults=50").issues | Where-Object { $_ }) }
            if ($epics) { $epics | ForEach-Object { "  $($_.key) $($_.fields.summary)" } } else { '  nenhum' }
        }
    }
    ''
    ConvertFrom-Adf $description
    ''
    "Código: $code"
    return
}
if ($Create -ne $code) { throw 'O conteúdo mudou desde a pré-visualização. Mostra-a outra vez antes de criar.' }

$fields = @{
    project = @{ key = $project }; issuetype = @{ id = $type.id }; summary = $summary
    description = $description; assignee = @{ accountId = $me.accountId }; labels = $labels
}
if ($task.priority) { $fields.priority = @{ name = $task.priority } }
if ($task.dueDate) { $fields.duedate = $task.dueDate }
if ($task.parent) { $fields.parent = @{ key = $task.parent } }
$issue = Invoke-JiraApi 'rest/api/3/issue' -Method POST -Body @{ fields = $fields }
"CRIADA $($issue.key): $($config.jira.site)/browse/$($issue.key)"
