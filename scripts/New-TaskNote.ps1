# Cria a nota local de uma tarefa em .claude/tasks e exclui a pasta do Git. Nunca substitui uma existente.
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z][A-Za-z0-9_]+-\d+$')][string]$Key,
    [string]$Project = '.',
    [string]$Summary
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\Common.ps1')
$Key = $Key.ToUpperInvariant()
$start = (Resolve-Path -LiteralPath $Project).Path
$root = & git -C $start rev-parse --show-toplevel
if ($LASTEXITCODE -ne 0) { throw "$start não é um repositório Git." }

$exclude = & git -C $start rev-parse --path-format=absolute --git-path info/exclude
$rule = '/.claude/tasks/'
$rules = if (Test-Path -LiteralPath $exclude) { [IO.File]::ReadAllText($exclude) } else { '' }
if (($rules -split '\r?\n') -notcontains $rule) {
    New-Item -ItemType Directory -Force (Split-Path $exclude) | Out-Null
    $separator = if ($rules -and -not $rules.EndsWith("`n")) { "`n" } else { '' }
    [IO.File]::AppendAllText($exclude, "$separator$rule`n")
}

$target = Join-Path $root ".claude\tasks\$Key.md"
if (Test-Path -LiteralPath $target) { Write-Host "[OK] Já existe: $target"; return }
if (-not $Summary) { $Summary = (Invoke-JiraApi "rest/api/3/issue/$($Key)?fields=summary").fields.summary }
New-Item -ItemType Directory -Force (Split-Path $target) | Out-Null
Write-Template -Name 'task-note.md' -Target $target -Values @{
    KEY = $Key; SUMMARY = $Summary; DATE = (Get-Date -Format 'yyyy-MM-dd')
}
Write-Host "[CRIADA] $target"
