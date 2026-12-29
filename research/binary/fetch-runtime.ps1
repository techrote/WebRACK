# Optional pinned VST32 runtime installer for Windows 11 / PowerShell 5.1+.
# This downloads and extracts assets only. No DLL or EXE is executed.
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$commit = 'e6e262b3c3b6f2ed23ea7d1e49f29018e6b71a82'
$expected = 'f8f3646c62c9ae4ca34b2ffcb0d05055f3d22325aced37955d4713f47d52aed4'
$url = 'https://github.com/dahlgrenmartin/prometheos-webclap-vstloader/releases/download/v.0.1.0/vstloader-runtime.tar.gz'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$target = Join-Path $root 'optional\vstloader'
$parentDir = Split-Path $target -Parent
if (Test-Path $target) {
    $receiptPath = Join-Path $target 'webrack-receipt.json'
    if ((Test-Path $receiptPath) -and ((Get-Content $receiptPath -Raw | ConvertFrom-Json).archiveSha256 -eq $expected)) {
        Write-Host 'The selected optional runtime is already installed.'
        exit 0
    }
    throw 'Destination already exists without the selected receipt; preserve it and choose a fresh WebRACK folder.'
}
if (-not (Get-Command tar.exe -ErrorAction SilentlyContinue)) { throw 'Windows tar.exe is required for the optional runtime installer.' }
New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
$stage = Join-Path $parentDir ('webrack-vst-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
$previousProgressPreference = $ProgressPreference
try {
    $ProgressPreference = 'SilentlyContinue'
    $archive = Join-Path $stage 'runtime.tar.gz'
    Write-Host 'Downloading the optional 157,490,610-byte runtime from its pinned upstream release...'
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $archive -TimeoutSec 180
    if ((Get-Item $archive).Length -ne 157490610 -or (Get-FileHash $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) {
        throw 'Runtime size or SHA-256 does not match the selected release. No extraction performed.'
    }
    # This exact archive was inspected and has only regular files and directories.
    $members = & tar.exe -tzf $archive
    if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the verified archive.' }
    foreach ($member in $members) {
        if (-not $member.StartsWith('vstloader/') -or $member -match '(^|/)\.\.(/|$)' -or $member -match '^[A-Za-z]:') { throw 'Unsafe archive member.' }
    }
    & tar.exe -xzf $archive -C $stage
    if ($LASTEXITCODE -ne 0) { throw 'Could not extract the verified archive.' }
    Remove-Item -LiteralPath $archive
    $runtime = Join-Path $stage 'vstloader'
    $pages = Get-Content (Join-Path $PSScriptRoot 'upstream-pages.json') -Raw | ConvertFrom-Json
    foreach ($entry in $pages.PSObject.Properties) {
        $dest = Join-Path $runtime (Split-Path $entry.Name -Leaf)
        Invoke-WebRequest -UseBasicParsing -Uri ('https://raw.githubusercontent.com/dahlgrenmartin/prometheos-webclap-vstloader/' + $commit + '/' + $entry.Name) -OutFile $dest -TimeoutSec 180
        if ((Get-FileHash $dest -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.Value) { throw ('Experiment page identity mismatch: ' + $entry.Name) }
    }
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    $plugins = @(
        @{file='PoCSynth.dll';label='PoC Synth';format='vst2'},
        @{file='PoCSynth.vst3';label='PoC Synth VST3';format='vst3'},
        @{file='PoCInvert.dll';label='PoC Invert';format='vst2'},
        @{file='Dexed.dll';label='Dexed 0.9.3';format='vst2'}
    )
    [IO.File]::WriteAllText((Join-Path $runtime 'plugins.json'), ($plugins | ConvertTo-Json -Depth 5), $utf8)
    $receipt = @{commit=$commit;archiveUrl=$url;archiveSha256=$expected;archiveBytes=157490610;upstreamPages=$pages;architectures=@('x86-32');licenses='See SOURCES.md and LICENSE';redistribution='Downloaded from original release; runtime not included in WebRACK source'}
    [IO.File]::WriteAllText((Join-Path $runtime 'webrack-receipt.json'), ($receipt | ConvertTo-Json -Depth 5), $utf8)
    Move-Item -LiteralPath $runtime -Destination $target
    Write-Host 'Runtime ready. Start WebRACK normally and open Binary Lab.'
} finally {
    $ProgressPreference = $previousProgressPreference
    if (Test-Path $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
}
