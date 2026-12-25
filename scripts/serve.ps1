# Small web server for the web folder, used by start.bat. Works with the PowerShell built into Windows.
# Only this computer can reach it.
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path (Join-Path $PSScriptRoot '..') 'web'))
$types = @{
  '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8'
  '.css' = 'text/css; charset=utf-8'; '.pdf' = 'application/pdf'; '.woff2' = 'font/woff2'
}

$listener = $null
foreach ($port in 5173..5192) {
  $try = New-Object System.Net.HttpListener
  $try.Prefixes.Add("http://localhost:$port/")
  try { $try.Start(); $listener = $try; break } catch { }
}
if (-not $listener) { Write-Host 'Could not start: no free port between 5173 and 5192.'; exit 1 }

$url = "http://localhost:$port/?chain=sepolia"
Write-Host ''
Write-Host '  CredChain is running.'
Write-Host ''
Write-Host "  Website:       $url"
Write-Host "  Staff portal:  http://localhost:$port/staff/"
Write-Host ''
Write-Host '  Keep this window open while you use the site. Close it to stop.'
if (-not $env:NO_OPEN) { Start-Process $url }

while ($listener.IsListening) {
  $ctx = $listener.GetContext()
  $res = $ctx.Response
  try {
    if (-not $ctx.Request.IsLocal) { $res.StatusCode = 403; continue }
    $rel = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath).TrimStart('/')
    $file = [IO.Path]::GetFullPath((Join-Path $root $rel))
    $inside = ($file + [IO.Path]::DirectorySeparatorChar).StartsWith($root + [IO.Path]::DirectorySeparatorChar)
    if ($inside -and (Test-Path -LiteralPath $file -PathType Container)) {
      if ($rel -and -not $rel.EndsWith('/')) {
        $res.Redirect("/$rel/" + $ctx.Request.Url.Query)
        continue
      }
      $file = Join-Path $file 'index.html'
    }
    if ($inside -and (Test-Path -LiteralPath $file -PathType Leaf)) {
      $bytes = [IO.File]::ReadAllBytes($file)
      $type = $types[[IO.Path]::GetExtension($file).ToLower()]
      if (-not $type) { $type = 'application/octet-stream' }
      $res.ContentType = $type
      $res.Headers.Add('Cache-Control', 'no-cache')
      $res.ContentLength64 = $bytes.Length
      if ($ctx.Request.HttpMethod -ne 'HEAD') { $res.OutputStream.Write($bytes, 0, $bytes.Length) }
    } else {
      $res.StatusCode = 404
    }
  } catch {
    # The browser went away in the middle of a download: carry on with the next request.
  } finally {
    try { $res.Close() } catch { }
  }
}
