# Mostra uma tarefa do Jira em Markdown. Só leitura.
param([Parameter(Mandatory)][ValidatePattern('^[A-Za-z][A-Za-z0-9_]+-\d+$')][string]$Key)
$ErrorActionPreference = 'Stop'
$skill = Get-Item -LiteralPath (Split-Path $PSScriptRoot)
$skillPath = if ($skill.LinkType) { @($skill.Target)[0] } else { $skill.FullName }
$lib = Join-Path (Split-Path (Split-Path $skillPath)) 'scripts\lib'
. (Join-Path $lib 'Common.ps1')
. (Join-Path $lib 'Adf.ps1')
Set-Utf8Output

$config = Get-DevDexConfig
$Key = $Key.ToUpperInvariant()
$f = (Invoke-JiraApi "rest/api/3/issue/$($Key)?fields=summary,issuetype,status,priority,assignee,reporter,labels,duedate,parent,subtasks,issuelinks,description,attachment").fields

"# $($Key): $($f.summary)"
''
"- Tipo: $($f.issuetype.name)"
"- Estado: $($f.status.name)"
"- Prioridade: $($f.priority.name)"
"- Responsável: $($f.assignee.displayName)"
"- Criador: $($f.reporter.displayName)"
"- Prazo: $($f.duedate)"
"- Etiquetas: $(@($f.labels) -join ', ')"
if ($f.parent) { "- Principal: $($f.parent.key) $($f.parent.fields.summary)" }
foreach ($sub in @($f.subtasks)) { if ($sub) { "- Subtarefa: $($sub.key) [$($sub.fields.status.name)] $($sub.fields.summary)" } }
foreach ($link in @($f.issuelinks)) {
    if ($link.outwardIssue) { "- Ligação: $($link.type.outward) $($link.outwardIssue.key) $($link.outwardIssue.fields.summary)" }
    if ($link.inwardIssue) { "- Ligação: $($link.type.inward) $($link.inwardIssue.key) $($link.inwardIssue.fields.summary)" }
}
foreach ($file in @($f.attachment)) { if ($file) { "- Anexo (não lido): $($file.filename)" } }
$folders = @(foreach ($label in @($f.labels)) {
    if ($label -and $label -match '^[\w.-]+$' -and $label -notmatch '^\.+$') {
        $path = Join-Path $config.projectsRoot $label
        if (Test-Path -LiteralPath $path -PathType Container) { $path }
    }
})
"- Repositório local: $(if ($folders) { $folders -join ', ' } else { 'não identificado pelas etiquetas' })"
''
'## Descrição'
''
$text = ConvertFrom-Adf $f.description
if ($text) { $text } else { 'Sem descrição.' }

$comments = Invoke-JiraApi "rest/api/3/issue/$Key/comment?maxResults=50&orderBy=-created"
if ($comments.total) {
    ''
    "## Comentários ($(@($comments.comments).Count) mais recentes de $($comments.total))"
    foreach ($comment in @($comments.comments)) {
        ''
        "### $($comment.author.displayName), $(([string]$comment.created).Substring(0, 10))"
        ''
        ConvertFrom-Adf $comment.body
    }
}
