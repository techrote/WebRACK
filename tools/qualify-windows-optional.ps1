param(
    [ValidateRange(1, 30)][int]$PlaybackSeconds = 5,
    [string]$OutputDirectory = 'evidence\ci-windows-optional'
)
# Deliberately use Windows PowerShell 5.1 and the owner-facing installer/server.
$ErrorActionPreference = 'Stop'
$rackRepo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$rackOutput = if ([IO.Path]::IsPathRooted($OutputDirectory)) { [IO.Path]::GetFullPath($OutputDirectory) } else { [IO.Path]::GetFullPath((Join-Path $rackRepo $OutputDirectory)) }
New-Item -ItemType Directory -Path $rackOutput -Force | Out-Null
$rackPowerShell = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$rackCommit = 'e6e262b3c3b6f2ed23ea7d1e49f29018e6b71a82'
$rackArchiveHash = 'f8f3646c62c9ae4ca34b2ffcb0d05055f3d22325aced37955d4713f47d52aed4'
$rackServer = $null
$rackFailed = $false
$rackChecksPassed = $false
$rackReport = [ordered]@{
    timestampUTC = [DateTime]::UtcNow.ToString('o')
    sourceCommit = (& git -C $rackRepo rev-parse HEAD).Trim()
    scope = 'Windows-hosted browser execution of a pinned 32-bit Windows VST3. No physical audio, USB, listening or low-latency qualification.'
    powershell = [ordered]@{ version = $PSVersionTable.PSVersion.ToString(); edition = $PSVersionTable.PSEdition; executable = $rackPowerShell }
    windows = [Environment]::OSVersion.VersionString
    requestedPlaybackSeconds = $PlaybackSeconds
    passed = $false
}
$rackClock = [Diagnostics.Stopwatch]::StartNew()
function Write-RackPhase([string]$Phase) {
    $rackReport['phase'] = $Phase
    $rackReport['wallSeconds'] = $rackClock.Elapsed.TotalSeconds
    $rackUtf8 = New-Object System.Text.UTF8Encoding($false)
    [IO.File]::WriteAllText((Join-Path $rackOutput 'windows-optional-runtime.json'), ($rackReport | ConvertTo-Json -Depth 15), $rackUtf8)
    Write-Host ('Windows optional gate: ' + $Phase + ' at ' + [Math]::Round($rackClock.Elapsed.TotalSeconds, 2) + ' s')
}
try {
    if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1 -or $PSVersionTable.PSEdition -ne 'Desktop') { throw 'Use Windows PowerShell 5.1 powershell.exe, not pwsh.' }
    Write-RackPhase 'installing-runtime'
    $rackInstaller = Join-Path $rackRepo 'research\binary\fetch-runtime.ps1'
    $rackInstallClock = [Diagnostics.Stopwatch]::StartNew()
    & $rackPowerShell -NoLogo -NoProfile -ExecutionPolicy Bypass -File $rackInstaller 2>&1 | Out-File -FilePath (Join-Path $rackOutput 'installer-output.txt') -Encoding utf8
    $rackInstallCode = $LASTEXITCODE
    $rackReport['installer'] = [ordered]@{ exitCode = $rackInstallCode; seconds = $rackInstallClock.Elapsed.TotalSeconds; scriptSha256 = (Get-FileHash $rackInstaller -Algorithm SHA256).Hash.ToLowerInvariant() }
    if ($rackInstallCode -ne 0) { throw ('PowerShell runtime installer failed with exit code ' + $rackInstallCode) }
    $rackRuntime = Join-Path $rackRepo 'optional\vstloader'
    $rackReceiptPath = Join-Path $rackRuntime 'webrack-receipt.json'
    $rackReceipt = Get-Content -LiteralPath $rackReceiptPath -Raw | ConvertFrom-Json
    if ($rackReceipt.commit -ne $rackCommit -or $rackReceipt.archiveSha256 -ne $rackArchiveHash -or $rackReceipt.archiveBytes -ne 157490610 -or @($rackReceipt.architectures).Count -ne 1 -or $rackReceipt.architectures[0] -ne 'x86-32') { throw 'Installed runtime receipt differs from the selected Windows x86-32 experiment' }
    $rackPageHashes = Get-Content -LiteralPath (Join-Path $rackRepo 'research\binary\upstream-pages.json') -Raw | ConvertFrom-Json
    $rackVerifiedPages = @()
    foreach ($rackPage in $rackPageHashes.PSObject.Properties) {
        $rackPagePath = Join-Path $rackRuntime (Split-Path $rackPage.Name -Leaf)
        $rackActualHash = (Get-FileHash -LiteralPath $rackPagePath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($rackActualHash -ne $rackPage.Value) { throw ('Installed upstream page identity mismatch: ' + $rackPage.Name) }
        $rackVerifiedPages += [ordered]@{ path = $rackPage.Name; sha256 = $rackActualHash }
    }
    $rackRuntimeFiles = @()
    foreach ($rackName in @('boxedwine\boxedwine.html','boxedwine\boxedwine.js','boxedwine\boxedwine.wasm','boxedwine\TinyCore15Wine11.0.zip','boxedwine\vstpoc-prefix.zip','boxedwine\vstpoc.zip','SOURCES.md','LICENSE')) {
        $rackFile = Get-Item -LiteralPath (Join-Path $rackRuntime $rackName)
        if ($rackFile.Length -lt 1) { throw ('Required installed runtime file is empty: ' + $rackName) }
        $rackRuntimeFiles += [ordered]@{ path = $rackName; bytes = $rackFile.Length }
    }
    $rackReport['runtime'] = [ordered]@{ commit = $rackReceipt.commit; archiveSha256 = $rackReceipt.archiveSha256; archiveBytes = $rackReceipt.archiveBytes; architectures = @($rackReceipt.architectures); verifiedPages = $rackVerifiedPages; files = $rackRuntimeFiles }
    $rackReceiptHash = (Get-FileHash $rackReceiptPath -Algorithm SHA256).Hash
    & $rackPowerShell -NoLogo -NoProfile -ExecutionPolicy Bypass -File $rackInstaller 2>&1 | Out-File -FilePath (Join-Path $rackOutput 'installer-repeat-output.txt') -Encoding utf8
    $rackRepeatCode = $LASTEXITCODE
    $rackRepeatHash = (Get-FileHash $rackReceiptPath -Algorithm SHA256).Hash
    if ($rackRepeatCode -ne 0 -or $rackRepeatHash -ne $rackReceiptHash) { throw 'Repeat installation did not preserve the selected receipt' }
    $rackReport['repeatInstall'] = [ordered]@{ exitCode = $rackRepeatCode; receiptUnchanged = $true }
    Write-RackPhase 'starting-server'
    $rackServerPath = Join-Path $PSScriptRoot 'serve.ps1'
    $rackStdout = Join-Path $rackOutput 'server-output.txt'
    $rackStderr = Join-Path $rackOutput 'server-error.txt'
    $rackPython = (Get-Command python -ErrorAction Stop).Source
    $rackProcessRunner = Join-Path $PSScriptRoot 'run-captured-process.py'
    $rackServerResult = Join-Path $rackOutput 'server-process.json'
    # The hosted Windows retry stalled in redirected-server startup. Create
    # only this owned server with real files
    # and explicit non-inheritance; the actual owner-facing PS5.1 server is unchanged.
    & $rackPython $rackProcessRunner --stdout $rackStdout --stderr $rackStderr --result $rackServerResult --start-only -- $rackPowerShell -NoLogo -NoProfile -ExecutionPolicy Bypass -File $rackServerPath -Port 0
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the owned PowerShell server process' }
    $rackServerReceipt = Get-Content -LiteralPath $rackServerResult -Raw | ConvertFrom-Json
    $rackReport['serverProcess'] = $rackServerReceipt
    if (-not $rackServerReceipt.launchSucceeded -or $rackServerReceipt.processExited) { throw 'The owned PowerShell server did not remain running after launch' }
    $rackServer = [Diagnostics.Process]::GetProcessById([int]$rackServerReceipt.pid)
    Write-RackPhase 'server-process-started'
    $rackUrl = $null
    for ($rackWait = 0; $rackWait -lt 100; $rackWait++) {
        if ($rackServer.HasExited) { throw 'PowerShell server exited during startup' }
        if (Test-Path -LiteralPath $rackStdout) {
            foreach ($rackLine in @(Get-Content -LiteralPath $rackStdout)) { if ($rackLine -match '^http://127\.0\.0\.1:\d+/$') { $rackUrl = $rackLine; break } }
        }
        if ($rackUrl) { break }
        Start-Sleep -Milliseconds 100
    }
    if (-not $rackUrl) { throw 'PowerShell server did not report its loopback address' }
    Write-RackPhase 'server-address-found'
    $rackHttpResult = Join-Path $rackOutput 'http-process.json'
    & $rackPython $rackProcessRunner --stdout (Join-Path $rackOutput 'http-output.txt') --stderr (Join-Path $rackOutput 'http-error.txt') --result $rackHttpResult --timeout 45 -- $rackPython (Join-Path $PSScriptRoot 'verify-loopback.py') $rackUrl $rackArchiveHash
    $rackHttpCode = $LASTEXITCODE
    $rackReport['httpProcess'] = Get-Content -LiteralPath $rackHttpResult -Raw | ConvertFrom-Json
    if ($rackHttpCode -ne 0) { throw 'Bounded loopback HTTP verification failed; inspect http-error.txt' }
    $rackReport['server'] = Get-Content -LiteralPath (Join-Path $rackOutput 'http-output.txt') -Raw | ConvertFrom-Json
    $rackReport['server'] | Add-Member -NotePropertyName scriptSha256 -NotePropertyValue (Get-FileHash $rackServerPath -Algorithm SHA256).Hash.ToLowerInvariant()
    Write-RackPhase 'server-http-verified'
    $rackProbe = Join-Path $rackRepo 'research\binary\probe_lab.py'
    $rackProbeStdout = Join-Path $rackOutput 'probe-output.txt'
    $rackProbeStderr = Join-Path $rackOutput 'probe-error.txt'
    $rackProcessResult = Join-Path $rackOutput 'probe-process.json'
    Write-RackPhase 'running-browser-probe'
    # Do not leave browser descendants holding PowerShell native-command pipes.
    # The separate runner captures to real files and bounds the entire process.
    & $rackPython $rackProcessRunner --stdout $rackProbeStdout --stderr $rackProbeStderr --result $rackProcessResult --timeout 330 -- $rackPython $rackProbe --base-url $rackUrl --engine chromium --plugin PoCSynth.vst3 --block 256 --latency 4096 --seconds $PlaybackSeconds --startup-timeout 240 --out $rackOutput
    $rackProbeCode = $LASTEXITCODE
    if (Test-Path -LiteralPath $rackProcessResult) { $rackReport['probeProcess'] = Get-Content -LiteralPath $rackProcessResult -Raw | ConvertFrom-Json }
    Write-RackPhase 'browser-process-returned'
    $rackProbePath = Join-Path $rackOutput 'lab-chromium-PoCSynth-vst3-B256-L4096-steady.json'
    if (Test-Path -LiteralPath $rackProbePath) {
        $rackProbeResult = Get-Content -LiteralPath $rackProbePath -Raw | ConvertFrom-Json
        $rackReport['browserProbe'] = [ordered]@{ exitCode = $rackProbeCode; report = [IO.Path]::GetFileName($rackProbePath); passed = $rackProbeResult.passed; browser = $rackProbeResult.browser; bootMs = $rackProbeResult.final.metrics.bootMs; loadMs = $rackProbeResult.final.metrics.loadMs; stream = $rackProbeResult.final.metrics.stream; stop = $rackProbeResult.stop; error = $rackProbeResult.error; pageErrors = @($rackProbeResult.pageErrors) }
        if (-not $rackProbeResult.passed -or $rackProbeResult.final.plugin -ne 'PoCSynth.vst3' -or $rackProbeResult.final.candidate.architecture -ne 'x86-32' -or -not $rackProbeResult.stop.passed) { throw 'Actual Windows-hosted playback or Stop did not pass; see the retained browser report' }
    } else { throw 'Browser probe did not produce a result report' }
    if ($rackProbeCode -ne 0) { throw ('Browser probe failed with exit code ' + $rackProbeCode) }
    $rackChecksPassed = $true
} catch {
    $rackFailed = $true
    $rackReport['error'] = $_.Exception.Message
    Write-Host ('FAIL: ' + $_.Exception.Message)
} finally {
    Write-RackPhase 'stopping-server'
    if ($null -ne $rackServer) {
        try {
            if (-not $rackServer.HasExited) { Stop-Process -Id $rackServer.Id -Force -ErrorAction Stop }
            [void]$rackServer.WaitForExit(5000)
            $rackReport['serverStopped'] = $rackServer.HasExited
            if (-not $rackServer.HasExited) { throw 'Owned PowerShell server did not stop within five seconds' }
        } catch { $rackFailed = $true; $rackReport['cleanupError'] = $_.Exception.Message }
    }
    # Preserve short diagnostics, never the downloaded runtime or guest files.
    $rackLogs = [ordered]@{}
    foreach ($rackLogName in @('installer-output.txt','installer-repeat-output.txt','server-output.txt','server-error.txt','http-output.txt','http-error.txt','probe-output.txt','probe-error.txt')) {
        $rackLogPath = Join-Path $rackOutput $rackLogName
        if (Test-Path -LiteralPath $rackLogPath) {
            $rackText = [string](Get-Content -LiteralPath $rackLogPath -Raw)
            if ($rackText.Length -gt 6000) { $rackText = $rackText.Substring($rackText.Length - 6000) }
            $rackLogs[$rackLogName] = $rackText
        }
    }
    $rackReport['logs'] = $rackLogs
    $rackReport['passed'] = $rackChecksPassed -and -not $rackFailed
    Write-RackPhase 'completed'
}
if ($rackFailed) { exit 1 }
Write-Host 'PASS: Windows PowerShell installer, isolated server, actual x86-32 VST3 playback and observable Stop'
