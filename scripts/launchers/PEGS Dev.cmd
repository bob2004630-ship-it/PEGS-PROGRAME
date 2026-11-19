@echo off
rem Dev launcher kept off the desktop. Run from this folder when needed.
setlocal
set "HERE=%~dp0"
set "LAUNCH=%HERE%..\..\.pegs-worktrees\dev\scripts\pegs-launch.ps1"
if not exist "%LAUNCH%" set "LAUNCH=%HERE%..\pegs-launch.ps1"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%LAUNCH%" -Mode dev
endlocal
