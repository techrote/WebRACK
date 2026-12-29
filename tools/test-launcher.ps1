$ErrorActionPreference = 'Stop'
$rackRepo = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$rackServerPath = Join-Path $PSScriptRoot 'serve.ps1'
$rackProcess = Start-Process powershell.exe -ArgumentList @('-NoLogo','-NoProfile','-ExecutionPolicy','Bypass','-File',('"' + $rackServerPath + '"'),'-Port','18186') -PassThru -WindowStyle Hidden
try {
    $rackReady = $false
    for ($rackWait=0; $rackWait -lt 60; $rackWait++) {
        try { $rackIndex = Invoke-WebRequest 'http://127.0.0.1:18186/' -UseBasicParsing -TimeoutSec 1; $rackReady = $true; break } catch { Start-Sleep -Milliseconds 100 }
    }
    if (-not $rackReady) { throw 'Windows launcher did not serve a page' }
    if ($rackIndex.StatusCode -ne 200 -or $rackIndex.Content -notmatch 'WebRACK') { throw 'Unexpected launcher document' }
    if ($rackIndex.Headers['Cross-Origin-Opener-Policy'] -ne 'same-origin') { throw 'Missing COOP' }
    if ($rackIndex.Headers['Cross-Origin-Embedder-Policy'] -ne 'require-corp') { throw 'Missing COEP' }
    $rackModule = Invoke-WebRequest 'http://127.0.0.1:18186/src/graph.js' -UseBasicParsing
    if ($rackModule.Headers['Content-Type'] -notmatch 'javascript') { throw 'Incorrect module MIME' }
    $rackHead = Invoke-WebRequest 'http://127.0.0.1:18186/index.html' -Method Head -UseBasicParsing
    if ($rackHead.StatusCode -ne 200) { throw 'HEAD failed' }
    $rackForbidden = $false
    try { Invoke-WebRequest 'http://127.0.0.1:18186/.git/config' -UseBasicParsing | Out-Null } catch { $rackForbidden = [int]$_.Exception.Response.StatusCode -eq 403 }
    if (-not $rackForbidden) { throw 'Git metadata was not blocked' }
    Write-Host 'PASS: Windows PowerShell 5.1 loopback launcher, isolated page, JS MIME, HEAD and path guard'
} finally {
    if (-not $rackProcess.HasExited) { Stop-Process -Id $rackProcess.Id -Force }
}
