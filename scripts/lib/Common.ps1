# Funções partilhadas pelos scripts e skills. Compatível com Windows PowerShell 5.1.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Get-DevDexConfig {
    # DEVDEX_CONFIG permite usar outro ficheiro, por exemplo nos testes.
    param([string]$Path = $(if ($env:DEVDEX_CONFIG) { $env:DEVDEX_CONFIG } else { Join-Path $PSScriptRoot '..\..\config\devdex.local.json' }))
    if (-not (Test-Path -LiteralPath $Path)) {
        throw 'Falta config/devdex.local.json. Copia config/devdex.example.json e preenche-o.'
    }
    Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
}

function Get-ProjectKey {
    # Projeto do Jira de um repositório; sem indicação própria, o projeto principal.
    param([Parameter(Mandatory)]$Config, [string]$Repository)
    $own = if ($Repository -and $Config.jira.projects) { $Config.jira.projects.$Repository }
    if ($own) { [string]$own } else { [string]$Config.jira.projectKey }
}

function Get-UserSecret {
    # Lê também HKCU\Environment, para não ser preciso reiniciar as aplicações abertas.
    param([Parameter(Mandatory)][string]$Name)
    $value = [Environment]::GetEnvironmentVariable($Name, 'Process')
    if (-not $value) { $value = [Environment]::GetEnvironmentVariable($Name, 'User') }
    if (-not $value) { throw "Falta a variável de ambiente $Name. Corre scripts/Set-JiraToken.ps1." }
    $value
}

function Invoke-JiraApi {
    # Tokens com scopes só funcionam pelo gateway api.atlassian.com, nunca pelo URL do site.
    param(
        [Parameter(Mandatory)][string]$Path,
        [string]$Method = 'GET',
        $Body,
        $Config = (Get-DevDexConfig)
    )
    $pair = '{0}:{1}' -f (Get-UserSecret 'JIRA_EMAIL'), (Get-UserSecret 'JIRA_API_TOKEN')
    $request = @{
        Uri         = 'https://api.atlassian.com/ex/jira/{0}/{1}' -f $Config.jira.cloudId, $Path.TrimStart('/')
        Method      = $Method
        Headers     = @{
            Authorization = 'Basic ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($pair))
            Accept        = 'application/json'
        }
        TimeoutSec  = 30
        ErrorAction = 'Stop'
    }
    if ($null -ne $Body) {
        $request.Body = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json $Body -Depth 100 -Compress))
        $request.ContentType = 'application/json; charset=utf-8'
    }
    try { Invoke-RestMethod @request }
    catch {
        $status = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 'sem resposta' }
        throw "O Jira recusou o pedido $Method $Path (estado: $status)."
    }
}

function Write-Template {
    # Preenche os {{CAMPOS}} de um modelo e grava em UTF-8 sem BOM.
    param([Parameter(Mandatory)][string]$Name, [Parameter(Mandatory)][string]$Target, [hashtable]$Values = @{})
    $text = [IO.File]::ReadAllText((Join-Path $PSScriptRoot "..\..\templates\$Name"))
    foreach ($field in $Values.Keys) { $text = $text.Replace("{{$field}}", [string]$Values[$field]) }
    [IO.File]::WriteAllText($Target, $text, (New-Object Text.UTF8Encoding $false))
}

function Set-Utf8Output {
    # Sem isto, os acentos saem trocados quando a saída é lida pelo Bash.
    try {
        $utf8 = New-Object Text.UTF8Encoding $false
        if ([Console]::OutputEncoding.CodePage -ne 65001) { [Console]::OutputEncoding = $utf8 }
    } catch { Write-Verbose 'Sem consola: mantém-se a codificação atual.' }
}

function Get-GhPath {
    if ($env:DEVDEX_GH) { return $env:DEVDEX_GH }
    $gh = Get-Command gh -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $path = if ($gh) { $gh.Source } else { Join-Path $env:LOCALAPPDATA 'Programs\gh\bin\gh.exe' }
    if (-not (Test-Path -LiteralPath $path)) { throw 'gh não instalado.' }
    $path
}
