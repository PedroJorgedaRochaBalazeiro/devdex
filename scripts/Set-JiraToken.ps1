# Guarda o email e o token do Jira nas variáveis de ambiente do utilizador. O token não é mostrado.
$ErrorActionPreference = 'Stop'
$email = (Read-Host 'Email da conta Atlassian').Trim()
$secure = Read-Host 'Token do Jira (não aparece ao colar)' -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim() }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
if (-not $email -or -not $token) { throw 'O email e o token são obrigatórios. Nada foi guardado.' }
[Environment]::SetEnvironmentVariable('JIRA_EMAIL', $email, 'User')
[Environment]::SetEnvironmentVariable('JIRA_API_TOKEN', $token, 'User')
# Atualiza também esta janela, para um token antigo não ficar em uso.
$env:JIRA_EMAIL = $email
$env:JIRA_API_TOKEN = $token
Write-Host 'Guardado. Confirma com scripts/Test-Setup.ps1.'
