<#
.SYNOPSIS
    Install RayuCode Desktop on Windows.
.DESCRIPTION
    Downloads the verified RayuCode Desktop NSIS installer (.exe) from GitHub
    Releases with a live progress UI, verifies its SHA-256 checksum against
    SHA256SUMS, unblocks the downloaded executable, and launches the installer.

    PowerShell one-liner:
      irm https://rayucode.com/install-desktop.ps1 | iex

    Command Prompt (cmd.exe) one-liner:
      powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://rayucode.com/install-desktop.ps1 | iex"

    Run with options in PowerShell:
      & ([scriptblock]::Create((irm https://rayucode.com/install-desktop.ps1))) -Preview
.PARAMETER Version
    Install a specific release tag (for example v0.1.1 or v0.1.0-preview.6).
.PARAMETER Preview
    Prefer the newest prerelease / preview build.
.PARAMETER Portable
    Download the compiled portable .zip archive instead of the setup .exe,
    extract it to -InstallDir (default: %LOCALAPPDATA%\RayuCode), and add a Start Menu shortcut.
.PARAMETER InstallDir
    Target extraction directory when using -Portable (default: %LOCALAPPDATA%\RayuCode).
.PARAMETER Silent
    Run the NSIS installer unattended (/S).
.PARAMETER DownloadOnly
    Download and verify the installer (.exe or -Portable .zip) without running/extracting it.
.PARAMETER DownloadDir
    Target directory used with -DownloadOnly (default: Downloads folder).
.PARAMETER Store
    Install the Microsoft-signed RayuCode Desktop package from the Microsoft
    Store via winget (passes Windows 11 Smart App Control with zero warnings).
.PARAMETER StoreProductId
    Override the Microsoft Store Product ID used with -Store (default: env
    RAYU_MS_STORE_PRODUCT_ID or built-in Store ID once published).
.PARAMETER Help
    Show this help text.
#>
param(
    [string]$Version,
    [switch]$Preview,
    [switch]$Portable,
    [string]$InstallDir,
    [switch]$Silent,
    [switch]$DownloadOnly,
    [string]$DownloadDir,
    [switch]$Store,
    [string]$StoreProductId,
    [switch]$Help
)

$script:PrevErrorActionPreference = $ErrorActionPreference
$ErrorActionPreference = 'Stop'
$TempDir = $null
try {

if ($Help) {
    $helpPrinted = $false
    if ($MyInvocation.MyCommand.Path) {
        Get-Help $MyInvocation.MyCommand.Path -Full 2>$null
        $helpPrinted = $?
    }
    if (-not $helpPrinted) {
        Write-Host @"
RayuCode Desktop installer (Windows)

  PowerShell:
    irm https://rayucode.com/install-desktop.ps1 | iex

  Command Prompt (cmd.exe):
    powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://rayucode.com/install-desktop.ps1 | iex"

Options (when run via scriptblock/file):
  -Version <tag>     Install a specific release tag (e.g. v0.1.1 or v0.1.0-preview.6)
  -Preview           Prefer the newest prerelease / preview build
  -Portable          Install compiled portable .zip to %LOCALAPPDATA%\RayuCode
  -InstallDir <dir>  Target folder for -Portable (default: %LOCALAPPDATA%\RayuCode)
  -Silent            Pass /S to the NSIS setup installer
  -Store             Install the Microsoft-signed package from Microsoft Store (via winget)
  -StoreProductId    Override Microsoft Store Product ID for -Store
  -DownloadOnly      Verify and keep the setup .exe (or -Portable .zip) without running
  -DownloadDir <dir> Target directory for -DownloadOnly
"@
    }
    $ErrorActionPreference = $script:PrevErrorActionPreference
    return
}

if ($PSVersionTable.PSVersion.Major -lt 5) {
    throw "PowerShell 5.1 or later is required."
}

try {
    $protocols = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    if ([Enum]::IsDefined([Net.SecurityProtocolType], 12288)) {
        $protocols = $protocols -bor ([Net.SecurityProtocolType]12288)
    }
    [Net.ServicePointManager]::SecurityProtocol = $protocols
} catch {
}

# Console capability detection (safe across Windows Terminal, conhost/cmd, and CI pipes).
$script:IsInteractive = $false
try {
    $script:IsInteractive = -not [Console]::IsOutputRedirected
} catch {
    $script:IsInteractive = $false
}

$script:UseUnicode = $false
try {
    if ($script:IsInteractive -and (([Console]::OutputEncoding.CodePage -eq 65001) -or $env:WT_SESSION -or ($env:TERM_PROGRAM -eq 'vscode'))) {
        $script:UseUnicode = $true
    }
} catch {
    $script:UseUnicode = $false
}

$script:Invariant = [System.Globalization.CultureInfo]::InvariantCulture
$script:BarFill = if ($script:UseUnicode) { [string][char]0x2588 } else { '#' }
$script:BarEmpty = if ($script:UseUnicode) { [string][char]0x2591 } else { '-' }
$script:OkMark = if ($script:UseUnicode) { [string][char]0x2713 } else { 'ok' }
$script:ArrowMark = if ($script:UseUnicode) { [string][char]0x2192 } else { '->' }
$script:RuleChar = if ($script:UseUnicode) { [string][char]0x2500 } else { '-' }
$script:SpinFrames = @('|', '/', '-', '\')

function Get-ConsoleWidth {
    try {
        if ($script:IsInteractive) {
            $w = [Console]::WindowWidth
            if ($w -ge 40) { return $w }
        }
    } catch {
    }
    return 80
}

function Write-InlineStatus {
    param(
        [string]$Text,
        [string]$Color = 'Cyan'
    )
    if (-not $script:IsInteractive) { return }
    $maxLen = (Get-ConsoleWidth) - 1
    if ($maxLen -lt 20) { $maxLen = 79 }
    $line = if ($Text.Length -gt $maxLen) {
        $Text.Substring(0, $maxLen)
    } else {
        $Text.PadRight($maxLen)
    }
    Write-Host -NoNewline ("`r" + $line) -ForegroundColor $Color
}

function Clear-InlineStatus {
    if (-not $script:IsInteractive) { return }
    $maxLen = (Get-ConsoleWidth) - 1
    if ($maxLen -lt 20) { $maxLen = 79 }
    Write-Host -NoNewline ("`r" + (' ' * $maxLen) + "`r")
}

function Format-ByteSize {
    param([long]$Bytes)
    if ($Bytes -ge 1073741824) {
        return [string]::Format($script:Invariant, "{0:0.00} GB", ($Bytes / 1073741824.0))
    }
    if ($Bytes -ge 1048576) {
        return [string]::Format($script:Invariant, "{0:0.0} MB", ($Bytes / 1048576.0))
    }
    if ($Bytes -ge 1024) {
        return [string]::Format($script:Invariant, "{0:0.0} KB", ($Bytes / 1024.0))
    }
    return "$Bytes B"
}

function Format-Duration {
    param([double]$Seconds)
    if ($Seconds -lt 0) { $Seconds = 0 }
    $totalSec = [int][Math]::Floor($Seconds)
    $mins = [int][Math]::Floor($totalSec / 60)
    $secs = $totalSec % 60
    return [string]::Format($script:Invariant, "{0:00}:{1:00}", $mins, $secs)
}

function Write-Banner {
    param(
        [string]$Arch,
        [string]$ModeLabel
    )
    Write-Host ""
    Write-Host "RayuCode Desktop Installer" -ForegroundColor Cyan -NoNewline
    Write-Host "  (Windows $Arch - $ModeLabel)" -ForegroundColor DarkGray
    Write-Host ($script:RuleChar * 54) -ForegroundColor DarkGray
}

function Write-Step {
    param(
        [int]$Index,
        [int]$Total,
        [string]$Message
    )
    Write-Host ("[{0}/{1}] " -f $Index, $Total) -ForegroundColor Cyan -NoNewline
    Write-Host $Message -ForegroundColor White
}

function Write-StepInfo {
    param([string]$Message)
    Write-Host ("      " + $Message) -ForegroundColor DarkGray
}

function Write-StepOk {
    param([string]$Message)
    Write-Host ("  [{0}] " -f $script:OkMark) -ForegroundColor Green -NoNewline
    Write-Host $Message -ForegroundColor Green
}

function Write-StepWarn {
    param([string]$Message)
    Write-Host ("  [!] " + $Message) -ForegroundColor Yellow
}

function Write-ProgressBar {
    param(
        [long]$Current,
        [long]$Total,
        [double]$BytesPerSec = 0,
        [string]$UnitMode = 'bytes',
        [switch]$Done
    )
    if (-not $script:IsInteractive) { return }
    $width = Get-ConsoleWidth
    $barWidth = if ($width -ge 92) { 28 } elseif ($width -ge 72) { 22 } else { 14 }

    if ($Total -gt 0) {
        $ratio = [double]$Current / [double]$Total
        if ($ratio -lt 0.0) { $ratio = 0.0 }
        if ($ratio -gt 1.0) { $ratio = 1.0 }
        $filled = [int][Math]::Round($ratio * $barWidth)
        if ($filled -lt 0) { $filled = 0 }
        if ($filled -gt $barWidth) { $filled = $barWidth }
        $empty = $barWidth - $filled
        $bar = ($script:BarFill * $filled) + ($script:BarEmpty * $empty)
        $pctText = [string]::Format($script:Invariant, "{0,5:0.0}%", ($ratio * 100.0))

        if ($UnitMode -eq 'count') {
            $detail = [string]::Format($script:Invariant, "{0}/{1} files", $Current, $Total)
        } else {
            $curFmt = Format-ByteSize -Bytes $Current
            $totFmt = Format-ByteSize -Bytes $Total
            $detail = "$curFmt / $totFmt"
            if ($BytesPerSec -gt 0) {
                $speedFmt = Format-ByteSize -Bytes ([long]$BytesPerSec)
                $detail = "$detail  $speedFmt/s"
                if (-not $Done -and $Current -lt $Total) {
                    $etaSec = ([double]($Total - $Current)) / $BytesPerSec
                    if ($etaSec -lt 36000) {
                        $detail = "$detail  ETA $(Format-Duration -Seconds $etaSec)"
                    }
                }
            }
        }
        $line = "  [$bar] $pctText  $detail"
    } else {
        $curFmt = if ($UnitMode -eq 'count') { "$Current files" } else { Format-ByteSize -Bytes $Current }
        $speedPart = if ($BytesPerSec -gt 0 -and $UnitMode -ne 'count') {
            "  $(Format-ByteSize -Bytes ([long]$BytesPerSec))/s"
        } else {
            ""
        }
        $line = "  Downloading: $curFmt$speedPart"
    }

    $color = if ($Done) { 'Green' } else { 'Cyan' }
    Write-InlineStatus -Text $line -Color $color
    if ($Done) {
        Write-Host ""
    }
}

function ConvertFrom-WebContent {
    param($Content)
    if ($null -eq $Content) { return "" }
    if ($Content -is [byte[]]) {
        return [System.Text.Encoding]::UTF8.GetString($Content)
    }
    return [string]$Content
}

function ConvertTo-FlatArray {
    param($Value)
    $result = New-Object System.Collections.Generic.List[object]
    $stack = New-Object System.Collections.Generic.Stack[object]
    $stack.Push($Value)
    while ($stack.Count -gt 0) {
        $current = $stack.Pop()
        if ($null -eq $current) {
            continue
        }
        if (($current -is [string]) -or ($current -is [System.Collections.IDictionary]) -or -not ($current -is [System.Collections.IEnumerable])) {
            $result.Add($current)
            continue
        }
        $items = New-Object System.Collections.Generic.List[object]
        foreach ($item in $current) {
            $items.Add($item)
        }
        for ($i = $items.Count - 1; $i -ge 0; $i--) {
            $stack.Push($items[$i])
        }
    }
    return , $result.ToArray()
}

function Get-TargetArch {
    try {
        $arch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture
        switch ($arch.ToString().ToUpperInvariant()) {
            'ARM64' { return 'arm64' }
            'X64'   { return 'x64' }
        }
    } catch {
    }
    $envArch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    switch (($envArch | Out-String).Trim().ToUpperInvariant()) {
        'ARM64' { return 'arm64' }
        'AMD64' { return 'x64' }
        'EM64T' { return 'x64' }
        default {
            throw "Unsupported Windows architecture: $envArch (RayuCode Desktop supports x64 and arm64)."
        }
    }
}

function Invoke-TextGet {
    param(
        [string]$Uri,
        [hashtable]$Headers = @{}
    )
    $mergedHeaders = @{ 'User-Agent' = 'rayucode-desktop-installer' }
    foreach ($key in $Headers.Keys) {
        $mergedHeaders[$key] = $Headers[$key]
    }
    $prevProgress = $ProgressPreference
    try {
        $ProgressPreference = 'SilentlyContinue'
        $resp = Invoke-WebRequest -Uri $Uri -Headers $mergedHeaders -UseBasicParsing
        return (ConvertFrom-WebContent -Content $resp.Content)
    } finally {
        $ProgressPreference = $prevProgress
    }
}

function Invoke-GitHubJson {
    param([string]$Uri)
    $jsonText = Invoke-TextGet -Uri $Uri -Headers @{ 'Accept' = 'application/vnd.github+json' }
    return ($jsonText | ConvertFrom-Json)
}

function Resolve-LatestStableTag {
    param(
        [string]$RepoName,
        [string]$ApiBaseUrl
    )
    # Zero GitHub API quota path: follow https://github.com/<repo>/releases/latest redirect.
    $prevProgress = $ProgressPreference
    try {
        $ProgressPreference = 'SilentlyContinue'
        $resp = Invoke-WebRequest -Uri "https://github.com/$RepoName/releases/latest" -Method Head -UseBasicParsing
        $baseResponse = $resp.BaseResponse
        $resolvedUri = $null
        if ($baseResponse) {
            if ($baseResponse.PSObject.Properties['ResponseUri'] -and $baseResponse.ResponseUri) {
                $resolvedUri = [string]$baseResponse.ResponseUri
            } elseif ($baseResponse.PSObject.Properties['RequestMessage'] -and $baseResponse.RequestMessage) {
                $resolvedUri = [string]$baseResponse.RequestMessage.RequestUri
            }
        }
        if ($resolvedUri -and ($resolvedUri -match '/releases/tag/([^/?#]+)')) {
            return [Uri]::UnescapeDataString($Matches[1])
        }
    } catch {
    } finally {
        $ProgressPreference = $prevProgress
    }

    try {
        $latest = Invoke-GitHubJson -Uri "$ApiBaseUrl/latest"
        if ($latest -and $latest.PSObject.Properties['tag_name'] -and $latest.tag_name) {
            return [string]$latest.tag_name
        }
    } catch {
    }
    return $null
}

function Resolve-NewestReleaseTag {
    param(
        [string]$RepoName,
        [string]$ApiBaseUrl
    )
    # Primary (zero API quota): Atom feed avoids api.github.com 60 req/hr limit and
    # PowerShell 5.1 Invoke-RestMethod JSON array wrapping bugs.
    try {
        $atomText = Invoke-TextGet -Uri "https://github.com/$RepoName/releases.atom"
        if ($atomText -match '<entry>[\s\S]*?href=["\x27][^"\x27]*/releases/tag/([^"\x27/?#]+)["\x27]') {
            return [Uri]::UnescapeDataString($Matches[1])
        }
    } catch {
    }

    # Secondary fallback via api.github.com, explicitly flattened for PS 5.1 compatibility.
    try {
        $rawReleases = Invoke-GitHubJson -Uri "$ApiBaseUrl`?per_page=20"
        foreach ($rel in (ConvertTo-FlatArray -Value $rawReleases)) {
            if ($null -eq $rel) { continue }
            $isDraft = ($rel.PSObject.Properties['draft'] -and $rel.draft -eq $true)
            if (-not $isDraft -and $rel.PSObject.Properties['tag_name'] -and $rel.tag_name) {
                return [string]$rel.tag_name
            }
        }
    } catch {
    }
    return $null
}

function Save-WithProgressStream {
    param(
        [string]$Uri,
        [string]$OutFile
    )
    $response = $null
    $respStream = $null
    $fileStream = $null
    try {
        [System.Net.HttpWebRequest]$req = [System.Net.WebRequest]::Create($Uri)
        $req.Method = 'GET'
        $req.UserAgent = 'rayucode-desktop-installer'
        $req.AllowAutoRedirect = $true
        $req.MaximumAutomaticRedirections = 10
        $req.Timeout = 30000
        $req.ReadWriteTimeout = 60000
        if ($req.Proxy) {
            try {
                $req.Proxy.Credentials = [System.Net.CredentialCache]::DefaultNetworkCredentials
            } catch {
            }
        }

        $response = $req.GetResponse()
        $totalBytes = [long]$response.ContentLength
        $respStream = $response.GetResponseStream()
        $fileStream = New-Object System.IO.FileStream(
            $OutFile,
            [System.IO.FileMode]::Create,
            [System.IO.FileAccess]::Write,
            [System.IO.FileShare]::None
        )

        $buffer = New-Object byte[] 65536
        [long]$downloaded = 0
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        [long]$lastDrawMs = -200
        $nextMilestone = 25

        while (($read = $respStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $fileStream.Write($buffer, 0, $read)
            $downloaded += $read
            $elapsedMs = $sw.ElapsedMilliseconds

            if ($script:IsInteractive) {
                if (($elapsedMs - $lastDrawMs) -ge 100) {
                    $speed = if ($sw.Elapsed.TotalSeconds -gt 0.05) { $downloaded / $sw.Elapsed.TotalSeconds } else { 0 }
                    Write-ProgressBar -Current $downloaded -Total $totalBytes -BytesPerSec $speed
                    $lastDrawMs = $elapsedMs
                }
            } elseif ($totalBytes -gt 0) {
                $pct = [int][Math]::Floor(($downloaded * 100.0) / $totalBytes)
                while ($nextMilestone -le 100 -and $pct -ge $nextMilestone) {
                    Write-StepInfo ("Download progress: {0}% ({1} / {2})" -f $nextMilestone, (Format-ByteSize -Bytes $downloaded), (Format-ByteSize -Bytes $totalBytes))
                    $nextMilestone += 25
                }
            }
        }

        $fileStream.Flush()
        if ($totalBytes -gt 0 -and $downloaded -ne $totalBytes) {
            throw "Incomplete download ($downloaded of $totalBytes bytes received)."
        }

        $finalSpeed = if ($sw.Elapsed.TotalSeconds -gt 0.05) { $downloaded / $sw.Elapsed.TotalSeconds } else { 0 }
        if ($script:IsInteractive) {
            $finalTotal = if ($totalBytes -gt 0) { $totalBytes } else { $downloaded }
            Write-ProgressBar -Current $downloaded -Total $finalTotal -BytesPerSec $finalSpeed -Done
        } elseif ($totalBytes -le 0) {
            Write-StepInfo ("Downloaded {0}" -f (Format-ByteSize -Bytes $downloaded))
        }
    } finally {
        if ($fileStream) { try { $fileStream.Dispose() } catch {} }
        if ($respStream) { try { $respStream.Dispose() } catch {} }
        if ($response) { try { $response.Close() } catch {} }
    }
}

function Save-WithRetry {
    param(
        [string]$Uri,
        [string]$OutFile,
        [int]$Attempts = 3,
        [switch]$ShowProgress
    )
    $headers = @{ 'User-Agent' = 'rayucode-desktop-installer' }
    for ($i = 1; $i -le $Attempts; $i++) {
        $prevProgress = $ProgressPreference
        try {
            if ($ShowProgress) {
                try {
                    Save-WithProgressStream -Uri $Uri -OutFile $OutFile
                    return
                } catch {
                    if ($script:IsInteractive) {
                        Clear-InlineStatus
                    }
                    Remove-Item -Path $OutFile -Force -ErrorAction SilentlyContinue
                    if ($i -eq $Attempts) {
                        # Final safety fallback to Invoke-WebRequest before giving up.
                        Write-StepWarn "Streaming download unavailable; falling back to standard download..."
                        $ProgressPreference = 'SilentlyContinue'
                        Invoke-WebRequest -Uri $Uri -OutFile $OutFile -Headers $headers -UseBasicParsing
                        return
                    }
                    throw
                }
            } else {
                $ProgressPreference = 'SilentlyContinue'
                Invoke-WebRequest -Uri $Uri -OutFile $OutFile -Headers $headers -UseBasicParsing
                return
            }
        } catch {
            Remove-Item -Path $OutFile -Force -ErrorAction SilentlyContinue
            if ($i -eq $Attempts) {
                throw
            }
            Write-StepWarn "Download attempt $i/$Attempts failed, retrying in $($i * 2)s..."
            Start-Sleep -Seconds ($i * 2)
        } finally {
            $ProgressPreference = $prevProgress
        }
    }
}

function Get-FileSha256WithProgress {
    param([string]$FilePath)
    $fs = $null
    $sha = $null
    try {
        $info = Get-Item -LiteralPath $FilePath
        $totalBytes = [long]$info.Length
        $sha = [System.Security.Cryptography.SHA256]::Create()
        $fs = [System.IO.File]::OpenRead($FilePath)
        $buffer = New-Object byte[] 1048576
        [long]$processed = 0
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        [long]$lastDrawMs = -200

        while (($read = $fs.Read($buffer, 0, $buffer.Length)) -gt 0) {
            [void]$sha.TransformBlock($buffer, 0, $read, $null, 0)
            $processed += $read
            $elapsedMs = $sw.ElapsedMilliseconds
            if ($script:IsInteractive -and (($elapsedMs - $lastDrawMs) -ge 80)) {
                $speed = if ($sw.Elapsed.TotalSeconds -gt 0.05) { $processed / $sw.Elapsed.TotalSeconds } else { 0 }
                Write-ProgressBar -Current $processed -Total $totalBytes -BytesPerSec $speed
                $lastDrawMs = $elapsedMs
            }
        }

        $empty = New-Object byte[] 0
        [void]$sha.TransformFinalBlock($empty, 0, 0)
        if ($script:IsInteractive) {
            $finalSpeed = if ($sw.Elapsed.TotalSeconds -gt 0.05) { $processed / $sw.Elapsed.TotalSeconds } else { 0 }
            Write-ProgressBar -Current $totalBytes -Total $totalBytes -BytesPerSec $finalSpeed -Done
        }
        return ([BitConverter]::ToString($sha.Hash).Replace('-', '').ToLowerInvariant())
    } catch {
        if ($script:IsInteractive) {
            Clear-InlineStatus
        }
        return ((Get-FileHash -LiteralPath $FilePath -Algorithm SHA256).Hash.ToLowerInvariant())
    } finally {
        if ($fs) { $fs.Dispose() }
        if ($sha) { $sha.Dispose() }
    }
}

function Expand-ZipWithProgress {
    param(
        [string]$ZipPath,
        [string]$DestinationPath
    )
    $zip = $null
    try {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $dirSep = [string][System.IO.Path]::DirectorySeparatorChar
        $extractRootFull = [System.IO.Path]::GetFullPath($DestinationPath)
        if (-not $extractRootFull.EndsWith($dirSep)) {
            $extractRootFull += $dirSep
        }
        $zip = [System.IO.Compression.ZipFile]::OpenRead($ZipPath)
        $entries = $zip.Entries
        $totalEntries = [long]$entries.Count
        [long]$doneEntries = 0
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        [long]$lastDrawMs = -200

        foreach ($entry in $entries) {
            $destPath = [System.IO.Path]::GetFullPath((Join-Path $extractRootFull $entry.FullName))
            if (-not $destPath.StartsWith($extractRootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
                throw "Refusing to extract archive entry outside target directory: $($entry.FullName)"
            }
            if ([string]::IsNullOrEmpty($entry.Name) -or $entry.FullName.EndsWith('/') -or $entry.FullName.EndsWith('\')) {
                if (-not (Test-Path $destPath)) {
                    New-Item -ItemType Directory -Path $destPath -Force | Out-Null
                }
            } else {
                $parentDir = [System.IO.Path]::GetDirectoryName($destPath)
                if ($parentDir -and -not (Test-Path $parentDir)) {
                    New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
                }
                [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destPath, $true)
            }
            $doneEntries++
            $elapsedMs = $sw.ElapsedMilliseconds
            if ($script:IsInteractive -and (($elapsedMs - $lastDrawMs) -ge 80)) {
                Write-ProgressBar -Current $doneEntries -Total $totalEntries -UnitMode 'count'
                $lastDrawMs = $elapsedMs
            }
        }
        if ($script:IsInteractive) {
            Write-ProgressBar -Current $totalEntries -Total $totalEntries -UnitMode 'count' -Done
        }
    } catch {
        if ($script:IsInteractive) {
            Clear-InlineStatus
        }
        if ($_.Exception.Message -like 'Refusing to extract*') {
            throw
        }
        Expand-Archive -Path $ZipPath -DestinationPath $DestinationPath -Force
    } finally {
        if ($zip) { $zip.Dispose() }
    }
}

function Find-InstalledRayuDesktopExe {
    param([string]$PreferredPath)

    $candidates = @()
    if ($PreferredPath) { $candidates += $PreferredPath }

    $localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData) }
    if ($localAppData) {
        $candidates += (Join-Path $localAppData 'Programs\RayuCode\RayuCode.exe')
        $candidates += (Join-Path $localAppData 'RayuCode\RayuCode.exe')
    }
    if ($env:ProgramFiles) {
        $candidates += (Join-Path $env:ProgramFiles 'RayuCode\RayuCode.exe')
    }

    foreach ($regRoot in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*')) {
        try {
            $entry = Get-ItemProperty -Path $regRoot -ErrorAction SilentlyContinue |
                Where-Object { ($_.DisplayName -eq 'RayuCode' -or $_.DisplayName -like 'RayuCode *') -and $_.InstallLocation } |
                Select-Object -First 1
            if ($entry -and $entry.InstallLocation) {
                $candidates += (Join-Path $entry.InstallLocation 'RayuCode.exe')
            }
        } catch {
        }
    }

    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            return $candidate
        }
    }
    return $null
}

function Install-RayuDesktopCliShim {
    param([string]$DesktopExePath)

    if (-not $DesktopExePath -or -not (Test-Path -LiteralPath $DesktopExePath -PathType Leaf)) {
        return $null
    }
    try {
        $localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData) }
        if (-not $localAppData) { return $null }
        $binDir = Join-Path $localAppData 'rayu\bin'
        New-Item -ItemType Directory -Path $binDir -Force | Out-Null
        $shimPath = Join-Path $binDir 'rayucode-desktop.cmd'
        $escapedExe = $DesktopExePath.Replace('%', '%%')
        $shimContent = "@echo off`r`nchcp 65001 >nul`r`nstart `"`" `"$escapedExe`" %*`r`n"
        [System.IO.File]::WriteAllText($shimPath, $shimContent, (New-Object System.Text.UTF8Encoding($false)))

        # Read/write HKCU\Environment\Path directly to preserve REG_EXPAND_SZ
        # (e.g. %USERPROFILE% / %LOCALAPPDATA% entries) instead of flattening to REG_SZ.
        $envKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
        try {
            $rawUserPath = if ($envKey) { $envKey.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) } else { [Environment]::GetEnvironmentVariable('Path', 'User') }
            $valueKind = if ($envKey) {
                try { $envKey.GetValueKind('Path') } catch { [Microsoft.Win32.RegistryValueKind]::ExpandString }
            } else {
                [Microsoft.Win32.RegistryValueKind]::ExpandString
            }
            $entries = @()
            if ($rawUserPath) {
                $entries = @($rawUserPath -split ';' | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
            }
            $normalizedBin = $binDir.TrimEnd('\').ToLowerInvariant()
            $alreadyInUserPath = $false
            foreach ($item in $entries) {
                $expandedItem = [Environment]::ExpandEnvironmentVariables($item.Trim()).TrimEnd('\').ToLowerInvariant()
                if ($expandedItem -eq $normalizedBin) {
                    $alreadyInUserPath = $true
                    break
                }
            }
            if (-not $alreadyInUserPath) {
                $newUserPath = if ($entries.Count -gt 0) { ($entries + $binDir) -join ';' } else { $binDir }
                if ($envKey) {
                    $envKey.SetValue('Path', $newUserPath, $valueKind)
                } else {
                    [Environment]::SetEnvironmentVariable('Path', $newUserPath, 'User')
                }
            }
        } finally {
            if ($envKey) { $envKey.Dispose() }
        }
        $sessionEntries = @($env:PATH -split ';' | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
        $inSessionPath = $false
        foreach ($sItem in $sessionEntries) {
            if ($sItem.Trim().TrimEnd('\').ToLowerInvariant() -eq $normalizedBin) {
                $inSessionPath = $true
                break
            }
        }
        if (-not $inSessionPath) {
            $env:PATH = "$binDir;$env:PATH"
        }
        return $shimPath
    } catch {
        return $null
    }
}

function Write-RayuDesktopReadySummary {
    param(
        [string]$InstalledVersion,
        [string]$DesktopExePath,
        [string]$ShimPath,
        [switch]$FromStore
    )

    $verLabel = if ($InstalledVersion) { " $InstalledVersion" } else { '' }
    Write-Host ""
    Write-StepOk "RayuCode Desktop$verLabel is installed and ready!"
    if ($FromStore) {
        Write-StepInfo "Launch Desktop:  Open RayuCode from the Start Menu"
    } elseif ($ShimPath) {
        Write-StepInfo "Launch Desktop:  rayucode-desktop   (or open RayuCode from Start Menu / Desktop)"
    } elseif ($DesktopExePath) {
        Write-StepInfo "Launch Desktop:  `"$DesktopExePath`"   (or open RayuCode from Start Menu / Desktop)"
    } else {
        Write-StepInfo "Launch Desktop:  Open RayuCode from the Start Menu or Desktop shortcut"
    }
    Write-StepInfo "Need the CLI?:   irm https://rayucode.com/install.ps1 | iex"
}

function Install-RayuFromMicrosoftStore {
    param(
        [Parameter(Mandatory = $true)][string]$ProductId,
        [switch]$SilentMode
    )

    $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
    if (-not $winget) {
        $winget = Get-Command winget -ErrorAction SilentlyContinue
    }
    if ($winget) {
        Write-StepInfo "Installing Microsoft-signed RayuCode Desktop via winget (Microsoft Store ID: $ProductId)..."
        $wingetArgs = @('install', '--id', $ProductId, '--source', 'msstore', '--accept-package-agreements', '--accept-source-agreements')
        if ($SilentMode) {
            $wingetArgs += '--silent'
        }
        & $winget.Source @wingetArgs
        if ($LASTEXITCODE -ne 0) {
            throw "winget Microsoft Store install failed with exit code $LASTEXITCODE. You can also install directly from https://apps.microsoft.com/detail/$ProductId"
        }
        Write-RayuDesktopReadySummary -FromStore
        return
    }

    Write-StepInfo "winget is not available; opening Microsoft Store for RayuCode Desktop ($ProductId)..."
    Start-Process "ms-windows-store://pdp/?productid=$ProductId"
    Write-StepInfo "Click Install in the Microsoft Store window, or visit https://apps.microsoft.com/detail/$ProductId"
}

$script:DefaultMsStoreProductId = ''
$ResolvedStoreProductId = if ($StoreProductId) {
    $StoreProductId.Trim()
} elseif ($env:RAYU_MS_STORE_PRODUCT_ID) {
    $env:RAYU_MS_STORE_PRODUCT_ID.Trim()
} else {
    $script:DefaultMsStoreProductId
}

$Repo = if ($env:RAYU_DESKTOP_REPO) { $env:RAYU_DESKTOP_REPO } else { 'Choeng-Rayu/rayucode-app' }
if (-not $Version -and $env:RAYU_DESKTOP_VERSION) {
    $Version = $env:RAYU_DESKTOP_VERSION
}

$TargetArch = Get-TargetArch
if ($Store) {
    Write-Banner -Arch $TargetArch -ModeLabel 'Microsoft Store'
    if (-not $ResolvedStoreProductId) {
        $ErrorActionPreference = $script:PrevErrorActionPreference
        throw "Microsoft Store Product ID is not published yet. Pass -StoreProductId <ID> (or omit -Store to use the GitHub Release installer)."
    }
    try {
        Install-RayuFromMicrosoftStore -ProductId $ResolvedStoreProductId -SilentMode:$Silent
    } finally {
        $ErrorActionPreference = $script:PrevErrorActionPreference
    }
    return
}

$ApiBase = "https://api.github.com/repos/$Repo/releases"
$ModeLabel = if ($DownloadOnly) { 'Download Only' } elseif ($Portable) { 'Portable Archive' } elseif ($Silent) { 'Silent Setup' } else { 'Setup Installer' }
$TotalSteps = if ($DownloadOnly) { 4 } else { 5 }

Write-Banner -Arch $TargetArch -ModeLabel $ModeLabel
Write-Step -Index 1 -Total $TotalSteps -Message "Resolving release version..."

if (-not $Version) {
    if ($Preview) {
        $Version = Resolve-NewestReleaseTag -RepoName $Repo -ApiBaseUrl $ApiBase
    } else {
        $Version = Resolve-LatestStableTag -RepoName $Repo -ApiBaseUrl $ApiBase
        if (-not $Version) {
            $Version = Resolve-NewestReleaseTag -RepoName $Repo -ApiBaseUrl $ApiBase
            if ($Version) {
                Write-StepInfo "No stable release found yet; selecting latest preview build $Version."
            }
        }
    }
}

if (-not $Version) {
    throw "Could not resolve a published RayuCode Desktop release from https://github.com/$Repo/releases."
}

Write-StepOk "Target release: $Version (Windows $TargetArch)"

# Report existing install version when upgrading in place.
try {
    $localAppDataCheck = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData) }
    $existingCandidates = @(
        (Join-Path $localAppDataCheck 'Programs\RayuCode\RayuCode.exe'),
        (Join-Path $localAppDataCheck 'RayuCode\RayuCode.exe')
    )
    if ($env:ProgramFiles) {
        $existingCandidates += (Join-Path $env:ProgramFiles 'RayuCode\RayuCode.exe')
    }
    if ($InstallDir) {
        $existingCandidates = @((Join-Path $InstallDir 'RayuCode.exe')) + $existingCandidates
    }
    $normalizedTargetVer = ($Version -replace '^(desktop-)?v', '').Trim()
    foreach ($cand in $existingCandidates) {
        if ($cand -and (Test-Path -LiteralPath $cand)) {
            $verInfo = (Get-Item -LiteralPath $cand).VersionInfo.ProductVersion
            if ($verInfo) {
                $cleanVer = ($verInfo -split '\+')[0].Trim()
                if ($cleanVer -eq $normalizedTargetVer) {
                    Write-StepInfo "RayuCode Desktop $Version is already installed - reinstalling verified build."
                } else {
                    Write-StepInfo ("Upgrading existing installation: v{0} {1} {2}" -f $cleanVer, $script:ArrowMark, $Version)
                }
                break
            }
        }
    }
} catch {
}

$AssetPattern = if ($Portable) {
    "^RayuCode-.*-win-$TargetArch\.zip$"
} else {
    "^RayuCode-.*-win-$TargetArch-setup\.exe$"
}

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("rayucode-desktop-" + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

    $DestDir = $TempDir
    if ($DownloadOnly) {
        if (-not $DownloadDir) {
            $downloads = Join-Path $env:USERPROFILE 'Downloads'
            $DownloadDir = if (Test-Path $downloads) { $downloads } else { (Get-Location).Path }
        }
        New-Item -ItemType Directory -Path $DownloadDir -Force | Out-Null
        $DestDir = $DownloadDir
    }

    Write-Step -Index 2 -Total $TotalSteps -Message "Fetching release manifest (SHA256SUMS)..."
    $SumsPath = Join-Path $TempDir 'SHA256SUMS'
    $DownloadBase = "https://github.com/$Repo/releases/download/$Version"
    $SumsLoaded = $false
    try {
        Save-WithRetry -Uri "$DownloadBase/SHA256SUMS" -OutFile $SumsPath -Attempts 2
        $SumsLoaded = $true
    } catch {
        $SumsLoaded = $false
    }

    $InstallerName = $null
    $InstallerUrl = $null
    $ExpectedSha = $null
    $SumsMap = @{}

    if ($SumsLoaded -and (Test-Path $SumsPath)) {
        foreach ($line in (Get-Content -Path $SumsPath -Encoding UTF8)) {
            if ($line -match '^\s*([0-9a-fA-F]{64})\s+\*?(.+?)\s*$') {
                $sha = $Matches[1].ToLowerInvariant()
                $entryName = [System.IO.Path]::GetFileName($Matches[2].Trim())
                $SumsMap[$entryName] = $sha
                if (-not $InstallerName -and ($entryName -match $AssetPattern)) {
                    $InstallerName = $entryName
                    $ExpectedSha = $sha
                    $InstallerUrl = "$DownloadBase/$([Uri]::EscapeDataString($entryName))"
                }
            }
        }
    }

    if (-not $InstallerUrl -or -not $ExpectedSha) {
        $Release = Invoke-GitHubJson -Uri "$ApiBase/tags/$Version"
        $Assets = ConvertTo-FlatArray -Value $Release.assets

        if (-not $InstallerName) {
            foreach ($asset in $Assets) {
                if ($null -eq $asset) { continue }
                if ($asset.PSObject.Properties['name'] -and ([string]$asset.name -match $AssetPattern)) {
                    $InstallerName = [string]$asset.name
                    $InstallerUrl = [string]$asset.browser_download_url
                    break
                }
            }
        }

        if (-not $InstallerUrl) {
            throw "Release $Version does not contain an asset matching $AssetPattern."
        }

        if (-not $SumsLoaded) {
            $SumsAsset = $null
            foreach ($asset in $Assets) {
                if ($null -eq $asset) { continue }
                if ($asset.PSObject.Properties['name'] -and ([string]$asset.name -eq 'SHA256SUMS')) {
                    $SumsAsset = $asset
                    break
                }
            }
            if (-not $SumsAsset) {
                throw "Release $Version is missing SHA256SUMS."
            }
            Save-WithRetry -Uri ([string]$SumsAsset.browser_download_url) -OutFile $SumsPath
            $SumsLoaded = $true
            foreach ($line in (Get-Content -Path $SumsPath -Encoding UTF8)) {
                if ($line -match '^\s*([0-9a-fA-F]{64})\s+\*?(.+?)\s*$') {
                    $sha = $Matches[1].ToLowerInvariant()
                    $entryName = [System.IO.Path]::GetFileName($Matches[2].Trim())
                    $SumsMap[$entryName] = $sha
                }
            }
        }

        if ($SumsMap.ContainsKey($InstallerName)) {
            $ExpectedSha = $SumsMap[$InstallerName]
        }
    }

    if (-not $ExpectedSha) {
        throw "SHA256SUMS does not contain a checksum entry for $InstallerName."
    }

    Write-StepOk "Matched package: $InstallerName"

    $InstallerPath = Join-Path $DestDir $InstallerName
    Write-Step -Index 3 -Total $TotalSteps -Message "Downloading $InstallerName..."
    Save-WithRetry -Uri $InstallerUrl -OutFile $InstallerPath -ShowProgress

    Write-Step -Index 4 -Total $TotalSteps -Message "Verifying SHA-256 checksum..."
    $ActualSha = Get-FileSha256WithProgress -FilePath $InstallerPath
    if ($ActualSha -ne $ExpectedSha) {
        Remove-Item -LiteralPath $InstallerPath -Force -ErrorAction SilentlyContinue
        throw "SHA-256 verification failed for $InstallerName (expected $ExpectedSha, got $ActualSha)."
    }

    Write-StepOk "SHA-256 verified ($ActualSha)"
    Unblock-File -LiteralPath $InstallerPath -ErrorAction SilentlyContinue

    if ($DownloadOnly) {
        Write-Host ""
        Write-StepOk "Saved verified package to $InstallerPath"
        return
    }

    if ($Portable) {
        if (-not $InstallDir) {
            $localAppData = if ($env:LOCALAPPDATA) {
                $env:LOCALAPPDATA
            } else {
                [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
            }
            if (-not $localAppData -and $env:USERPROFILE) {
                $localAppData = Join-Path $env:USERPROFILE 'AppData\Local'
            }
            $InstallDir = Join-Path $localAppData 'RayuCode'
        }

        Write-Step -Index 5 -Total $TotalSteps -Message "Extracting portable archive to $InstallDir..."
        $ExtractDir = Join-Path $TempDir 'extract'
        New-Item -ItemType Directory -Path $ExtractDir -Force | Out-Null
        Expand-ZipWithProgress -ZipPath $InstallerPath -DestinationPath $ExtractDir

        $FoundExe = Get-ChildItem -LiteralPath $ExtractDir -Filter 'RayuCode.exe' -File -Recurse | Select-Object -First 1
        if (-not $FoundExe) {
            throw "Extracted archive $InstallerName did not contain RayuCode.exe."
        }
        $SourceDir = $FoundExe.Directory.FullName

        Write-StepInfo "Installing extracted files into $InstallDir..."
        $CleanInstallDir = $InstallDir.TrimEnd('\', '/')
        $StagedInstallDir = "$CleanInstallDir.new.$PID"
        $BackupInstallDir = "$CleanInstallDir.bak.$PID"
        $MovedExisting = $false
        $InstallParent = Split-Path -Parent $CleanInstallDir
        if ($InstallParent -and -not (Test-Path -LiteralPath $InstallParent)) {
            New-Item -ItemType Directory -Path $InstallParent -Force | Out-Null
        }
        if (Test-Path -LiteralPath $StagedInstallDir) {
            Remove-Item -LiteralPath $StagedInstallDir -Recurse -Force
        }
        if (Test-Path -LiteralPath $BackupInstallDir) {
            Remove-Item -LiteralPath $BackupInstallDir -Recurse -Force
        }
        try {
            Copy-Item -LiteralPath $SourceDir -Destination $StagedInstallDir -Recurse -Force
            Get-ChildItem -LiteralPath $StagedInstallDir -Recurse -File | Unblock-File -ErrorAction SilentlyContinue
            if (Test-Path -LiteralPath $CleanInstallDir) {
                $prefix = $CleanInstallDir + '\'
                $running = @(Get-CimInstance Win32_Process -Filter "Name = 'RayuCode.exe' OR Name = 'rayu.exe' OR Name = 'rayucode.exe'" -ErrorAction SilentlyContinue |
                    Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase) })
                foreach ($p in $running) {
                    try { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue } catch {}
                }
                if ($running.Count -gt 0) { Start-Sleep -Milliseconds 400 }
                Move-Item -LiteralPath $CleanInstallDir -Destination $BackupInstallDir -Force
                $MovedExisting = $true
            }
            Move-Item -LiteralPath $StagedInstallDir -Destination $CleanInstallDir -Force
            if (Test-Path -LiteralPath $BackupInstallDir) {
                Remove-Item -LiteralPath $BackupInstallDir -Recurse -Force -ErrorAction SilentlyContinue
            }
        } catch {
            if ($MovedExisting -and (Test-Path -LiteralPath $BackupInstallDir) -and -not (Test-Path -LiteralPath $CleanInstallDir)) {
                try { Move-Item -LiteralPath $BackupInstallDir -Destination $CleanInstallDir -Force } catch {}
            }
            if (Test-Path -LiteralPath $StagedInstallDir) {
                Remove-Item -LiteralPath $StagedInstallDir -Recurse -Force -ErrorAction SilentlyContinue
            }
            throw
        }

        $InstalledExe = Join-Path $InstallDir 'RayuCode.exe'
        try {
            $ProgramsDir = [Environment]::GetFolderPath('Programs')
            if ($ProgramsDir) {
                $ShortcutPath = Join-Path $ProgramsDir 'RayuCode.lnk'
                $Wsh = New-Object -ComObject WScript.Shell
                $Shortcut = $Wsh.CreateShortcut($ShortcutPath)
                $Shortcut.TargetPath = $InstalledExe
                $Shortcut.WorkingDirectory = $InstallDir
                $Shortcut.IconLocation = "$InstalledExe,0"
                $Shortcut.Description = 'RayuCode Desktop'
                $Shortcut.Save()
            }
        } catch {
        }

        $shimPath = Install-RayuDesktopCliShim -DesktopExePath $InstalledExe
        Write-StepInfo "Executable: $InstalledExe"
        Write-RayuDesktopReadySummary -InstalledVersion "$Version (portable, Windows $TargetArch)" -DesktopExePath $InstalledExe -ShimPath $shimPath
        return
    }

    $InstallArgs = @()
    if ($Silent) {
        $InstallArgs += '/S'
    }

    Write-Step -Index 5 -Total $TotalSteps -Message "Installing RayuCode Desktop ($Version)..."
    try {
        if ($InstallArgs.Count -gt 0) {
            $proc = Start-Process -FilePath $InstallerPath -ArgumentList $InstallArgs -PassThru
        } else {
            $proc = Start-Process -FilePath $InstallerPath -PassThru
        }
    } catch {
        $isAppControlBlocked = $false
        $walkEx = $_.Exception
        while ($walkEx) {
            if (($walkEx.PSObject.Properties['NativeErrorCode'] -and [int]$walkEx.NativeErrorCode -eq 4551) -or
                ($walkEx.PSObject.Properties['HResult'] -and [int]$walkEx.HResult -eq -2147020345) -or
                ($walkEx.Message -match '(?i)Application Control policy|0x800711C7|ERROR_SYSTEM_INTEGRITY_POLICY_VIOLATION|\b4551\b')) {
                $isAppControlBlocked = $true
                break
            }
            $walkEx = $walkEx.InnerException
        }
        if ($isAppControlBlocked) {
            if ($ResolvedStoreProductId) {
                Write-StepInfo "Windows Smart App Control blocked '$InstallerName'. Falling back to the Microsoft-signed Store package ($ResolvedStoreProductId)..."
                Install-RayuFromMicrosoftStore -ProductId $ResolvedStoreProductId -SilentMode:$Silent
                return
            }
            throw "Windows Smart App Control (or an enterprise Application Control / WDAC policy) blocked '$InstallerName' because this release installer is not Authenticode-signed yet. Neither Unblock-File nor -Portable can bypass Smart App Control. Options: (1) install the signed release once SignPath / Microsoft Store signing is published; (2) on a personal Windows 11 PC, review Windows Security -> App & browser control -> Smart App Control; or (3) on a managed work PC, ask IT to allow RayuCode."
        }
        throw
    }
    # Cache process handle before WaitForExit so PowerShell 5.1 populates ExitCode reliably.
    try { $null = $proc.Handle } catch {}

    $waitWatch = [System.Diagnostics.Stopwatch]::StartNew()
    $spinIdx = 0
    $waitLabel = if ($Silent) { 'Running silent setup installer' } else { 'Waiting for setup wizard to complete' }
    if (-not $script:IsInteractive) {
        Write-StepInfo "$waitLabel..."
    }
    while (-not $proc.HasExited) {
        if ($script:IsInteractive) {
            $frame = $script:SpinFrames[$spinIdx % $script:SpinFrames.Length]
            $elapsed = Format-Duration -Seconds $waitWatch.Elapsed.TotalSeconds
            Write-InlineStatus -Text ("  [{0}] {1}... ({2})" -f $frame, $waitLabel, $elapsed) -Color 'Cyan'
            $spinIdx++
        }
        Start-Sleep -Milliseconds 180
    }
    $proc.WaitForExit()
    if ($script:IsInteractive) {
        Clear-InlineStatus
    }

    if ($null -ne $proc.ExitCode -and $proc.ExitCode -ne 0) {
        throw "Installer exited with code $($proc.ExitCode)."
    }

    $installedExe = Find-InstalledRayuDesktopExe
    $shimPath = Install-RayuDesktopCliShim -DesktopExePath $installedExe
    Write-RayuDesktopReadySummary -InstalledVersion $Version -DesktopExePath $installedExe -ShimPath $shimPath
} finally {
    $ErrorActionPreference = $script:PrevErrorActionPreference
    if ($TempDir -and (Test-Path -LiteralPath $TempDir)) {
        Remove-Item -LiteralPath $TempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
