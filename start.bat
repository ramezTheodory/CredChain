@echo off
REM Opens the CredChain site. Uses PowerShell, which is part of Windows: nothing to install.
title CredChain
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\serve.ps1"
if errorlevel 1 pause
