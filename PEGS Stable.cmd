@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0..\stable\scripts\pegs-launch.ps1" -Mode stable
