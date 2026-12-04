@echo off
setlocal EnableDelayedExpansion
title Captura de trafico del ERP - Trindade
color 0B

rem ============================================================================
rem  Captura del trafico del cliente del ERP.
rem
rem  Que hace, en orden:
rem    1. Descarga el instalador de Wireshark (servidor oficial) y comprueba que
rem       su SHA-256 sea el esperado. Si no coincide, no instala nada.
rem    2. Lo instala de forma silenciosa. Si la instalacion silenciosa no queda
rem       disponible, abre el instalador normal y espera a que lo completes.
rem    3. Captura el trafico hacia el ERP con tshark, filtrado por IP y puerto,
rem       y lo guarda en un pcapng.
rem    4. Desinstala Wireshark y deja el archivo listo, con su hash.
rem
rem  El pcapng contiene credenciales del ERP en los encabezados Authorization.
rem  No se sube a ningun repositorio ni se comparte sin limpiarlo.
rem ============================================================================

rem ------------------------------- Ajustes -----------------------------------
set "ERP_HOST=192.168.25.250"
set "ERP_PORT=1453"
set "WS_VERSION=4.6.4"
set "WS_EXE=Wireshark-%WS_VERSION%-x64.exe"
set "WS_URL=https://2.na.dl.wireshark.org/win64/all-versions/%WS_EXE%"
set "WS_SHA256=102017d8e99a75b57895cd2144e6a61dc335a8ff14c7a25bd83a55f8ea9ad77b"
set "CAPTURE_SECONDS=180"
set "WORK=%~dp0captura-erp"
rem ---------------------------------------------------------------------------

set "PCAP=%WORK%\erp-%COMPUTERNAME%.pcapng"
set "WIRESHARK_DIR=%ProgramFiles%\Wireshark"
set "TSHARK=%WIRESHARK_DIR%\tshark.exe"

echo.
echo  ============================================================
echo   Captura de trafico del ERP
echo  ============================================================
echo   ERP:     %ERP_HOST%:%ERP_PORT%
echo   Carpeta: %WORK%
echo.
echo   El archivo resultante contiene credenciales del ERP.
echo   No lo subas a ningun repositorio.
echo  ============================================================
echo.

net session >nul 2>&1
if errorlevel 1 (
  echo  ERROR: este script necesita permisos de Administrador.
  echo  Cerra esta ventana, hace clic derecho sobre el archivo y elegi
  echo  "Ejecutar como administrador".
  echo.
  pause
  exit /b 1
)

if not exist "%WORK%" mkdir "%WORK%" >nul 2>&1

rem ---------------------- 1. Descargar y verificar ---------------------------
if not exist "%WORK%\%WS_EXE%" (
  echo  [1/4] Descargando Wireshark %WS_VERSION% ...
  curl -L -s -S -o "%WORK%\%WS_EXE%" "%WS_URL%" >nul 2>&1
  if errorlevel 1 (
    rem Sin curl (Windows anterior a 1803): certutil hace la descarga.
    certutil -urlcache -split -f "%WS_URL%" "%WORK%\%WS_EXE%" >nul 2>&1
  )
  if not exist "%WORK%\%WS_EXE%" (
    echo.
    echo  ERROR: no se pudo descargar el instalador.
    echo  Descargalo a mano desde:
    echo    %WS_URL%
    echo  y guardalo como:
    echo    %WORK%\%WS_EXE%
    echo  Despues volve a ejecutar este script.
    pause
    exit /b 1
  )
) else (
  echo  [1/4] Instalador ya descargado, se reutiliza.
)

echo        Verificando el hash del instalador ...
set "ACTUAL_SHA="
for /f "skip=1 tokens=* delims=" %%H in ('certutil -hashfile "%WORK%\%WS_EXE%" SHA256 2^>nul') do (
  if not defined ACTUAL_SHA set "ACTUAL_SHA=%%H"
)
set "ACTUAL_SHA=!ACTUAL_SHA: =!"
if /i not "!ACTUAL_SHA!"=="%WS_SHA256%" (
  echo.
  echo  ERROR: el instalador descargado no coincide con el esperado.
  echo    esperado: %WS_SHA256%
  echo    obtenido: !ACTUAL_SHA!
  echo  No se instala nada. Borra la carpeta y volve a intentar:
  echo    %WORK%
  pause
  exit /b 1
)
echo        Hash correcto.

rem --------------------------- 2. Instalar -----------------------------------
echo.
if exist "%TSHARK%" (
  echo  [2/4] Wireshark ya esta instalado, no se reinstala.
  set "WS_WE_INSTALLED=0"
) else (
  echo  [2/4] Instalando Wireshark en silencio ...
  set "WS_WE_INSTALLED=1"
  "%WORK%\%WS_EXE%" /S /desktopicon=no /quicklaunchicon=no >nul 2>&1
  rem NSIS devuelve enseguida, pero la copia sigue en segundo plano: se espera al binario.
  call :wait_for_tshark
  if not exist "%TSHARK%" (
    echo        La instalacion silenciosa no completo.
    echo        Se abre el instalador normal: completa los pasos y este
    echo        script continua solo cuando termine.
    start /wait "" "%WORK%\%WS_EXE%"
  )
  if not exist "%TSHARK%" (
    echo.
    echo  ERROR: no se encontro "%TSHARK%" despues de instalar.
    echo  Revisa que Wireshark se haya instalado y volve a intentar.
    pause
    exit /b 1
  )
)
echo        tshark disponible.

