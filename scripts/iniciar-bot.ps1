# Arranca el bot. Lo lanza la tarea programada "JevTrader" (ver programar-bot.ps1).
# - Fuera del horario de trabajo el bot sale solo, sin hacer nada.
# - Al final de la jornada envía el balance por Telegram y se apaga solo.
# - Nunca hay dos copias a la vez.
# - La salida queda en logs\bot-AAAA-MM-DD.log (redactada: sin secretos).

$ErrorActionPreference = "Stop"
$raiz = Split-Path -Parent $PSScriptRoot
Set-Location $raiz

New-Item -ItemType Directory -Force (Join-Path $raiz "logs") | Out-Null
$fecha = Get-Date -Format "yyyy-MM-dd"
$log = Join-Path $raiz "logs\bot-$fecha.log"
$pidArchivo = Join-Path $raiz "logs\bot.pid"

# ¿Ya hay una copia en marcha?
if (Test-Path $pidArchivo) {
    $anterior = Get-Content $pidArchivo -ErrorAction SilentlyContinue
    if ($anterior -and (Get-Process -Id $anterior -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -eq "node" })) {
        Add-Content $log "$(Get-Date -Format s)  Ya hay una copia en marcha (PID $anterior). No se arranca otra."
        exit 0
    }
}

$node = (Get-Command node -ErrorAction Stop).Source
Add-Content $log "$(Get-Date -Format s)  Arrancando el bot..."
$proc = Start-Process -FilePath $node `
    -ArgumentList "--import", "tsx", "src/index.ts" `
    -WorkingDirectory $raiz `
    -RedirectStandardOutput "$log.salida" `
    -RedirectStandardError "$log.errores" `
    -WindowStyle Hidden -PassThru
$proc.Id | Set-Content $pidArchivo
$proc.WaitForExit()

# Une la salida al log del día.
foreach ($f in @("$log.salida", "$log.errores")) {
    if (Test-Path $f) { Get-Content $f | Add-Content $log; Remove-Item $f -Force }
}
Add-Content $log "$(Get-Date -Format s)  El bot terminó (código $($proc.ExitCode))."
Remove-Item $pidArchivo -Force -ErrorAction SilentlyContinue
