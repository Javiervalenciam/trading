# Registra (o actualiza) la tarea programada "JevTrader" de Windows.
#   Lunes a viernes 08:00 y sábado 08:00, y también al iniciar sesión (por si
#   enciendes el PC más tarde). El propio bot respeta el HORARIO del .env: fuera
#   de horario sale sin hacer nada, y al final de la jornada envía el balance y se apaga.
#
# Uso:          powershell -ExecutionPolicy Bypass -File scripts\programar-bot.ps1
# Desinstalar:  Unregister-ScheduledTask -TaskName JevTrader -Confirm:$false
# Probar ya:    Start-ScheduledTask -TaskName JevTrader

$ErrorActionPreference = "Stop"
$raiz = Split-Path -Parent $PSScriptRoot
$script = Join-Path $raiz "scripts\iniciar-bot.ps1"

$accion = New-ScheduledTaskAction -Execute "powershell.exe" `
    -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`"" `
    -WorkingDirectory $raiz

$disparadores = @(
    New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday, Tuesday, Wednesday, Thursday, Friday -At "08:00"
    New-ScheduledTaskTrigger -Weekly -DaysOfWeek Saturday -At "08:00"
    New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
)

$ajustes = New-ScheduledTaskSettingsSet `
    -MultipleInstances IgnoreNew `
    -StartWhenAvailable `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Hours 10)

# Se ejecuta con tu usuario y solo con la sesión iniciada: no hace falta contraseña ni administrador.
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName "JevTrader" -Action $accion -Trigger $disparadores `
    -Settings $ajustes -Principal $principal `
    -Description "Bot de trading (dinero ficticio). Horario L-V 08-17, S 08-11. Ver C:\Dev\trading\SECURITY.md" `
    -Force | Out-Null

Write-Host "Tarea 'JevTrader' registrada:"
Get-ScheduledTask -TaskName "JevTrader" | Get-ScheduledTaskInfo | Select-Object NextRunTime | Format-List
