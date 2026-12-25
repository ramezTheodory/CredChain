@echo off
REM Full practice setup: a private blockchain on this computer, the contract and the site.
title CredChain local test chain
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo This needs Node.js 20 or newer. Install the LTS version from https://nodejs.org and run this again.
  pause
  exit /b 1
)
if not exist node_modules\hardhat (
  echo First run: downloading the developer tools. This can take a few minutes...
  call npm ci --ignore-scripts
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
node scripts\local.js
pause
