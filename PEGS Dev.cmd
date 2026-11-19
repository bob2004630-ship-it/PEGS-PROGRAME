@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0..\dev\scripts\pegs-launch.ps1" -Mode dev
