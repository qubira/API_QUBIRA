param([string]$Usuario = 'admin')
# Pide la nueva clave sin mostrarla en pantalla y se la pasa a resetear-clave.cjs por la entrada estandar.
$c1 = Read-Host "Nueva clave para '$Usuario'" -AsSecureString
$c2 = Read-Host 'Repitela' -AsSecureString
$p1 = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($c1))
$p2 = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($c2))
if ($p1 -cne $p2) { Write-Host 'Las claves no coinciden. No se cambio nada.' -ForegroundColor Red; exit 1 }
$OutputEncoding = New-Object System.Text.UTF8Encoding $false
$env:NODE_NO_WARNINGS = '1'
$p1 | node "$PSScriptRoot\resetear-clave.cjs" $Usuario
$p1 = $null; $p2 = $null
