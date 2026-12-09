@echo off
setlocal enabledelayedexpansion

echo ============================================
echo   SSL Certificate Generator for Dashboard
echo ============================================
echo.

:: Check if mkcert is installed
where mkcert >nul 2>&1
if %ERRORLEVEL% neq 0 (
    echo ERROR: mkcert is not installed.
    echo.
    echo Install with one of:
    echo   choco install mkcert
    echo   scoop install mkcert
    echo   Or download from: https://github.com/FiloSottile/mkcert/releases
    echo.
    exit /b 1
)

:: Get project root (one level up from scripts/)
set "PROJECT_ROOT=%~dp0.."
set "SSL_DIR=%PROJECT_ROOT%\ssl"

:: Create ssl directory
if not exist "%SSL_DIR%" mkdir "%SSL_DIR%"

:: Install local CA if not already done
echo [1/3] Installing local Certificate Authority...
mkcert -install
if %ERRORLEVEL% neq 0 (
    echo ERROR: Failed to install local CA.
    exit /b 1
)
echo.

:: Detect LAN IP
echo [2/3] Detecting network interfaces...
set "LAN_IP="
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /R "IPv4.*192\. IPv4.*10\. IPv4.*172\."') do (
    set "IP=%%a"
    set "IP=!IP: =!"
    if "!LAN_IP!"=="" (
        set "LAN_IP=!IP!"
    )
)

if "!LAN_IP!"=="" (
    echo WARNING: Could not detect LAN IP. Using localhost only.
    set "HOSTS=localhost 127.0.0.1 ::1"
) else (
    echo Detected LAN IP: !LAN_IP!
    set "HOSTS=localhost 127.0.0.1 ::1 !LAN_IP!"
)
echo.

:: Generate certificates
echo [3/3] Generating SSL certificates...
mkcert -cert-file "%SSL_DIR%\server.crt" -key-file "%SSL_DIR%\server.key" !HOSTS!
if %ERRORLEVEL% neq 0 (
    echo ERROR: Failed to generate certificates.
    exit /b 1
)

echo.
echo ============================================
echo   Certificates generated successfully!
echo ============================================
echo.
echo Files:
echo   %SSL_DIR%\server.crt
echo   %SSL_DIR%\server.key
echo.
echo The dashboard server will automatically detect these
echo and start in HTTPS mode on next launch.
echo.

:: Print mobile setup instructions
echo --- Mobile Device Setup ---
echo.
echo To trust these certificates on mobile devices,
echo install the root CA certificate:
echo.
for /f "delims=" %%p in ('mkcert -CAROOT') do set "CA_ROOT=%%p"
echo   CA certificate: !CA_ROOT!\rootCA.pem
echo.
echo iOS:
echo   1. AirDrop or email rootCA.pem to your device
echo   2. Settings ^> Profile Downloaded ^> Install
echo   3. Settings ^> General ^> About ^> Certificate Trust Settings
echo   4. Enable full trust for mkcert root CA
echo.
echo Android:
echo   1. Transfer rootCA.pem to your device
echo   2. Settings ^> Security ^> Install from storage
echo   3. Select the rootCA.pem file
echo.
echo SECURITY: Never share rootCA-key.pem -- only rootCA.pem
echo.

endlocal
