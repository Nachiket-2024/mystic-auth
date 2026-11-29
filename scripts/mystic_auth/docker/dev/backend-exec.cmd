@echo off
setlocal

rem Command Prompt wrapper for the PowerShell backend-exec helper.
rem Usage: scripts\mystic_auth\docker\dev\backend-exec.cmd alembic heads
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0backend-exec.ps1" %*
exit /b %ERRORLEVEL%
