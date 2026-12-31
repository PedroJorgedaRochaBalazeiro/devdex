# Liga cada skill deste repositório à pasta de skills do Claude (junctions, sem administrador).
param([string]$Target = (Join-Path $HOME '.claude\skills'))
$ErrorActionPreference = 'Stop'
$source = (Resolve-Path (Join-Path $PSScriptRoot '..\skills')).Path
New-Item -ItemType Directory -Force $Target | Out-Null
$skills = @(Get-ChildItem $source -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'SKILL.md') })
if (-not $skills) { Write-Host 'Ainda não há skills para ligar.' }
foreach ($skill in $skills) {
    $link = Join-Path $Target $skill.Name
    $existing = Get-Item -LiteralPath $link -Force -ErrorAction SilentlyContinue
    if ($existing) {
        if ($existing.LinkType -eq 'Junction' -and @($existing.Target)[0] -eq $skill.FullName) {
            Write-Host "[OK]      $($skill.Name) já estava ligada"
        } else {
            Write-Warning "$($skill.Name) já existe em $Target e não foi alterada."
        }
        continue
    }
    New-Item -ItemType Junction -Path $link -Target $skill.FullName | Out-Null
    Write-Host "[LIGADA]  $($skill.Name)"
}
