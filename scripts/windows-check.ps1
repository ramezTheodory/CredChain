# Used by GitHub Actions: starts one of the Windows launchers, runs the browser check, stops it again.
param([string]$Program, [string]$Chain)
$env:NO_OPEN = '1'
$env:NODE_PATH = "$env:RUNNER_TEMP\smoke\node_modules"
$app = Start-Process -FilePath (Resolve-Path $Program) -PassThru
$up = $false
foreach ($i in 1..300) {
  try { Invoke-WebRequest 'http://localhost:5173/' -UseBasicParsing -TimeoutSec 2 | Out-Null; $up = $true; break } catch { Start-Sleep 1 }
}
if ($up) {
  Write-Host "$Program is serving the site"
  Get-NetTCPConnection -LocalPort 5173 -State Listen | Format-Table LocalAddress, LocalPort
  node scripts/smoke-test.js http://localhost:5173 $Chain
  $result = $LASTEXITCODE
} else {
  Write-Host "$Program did not start within 5 minutes"
  $result = 1
}
taskkill /PID $app.Id /T /F | Out-Null
exit $result
