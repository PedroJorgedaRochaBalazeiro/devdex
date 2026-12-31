# Testes sem rede nem dependências.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
. (Join-Path $root 'scripts\lib\Common.ps1')
$script:failed = 0
function Assert { param([string]$Name, [bool]$Ok) if ($Ok) { "ok    $Name" } else { $script:failed++; "FALHA $Name" } }
function Get-ErrorText { param([scriptblock]$Action) try { & $Action | Out-Null; '' } catch { $_.Exception.Message } }

$temp = Join-Path ([IO.Path]::GetTempPath()) ('devdex-' + [guid]::NewGuid())
New-Item -ItemType Directory $temp | Out-Null
$oldEmail = $env:JIRA_EMAIL; $oldToken = $env:JIRA_API_TOKEN
try {
    Get-ChildItem $root -Recurse -Filter *.ps1 | ForEach-Object {
        $errors = $null
        [void][Management.Automation.Language.Parser]::ParseFile($_.FullName, [ref]$null, [ref]$errors)
        Assert "sintaxe $($_.Name)" (-not $errors)
    }

    Assert 'config em falta dá erro claro' ((Get-ErrorText { Get-DevDexConfig "$temp\nada.json" }) -match 'devdex.example.json')
    $config = Get-DevDexConfig (Join-Path $root 'config\devdex.example.json')

    $env:JIRA_EMAIL = 'teste@example.com'; $env:JIRA_API_TOKEN = 'segredo-de-teste'
    function Invoke-RestMethod { param($Uri, $Method, $Headers, $TimeoutSec, $Body, $ContentType) $script:call = $PSBoundParameters }
    $null = Invoke-JiraApi '/rest/api/3/myself' -Config $config
    Assert 'usa o gateway da Atlassian' ($call.Uri -eq "https://api.atlassian.com/ex/jira/$($config.jira.cloudId)/rest/api/3/myself")
    $null = Invoke-JiraApi 'x' -Method POST -Body @{ t = 'Descrição' } -Config $config
    Assert 'envia o corpo em UTF-8' ([Text.Encoding]::UTF8.GetString($call.Body) -eq '{"t":"Descrição"}')
    function Invoke-RestMethod { throw 'detalhe segredo-de-teste' }
    $message = Get-ErrorText { Invoke-JiraApi 'x' -Config $config }
    Assert 'o erro não revela segredos' ($message -match 'O Jira recusou' -and $message -notmatch 'segredo')

    New-Item -ItemType Directory "$temp\repo\scripts", "$temp\repo\skills\exemplo", "$temp\repo\skills\ocupada", "$temp\alvo\ocupada" | Out-Null
    Copy-Item "$root\scripts\Install-Skills.ps1" "$temp\repo\scripts"
    'x' | Set-Content "$temp\repo\skills\exemplo\SKILL.md"; 'x' | Set-Content "$temp\repo\skills\ocupada\SKILL.md"
    1..2 | ForEach-Object { & "$temp\repo\scripts\Install-Skills.ps1" -Target "$temp\alvo" 3>$null 6>$null }
    Assert 'liga a skill' (Test-Path "$temp\alvo\exemplo\SKILL.md")
    Assert 'não substitui uma skill existente' (-not (Test-Path "$temp\alvo\ocupada\SKILL.md"))

    $repo = "$temp\git"; git init -q $repo
    git -C $repo config user.name teste; git -C $repo config user.email teste@example.com
    git -C $repo config commit.gpgsign false
    git -C $repo config core.hooksPath ((Join-Path $root '.githooks') -replace '\\', '/')
    $ErrorActionPreference = 'Continue'
    'ola' | Set-Content "$repo\a.txt"; git -C $repo add .; git -C $repo commit -qm a 2>$null
    Assert 'o hook aceita um commit normal' ($LASTEXITCODE -eq 0)
    'X=1' | Set-Content "$repo\.env"; git -C $repo add -f .env; git -C $repo commit -qm b 2>$null
    Assert 'o hook recusa .env' ($LASTEXITCODE -ne 0)
    git -C $repo rm -qf --cached .env
    ('gh' + 'p_' + 'a' * 36) | Set-Content "$repo\b.txt"; git -C $repo add b.txt; git -C $repo commit -qm c 2>$null
    Assert 'o hook recusa tokens' ($LASTEXITCODE -ne 0)
} finally {
    $env:JIRA_EMAIL = $oldEmail; $env:JIRA_API_TOKEN = $oldToken
    if (Test-Path "$temp\alvo\exemplo") { [IO.Directory]::Delete("$temp\alvo\exemplo") }
    Remove-Item $temp -Recurse -Force
}
"$($script:failed) falha(s)"
exit $script:failed
