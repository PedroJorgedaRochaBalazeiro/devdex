# Instala as regras globais em ~/.claude/CLAUDE.md. Não substitui um ficheiro diferente sem -Force.
param([string]$Target = (Join-Path $HOME '.claude\CLAUDE.md'), [switch]$Force)
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot '..\templates\CLAUDE.global.md'
if (Test-Path -LiteralPath $Target) {
    if ((Get-FileHash -LiteralPath $Target).Hash -eq (Get-FileHash -LiteralPath $source).Hash) {
        Write-Host '[OK] As regras globais já estão atualizadas.'
        return
    }
    if (-not $Force) { throw "Já existe um ficheiro diferente em $Target. Usa -Force para o substituir; fica uma cópia." }
    $backup = '{0}.{1}.bak' -f $Target, (Get-Date -Format 'yyyyMMdd-HHmmssfff')
    Copy-Item -LiteralPath $Target -Destination $backup
    Write-Host "Cópia do anterior: $backup"
}
New-Item -ItemType Directory -Force (Split-Path $Target) | Out-Null
Copy-Item -LiteralPath $source -Destination $Target -Force
Write-Host "[OK] Regras globais instaladas em $Target"
