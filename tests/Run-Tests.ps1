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

    $global = "$temp\claude\CLAUDE.md"
    $install = "$root\scripts\Install-GlobalContext.ps1"
    & $install -Target $global 6>$null
    Assert 'instala as regras globais' ((Get-FileHash $global).Hash -eq (Get-FileHash "$root\templates\CLAUDE.global.md").Hash)
    'meu' | Set-Content $global
    Assert 'não substitui regras globais diferentes' ((Get-ErrorText { & $install -Target $global }) -match '-Force' -and (Get-Content $global) -eq 'meu')
    & $install -Target $global -Force 6>$null
    Assert 'com -Force guarda uma cópia' ((Get-Content "$global.*.bak") -eq 'meu')

    $repo = "$temp\git"; git init -q $repo
    & "$root\scripts\New-ProjectContext.ps1" -Project $repo 6>$null
    Assert 'cria o CLAUDE.md do projeto' ((Get-Content "$repo\CLAUDE.md" -TotalCount 1) -eq '# git')
    'meu' | Set-Content "$repo\CLAUDE.md"; & "$root\scripts\New-ProjectContext.ps1" -Project $repo 6>$null
    Assert 'não substitui o CLAUDE.md do projeto' ((Get-Content "$repo\CLAUDE.md") -eq 'meu')
    New-Item -ItemType Directory "$repo\sub" | Out-Null
    & "$root\scripts\New-TaskNote.ps1" -Key dev-7 -Project "$repo\sub" -Summary 'Sessão $1' 6>$null
    $note = "$repo\.claude\tasks\DEV-7.md"
    Assert 'cria a nota na raiz do projeto' ((Get-Content $note -TotalCount 1 -Encoding UTF8) -eq '# DEV-7: Sessão $1')
    'meu' | Set-Content $note; & "$root\scripts\New-TaskNote.ps1" -Key DEV-7 -Project $repo 6>$null
    Assert 'não substitui uma nota' ((Get-Content $note) -eq 'meu')
    Assert 'a nota fica fora do Git' (-not (git -C $repo status --porcelain -uall | Select-String 'tasks'))
    Assert 'exclui a pasta uma só vez' (@(Get-Content "$repo\.git\info\exclude" | Where-Object { $_ -eq '/.claude/tasks/' }).Count -eq 1)
    Assert 'recusa chaves inválidas' ((Get-ErrorText { & "$root\scripts\New-TaskNote.ps1" -Key '..\x' -Project $repo }) -ne '')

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
