param([int]$Port = 8086, [switch]$OpenBrowser, [switch]$Plain)
$ErrorActionPreference = 'Stop'
$rackRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$rackPrefix = $rackRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
$rackMime = @{
    '.html'='text/html; charset=utf-8'; '.css'='text/css; charset=utf-8';
    '.js'='text/javascript; charset=utf-8'; '.mjs'='text/javascript; charset=utf-8';
    '.json'='application/json'; '.wasm'='application/wasm'; '.svg'='image/svg+xml';
    '.png'='image/png'; '.webp'='image/webp'; '.wav'='audio/wav'; '.txt'='text/plain'; '.md'='text/plain'
}

# TcpListener needs no administrator URL reservation and only accepts loopback.
$rackListener = $null
for ($rackAttempt = 0; $rackAttempt -lt 10; $rackAttempt++) {
    try {
        $rackListener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port + $rackAttempt)
        $rackListener.Start()
        break
    } catch { if ($rackAttempt -eq 9) { throw } }
}
$rackPort = ([System.Net.IPEndPoint]$rackListener.LocalEndpoint).Port
$rackUrl = "http://127.0.0.1:$rackPort/"
Write-Host "WebRACK / Experimental / Draft / HOLD"
Write-Host $rackUrl
Write-Host 'Loopback only. Close this window or press Ctrl+C to stop.'
if ($OpenBrowser) { Start-Process $rackUrl }

function Write-RackReply($Stream, $Code, $Reason, $Body, $Type = 'text/plain', $HeadOnly = $false) {
    $rackBytes = [System.Text.Encoding]::UTF8.GetBytes($Body)
    $rackHeader = "HTTP/1.1 $Code $Reason`r`nContent-Type: $Type`r`nContent-Length: $($rackBytes.Length)`r`nConnection: close`r`nX-Content-Type-Options: nosniff`r`nCache-Control: no-cache`r`nCross-Origin-Resource-Policy: same-origin`r`n"
    if (-not $Plain) { $rackHeader += "Cross-Origin-Opener-Policy: same-origin`r`nCross-Origin-Embedder-Policy: require-corp`r`n" }
    $rackHeader += "`r`n"
    $rackHeaderBytes = [System.Text.Encoding]::ASCII.GetBytes($rackHeader)
    $Stream.Write($rackHeaderBytes, 0, $rackHeaderBytes.Length)
    if (-not $HeadOnly) { $Stream.Write($rackBytes, 0, $rackBytes.Length) }
}

try {
    while ($true) {
        $rackClient = $rackListener.AcceptTcpClient()
        $rackStream = $null
        try {
            $rackClient.ReceiveTimeout = 3000
            $rackClient.SendTimeout = 15000
            $rackStream = $rackClient.GetStream()
            $rackRequest = [System.Text.StringBuilder]::new()
            $rackRequestClock = [Diagnostics.Stopwatch]::StartNew()
            while ($rackRequest.Length -lt 16384) {
                if ($rackRequestClock.ElapsedMilliseconds -ge 5000) { throw 'HTTP request deadline exceeded' }
                $rackClient.ReceiveTimeout = [Math]::Max(1, [Math]::Min(3000, 5000 - [int]$rackRequestClock.ElapsedMilliseconds))
                $rackByte = $rackStream.ReadByte()
                if ($rackByte -lt 0) { break }
                [void]$rackRequest.Append([char]$rackByte)
                if ($rackRequest.Length -ge 4 -and $rackRequest.ToString($rackRequest.Length - 4, 4) -eq "`r`n`r`n") { break }
            }
            if (-not $rackRequest.ToString().EndsWith("`r`n`r`n")) { Write-RackReply $rackStream 400 'Bad Request' 'Incomplete or oversized HTTP headers'; continue }
            $rackLine = ($rackRequest.ToString() -split "`r`n")[0]
            if ($rackLine -notmatch '^(GET|HEAD) (/\S*) HTTP/1\.[01]$') {
                Write-RackReply $rackStream 400 'Bad Request' 'GET or HEAD with a relative URL required'
                continue
            }
            $rackHead = $Matches[1] -eq 'HEAD'
            $rackPath = [System.Uri]::UnescapeDataString(($Matches[2] -split '\?')[0])
            if ($rackPath -match '\\|(^|/)\.' -or $rackPath.IndexOf([char]0) -ge 0) {
                Write-RackReply $rackStream 403 'Forbidden' 'Path not served' 'text/plain' $rackHead
                continue
            }
            if ($rackPath.EndsWith('/')) { $rackPath += 'index.html' }
            $rackFile = [System.IO.Path]::GetFullPath((Join-Path $rackRoot $rackPath.TrimStart('/')))
            if (-not $rackFile.StartsWith($rackPrefix, [System.StringComparison]::OrdinalIgnoreCase) -or -not [System.IO.File]::Exists($rackFile)) {
                Write-RackReply $rackStream 404 'Not Found' 'File not found' 'text/plain' $rackHead
                continue
            }
            # Do not follow junctions/symlinks outside the extracted evaluator.
            $rackItem = Get-Item -LiteralPath $rackFile
            $rackReparse = $false
            $rackWalk = $rackItem
            while ($null -ne $rackWalk -and $rackWalk.FullName.Length -ge $rackRoot.Length) {
                if (($rackWalk.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { $rackReparse = $true; break }
                if ($rackWalk -is [System.IO.FileInfo]) { $rackWalk = $rackWalk.Directory } else { $rackWalk = $rackWalk.Parent }
            }
            if ($rackReparse) { Write-RackReply $rackStream 403 'Forbidden' 'Linked paths not served' 'text/plain' $rackHead; continue }
            $rackType = $rackMime[$rackItem.Extension.ToLowerInvariant()]
            if (-not $rackType) { $rackType = 'application/octet-stream' }
            $rackHeader = "HTTP/1.1 200 OK`r`nContent-Type: $rackType`r`nContent-Length: $($rackItem.Length)`r`nConnection: close`r`nX-Content-Type-Options: nosniff`r`nCache-Control: no-cache`r`nCross-Origin-Resource-Policy: same-origin`r`n"
            if (-not $Plain) { $rackHeader += "Cross-Origin-Opener-Policy: same-origin`r`nCross-Origin-Embedder-Policy: require-corp`r`n" }
            $rackHeaderBytes = [System.Text.Encoding]::ASCII.GetBytes($rackHeader + "`r`n")
            $rackStream.Write($rackHeaderBytes, 0, $rackHeaderBytes.Length)
            if (-not $rackHead) {
                $rackFileStream = [System.IO.File]::OpenRead($rackFile)
                try { $rackFileStream.CopyTo($rackStream) } finally { $rackFileStream.Dispose() }
            }
        } catch {
            # A cancelled navigation may close its connection while a file is sent.
            Write-Verbose $_.Exception.Message
        } finally {
            if ($null -ne $rackStream) { $rackStream.Dispose() }
            $rackClient.Close()
        }
    }
} finally { $rackListener.Stop() }
