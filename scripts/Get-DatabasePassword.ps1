# Usado pelo DevDex: entrega a password de uma ligação em base64, pela saída. Não é para correr à mão.
param([Parameter(Mandatory)][ValidatePattern('^DevDex:[\w.-]+/[\w.-]+$')][string]$Target)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\Credential.ps1')
$password = [DevDexCredential]::Read($Target)
if ($null -eq $password) { exit 1 }
[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($password)))
