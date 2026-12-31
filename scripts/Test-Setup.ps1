# Verifica as ligações ao GitHub e ao Jira. Só leitura; nunca mostra segredos.
. (Join-Path $PSScriptRoot 'lib\Common.ps1')
$script:failed = 0
function Test-Step {
    param([string]$Name, [scriptblock]$Action)
    try { Write-Host "[OK]    $Name - $(& $Action)" }
    catch { $script:failed++; Write-Host "[FALTA] $Name - $($_.Exception.Message)" }
}
Test-Step 'Configuração' {
    $null = [guid](Get-DevDexConfig).jira.cloudId
    'config/devdex.local.json válido'
}
Test-Step 'GitHub' {
    $gh = Get-Command gh -ErrorAction SilentlyContinue
    $exe = if ($gh) { $gh.Source } else { Join-Path $env:LOCALAPPDATA 'Programs\gh\bin\gh.exe' }
    if (-not (Test-Path -LiteralPath $exe)) { throw 'gh não instalado.' }
    $login = & $exe api user --jq .login 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'Sessão não iniciada. Corre: gh auth login' }
    "ligado como $login"
}
Test-Step 'Jira' {
    # Um pedido anónimo pode responder 200 vazio, por isso exige-se o accountId.
    $me = Invoke-JiraApi 'rest/api/3/myself'
    if (-not $me.accountId) { throw 'O Jira respondeu como anónimo. Verifica o token.' }
    "ligado como $($me.displayName)"
}
Test-Step 'Projeto Jira' {
    $key = (Get-DevDexConfig).jira.projectKey
    if (-not $key) { throw 'Falta projectKey em config/devdex.local.json.' }
    "$key - $((Invoke-JiraApi "rest/api/3/project/$key").name)"
}
exit $script:failed
