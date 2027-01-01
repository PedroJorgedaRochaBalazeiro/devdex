# Guarda uma ligação PostgreSQL para o DevDex. A password vai para o Gestor de Credenciais e não é mostrada.
# -FromEnv lê a ligação de uma variável do .env do projeto. -Remove apaga a ligação e a password.
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_.-]+$')][string]$Project,
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_-]+$')][string]$Name,
    [ValidateSet('DEV', 'TEST', 'PROD')][string]$Environment,
    [ValidatePattern('^\w+$')][string]$FromEnv,
    [switch]$Remove,
    [string]$Path = (Join-Path $env:LOCALAPPDATA 'DevDex\databases.json')
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\Common.ps1')
. (Join-Path $PSScriptRoot 'lib\Credential.ps1')
$target = "DevDex:$Project/$Name"
$all = @()
if (Test-Path -LiteralPath $Path) { $all = @(Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json | ForEach-Object { $_ }) }
$others = @($all | Where-Object { $_.project -ne $Project -or $_.name -ne $Name })

function Save-Connections {
    param([object[]]$Items)
    New-Item -ItemType Directory -Force (Split-Path $Path) | Out-Null
    [IO.File]::WriteAllText($Path, (ConvertTo-Json @($Items) -Depth 5), (New-Object Text.UTF8Encoding $false))
}

if ($Remove) {
    $deleted = [DevDexCredential]::Delete($target)
    if ($others.Count -eq $all.Count -and -not $deleted) { throw 'Essa ligação não existe.' }
    Save-Connections $others
    Write-Host "Ligação $Name de $Project removida."
    return
}
if (-not $Environment) { throw 'Indica o ambiente com -Environment DEV, TEST ou PROD.' }
$folder = Join-Path (Get-DevDexConfig).projectsRoot $Project
if (-not (Test-Path -LiteralPath (Join-Path $folder '.git'))) { throw "Não encontrei o projeto $Project." }

if ($FromEnv) {
    $file = Join-Path $folder '.env'
    if (-not (Test-Path -LiteralPath $file)) { throw "O projeto $Project não tem um .env." }
    $line = Get-Content -LiteralPath $file -Encoding UTF8 | Where-Object { $_ -match "^\s*(export\s+)?$FromEnv\s*=" } | Select-Object -Last 1
    $url = ([string]$line -replace '^[^=]*=', '').Trim().Trim('"', "'")
    # A mensagem de erro nunca inclui o valor: tem a password.
    if ($url -notmatch '^postgres(?:ql)?(?:\+\w+)?://(?<user>[^:/@]+):(?<password>[^/@]+)@(?<server>\[[^\]]+\]|[^:/@\[]+)(?::(?<port>\d+))?/(?<database>[^?#]+)') {
        throw "A variável $FromEnv não existe ou não é um endereço PostgreSQL com utilizador e password."
    }
    $server = $Matches.server.Trim('[', ']'); $port = if ($Matches.port) { [int]$Matches.port } else { 5432 }
    $database = [Uri]::UnescapeDataString($Matches.database); $user = [Uri]::UnescapeDataString($Matches.user)
    $password = [Uri]::UnescapeDataString($Matches.password)
} else {
    $server = (Read-Host 'Servidor [127.0.0.1]').Trim(); if (-not $server) { $server = '127.0.0.1' }
    $port = (Read-Host 'Porta [5432]').Trim(); if (-not $port) { $port = 5432 }
    $port = [int]$port
    $database = (Read-Host 'Base de dados').Trim()
    $user = (Read-Host 'Utilizador').Trim()
    $secure = Read-Host 'Password (não aparece)' -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}
if (-not $database -or -not $user -or -not $password) { throw 'A base de dados, o utilizador e a password são obrigatórios. Nada foi guardado.' }

[DevDexCredential]::Write($target, $user, $password)
$entry = [ordered]@{ project = $Project; name = $Name; environment = $Environment; host = $server; port = $port; database = $database; user = $user }
Save-Connections ($others + [pscustomobject]$entry)
Write-Host "Guardado: $Name ($Environment) em ${server}:$port/$database. Carrega em Atualizar no painel Base de dados do DevDex."
