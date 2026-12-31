# Cria o CLAUDE.md de um projeto a partir do modelo. Nunca substitui um existente.
param([Parameter(Mandatory)][string]$Project)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\Common.ps1')
$root = (Resolve-Path -LiteralPath $Project).Path
$target = Join-Path $root 'CLAUDE.md'
if (Test-Path -LiteralPath $target) { Write-Host "[OK] Já existe: $target"; return }
Write-Template -Name 'CLAUDE.project.md' -Target $target -Values @{ NAME = (Split-Path $root -Leaf) }
Write-Host "[CRIADO] $target"