rem -------------------------- 3. Capturar ------------------------------------
echo.
echo  [3/4] Grabando. Para terminar cuando quieras: oprimi la tecla W.
echo.
echo        AHORA, mientras graba:
echo          1. Abri el cliente y entra a la pantalla de stock.
echo          2. Espera a que aparezcan los productos.
echo          3. Si hay boton de actualizar, presionalo una vez.
echo          4. Volve a esta ventana y oprimi W.
echo.
echo        Si no tocas nada, se detiene solo a los %CAPTURE_SECONDS% segundos.
echo        Filtro: host %ERP_HOST% and tcp port %ERP_PORT%
echo.

start "" /b "%TSHARK%" -i 1 -f "host %ERP_HOST% and tcp port %ERP_PORT%" -w "%PCAP%" -q

rem Se le da tiempo a tshark a abrir la interfaz antes de seguir.
timeout /t 5 /nobreak >nul

rem La tecla W termina la captura y el script sigue con la desinstalacion. `choice` espera un segundo por vuelta, asi
rem que no hace falta ninguna otra espera: el contador baja solo. Cualquier otra tecla se informa y se sigue grabando.
set /a TRANSCURRIDO=0
:capture_wait
set /a RESTANTE=%CAPTURE_SECONDS%-TRANSCURRIDO
if %RESTANTE% LEQ 0 goto :capture_stop
rem `choice` devuelve 2 si se oprimio W y 1 si vencio el segundo sin tecla (el default es W, que aca es el
rem temporizador, no una eleccion del operario): solo el 2 detiene la captura.
choice /c wW /n /t 1 /d W >nul 2>&1
if errorlevel 2 goto :capture_stop
set /a TRANSCURRIDO+=1
<nul set /p "=   Grabando... %RESTANTE%s  (W para terminar)    "
goto :capture_wait

:capture_stop
echo.
echo.
echo  Deteniendo la captura ...
taskkill /f /im tshark.exe >nul 2>&1
timeout /t 2 /nobreak >nul

if not exist "%PCAP%" (
  echo  ERROR: no se genero el archivo de captura.
  pause
  exit /b 1
)
for %%F in ("%PCAP%") do set "PCAP_SIZE=%%~zF"
if "!PCAP_SIZE!"=="" set "PCAP_SIZE=0"
echo        Archivo: %PCAP%
echo        Tamano:  !PCAP_SIZE! bytes
if !PCAP_SIZE! LSS 1000 (
  echo.
  echo  AVISO: el archivo es muy chico, probablemente no se capturo trafico.
  echo  Revisa que el cliente hable con %ERP_HOST% y volve a intentar.
)

rem ------------------------ 4. Desinstalar y cerrar --------------------------
echo.
if "%WS_WE_INSTALLED%"=="0" (
  echo  [4/4] Wireshark ya estaba instalado: no se desinstala.
) else (
  echo  [4/4] Desinstalando Wireshark ...
  if exist "%WIRESHARK_DIR%\uninstall.exe" (
    start /wait "" "%WIRESHARK_DIR%\uninstall.exe" /S
    timeout /t 5 /nobreak >nul
    echo        Desinstalacion pedida.
  ) else (
    echo        AVISO: no se encontro el desinstalador.
    echo        Desinstala Wireshark a mano desde Panel de control.
  )
)

echo.
echo  Calculando el hash del archivo ...
certutil -hashfile "%PCAP%" SHA256

echo.
echo  ============================================================
echo   LISTO. Wireshark fue desinstalado.
echo  ============================================================
echo.
echo   El archivo que hay que enviar es este:
echo.
echo     %PCAP%
echo.
echo   Esta en la misma carpeta que este script, dentro de
echo   "captura-erp". Podes abrirla con:
echo.
echo     explorer "%WORK%"
echo.
echo   Contiene credenciales del ERP: no lo subas a un repositorio
echo   ni lo pegues en un chat. Mandalo a la maquina de Ubuntu y
echo   borralo despues de extraer el contrato.
echo.
echo  ============================================================
echo.
explorer "%WORK%"
pause
endlocal

rem Espera a que tshark aparezca, hasta dos minutos. Subrutina y no etiqueta dentro de un bloque: en cmd, saltar
rem a una etiqueta que vive adentro de un `if (...)` no es fiable.
:wait_for_tshark
set /a ESPERA=0
:wait_for_tshark_loop
if exist "%TSHARK%" exit /b 0
set /a ESPERA+=1
if %ESPERA% GEQ 60 exit /b 1
timeout /t 2 /nobreak >nul
goto :wait_for_tshark_loop
