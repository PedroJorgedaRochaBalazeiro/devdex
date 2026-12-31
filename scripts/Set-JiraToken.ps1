# Guarda um token do Jira nas variáveis de ambiente do utilizador. O token não é mostrado.
# Sem opções, guarda o das skills (leitura e escrita). Com -ReadOnly, guarda o do IDE (só leitura).
param([switch]$ReadOnly)
$ErrorActionPreference = 'Stop'
$name = if ($ReadOnly) { 'JIRA_READ_TOKEN' } else { 'JIRA_API_TOKEN' }
$label = if ($ReadOnly) { 'Token do IDE, só de leitura' } else { 'Token das skills' }
$email = [Environment]::GetEnvironmentVariable('JIRA_EMAIL', 'User')
if (-not $ReadOnly -or -not $email) { $email = (Read-Host 'Email da conta Atlassian').Trim() }
$secure = Read-Host "$label (não aparece ao colar)" -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim() }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
if (-not $email -or -not $token) { throw 'O email e o token são obrigatórios. Nada foi guardado.' }
if ($ReadOnly -and $token -ceq [Environment]::GetEnvironmentVariable('JIRA_API_TOKEN', 'User')) {
    throw 'Este é o token das skills, que pode escrever no Jira. Cria outro só de leitura. Nada foi guardado.'
}
[Environment]::SetEnvironmentVariable('JIRA_EMAIL', $email, 'User')
[Environment]::SetEnvironmentVariable($name, $token, 'User')
# Atualiza também esta janela, para um token antigo não ficar em uso.
Set-Item "Env:JIRA_EMAIL" $email
Set-Item "Env:$name" $token
Write-Host $(if ($ReadOnly) { 'Guardado. O DevDex usa-o ao atualizar as tarefas.' } else { 'Guardado. Confirma com scripts/Test-Setup.ps1.' })
