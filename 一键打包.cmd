@echo off
setlocal EnableExtensions
cd /d "%~dp0"

rem One-click APK build launcher (Yeren Quant).
rem Keep this file ASCII-only with CRLF line endings.
rem Bash search order:
rem   1. Git for Windows standard paths
rem   2. registry GitForWindows InstallPath (HKLM / Wow6432Node / HKCU)
rem   3. git.exe found on PATH -> derive sibling bin\bash.exe
rem      (covers custom install roots like G:\APP2\Git\Git)
rem   4. WorkBuddy bundled PortableGit
rem   5. whatever `where bash` finds, excluding WSL System32\bash.exe

set "BASH_EXE="

if exist "%ProgramFiles%\Git\bin\bash.exe" set "BASH_EXE=%ProgramFiles%\Git\bin\bash.exe"
if not defined BASH_EXE if exist "%ProgramFiles(x86)%\Git\bin\bash.exe" set "BASH_EXE=%ProgramFiles(x86)%\Git\bin\bash.exe"
if not defined BASH_EXE if exist "%LocalAppData%\Programs\Git\bin\bash.exe" set "BASH_EXE=%LocalAppData%\Programs\Git\bin\bash.exe"

if not defined BASH_EXE for /f "tokens=2*" %%a in ('reg query "HKLM\SOFTWARE\GitForWindows" /v InstallPath 2^>nul ^| findstr /i "InstallPath"') do if exist "%%b\bin\bash.exe" set "BASH_EXE=%%b\bin\bash.exe"
if not defined BASH_EXE for /f "tokens=2*" %%a in ('reg query "HKLM\SOFTWARE\Wow6432Node\GitForWindows" /v InstallPath 2^>nul ^| findstr /i "InstallPath"') do if exist "%%b\bin\bash.exe" set "BASH_EXE=%%b\bin\bash.exe"
if not defined BASH_EXE for /f "tokens=2*" %%a in ('reg query "HKCU\SOFTWARE\GitForWindows" /v InstallPath 2^>nul ^| findstr /i "InstallPath"') do if exist "%%b\bin\bash.exe" set "BASH_EXE=%%b\bin\bash.exe"

if not defined BASH_EXE for /f "delims=" %%i in ('where git 2^>nul') do (
    if not defined BASH_EXE if exist "%%~dpi..\bin\bash.exe" set "BASH_EXE=%%~dpi..\bin\bash.exe"
)

if not defined BASH_EXE for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\PortableGit\versions\*") do if exist "%%D\bin\bash.exe" set "BASH_EXE=%%D\bin\bash.exe"
if not defined BASH_EXE for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\PortableGit\versions\*") do if exist "%%D\usr\bin\bash.exe" set "BASH_EXE=%%D\usr\bin\bash.exe"
if not defined BASH_EXE for /d %%D in ("E:\workbuddy\versions\*") do if exist "%%D\resources\vendor\PortableGit\usr\bin\bash.exe" set "BASH_EXE=%%D\resources\vendor\PortableGit\usr\bin\bash.exe"

if not defined BASH_EXE for /f "delims=" %%i in ('where bash 2^>nul') do (
    if not defined BASH_EXE if /i not "%%~fi"=="C:\Windows\System32\bash.exe" set "BASH_EXE=%%~fi"
)

if not defined BASH_EXE (
    echo [ERROR] bash not found. Please install Git for Windows first:
    echo         https://git-scm.com/download/win
    echo.
    echo Press any key to close...
    pause >nul
    exit /b 1
)

rem Make WorkBuddy-bundled node/python visible if not already on PATH.
for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do if exist "%%D\node.exe" set "PATH=%PATH%;%%D"
for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\python\versions\*") do if exist "%%D\python.exe" set "PATH=%PATH%;%%D"

chcp 65001 >nul
echo Using bash: %BASH_EXE%
echo.
"%BASH_EXE%" package_apk.sh %*
set "RC=%errorlevel%"
echo.
if not "%RC%"=="0" (
    echo [FAILED] exit code %RC%. Check hints above; full log is in build\logs\
) else (
    echo [OK] APK is in the build\ folder. Build history: build\BUILD-HISTORY.md
)
echo.
echo Press any key to close...
pause >nul
endlocal
exit /b %RC%
