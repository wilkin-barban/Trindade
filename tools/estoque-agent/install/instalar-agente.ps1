# Instala la tarea programada del agente in situ de estoque.
#
# ⚠ NO EJECUTAR TODAVÍA: la vía de autenticación ya está definida (FB_PASSWORD_ENC en modo
# replay con el driver parcheado — ver PATCHES.md del agente —, o FB_PASSWORD), pero la tarea
# se registra SOLO después de la sesión en vivo del runbook: smoke test de attach, primera
# pasada manual medida con el instrumento de tiempos y contraste de saldos contra la pantalla
# Consulta Saldo del ERP, con dos ciclos limpios. Registrarla antes dejaría una tarea que
# corre cada 5 minutos sin que nadie haya visto una sola lectura real.
#
# Sigue el patrón de las tareas que la PC ya tiene (TunelSSH-VPS, CapturaTrindade-*): una tarea
# del sistema que corre sin ventanas ni carteles. La tarea lanza el ciclo (--once) cada 5 minutos;
# el agente no es un demonio y no guarda estado entre pasadas.
#
# Requisitos previos el día de la instalación:
#   1. Node.js LTS en la PC, en C:\ProgramData\TrindadeCapture\node (o ajustar $NodeExe).
#   2. Esta carpeta copiada a C:\ProgramData\TrindadeEstoque\ con `npm install` ya corrido.
#   3. Las variables de entorno de máquina cargadas (ver README): TRINDADE_SERVICE_TOKEN,
#      FB_DATABASE, FB_USER y una sola credencial Firebird (FB_PASSWORD o FB_PASSWORD_ENC).

$ErrorActionPreference = 'Stop'

$AgentDir = 'C:\ProgramData\TrindadeEstoque'
$NodeExe = 'C:\ProgramData\TrindadeCapture\node\node.exe'
$TaskName = 'AgenteEstoque-Trindade'

$action = New-ScheduledTaskAction -Execute $NodeExe -Argument "`"$AgentDir\src\main.js`" --once" -WorkingDirectory $AgentDir
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
  -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -Hidden -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 4) `
  -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
  -Principal $principal -Description 'Agente in situ de estoque Trindade: lee los saldos del ERP y los publica en Trindade. Solo lectura contra el ERP.' -Force

Write-Host "Tarea $TaskName registrada. Primera pasada: node src\main.js --once a mano y verificar la instantánea en Trindade antes de dejarla correr."
