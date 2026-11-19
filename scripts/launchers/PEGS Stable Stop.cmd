@echo off
rem Stable stop entry kept off the desktop.
setlocal
set "HERE=%~dp0"
set "STOP=%HERE%..\..\.pegs-worktrees\stable\scripts\pegs-stop.ps1"
if not exist "%STOP%" set "STOP=%HERE%..\pegs-stop.ps1"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%STOP%" -Mode stable -ShowResult
endlocal
