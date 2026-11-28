<#
.SYNOPSIS
    Install RayuCode Desktop on Windows.
.DESCRIPTION
    Downloads the verified RayuCode Desktop NSIS installer (.exe) from GitHub
    Releases, verifies its SHA-256 checksum against SHA256SUMS, unblocks the
    downloaded executable, and launches the installer.

    PowerShell one-liner:
      irm https://rayucode.com/install-desktop.ps1 | iex

    Command Prompt (cmd.exe) one-liner:
      powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://rayucode.com/install-desktop.ps1 | iex"

    Run with options in PowerShell:
      & ([scriptblock]::Create((irm https://rayucode.com/install-desktop.ps1))) -Preview
.PARAMETER Version
    Install a specific release tag (for example v0.1.0 or v0.1.0-preview.6).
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
    [switch]$Help
)

$ErrorActionPreference = 'Stop'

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
  -Version <tag>     Install a specific release tag (e.g. v0.1.0 or v0.1.0-preview.6)
  -Preview           Prefer the newest prerelease / preview build
  -Portable          Install compiled portable .zip to %LOCALAPPDATA%\RayuCode
  -InstallDir <dir>  Target folder for -Portable (default: %LOCALAPPDATA%\RayuCode)
  -Silent            Pass /S to the NSIS setup installer
  -DownloadOnly      Verify and keep the setup .exe (or -Portable .zip) without running
  -DownloadDir <dir> Target directory for -DownloadOnly
"@
    }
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

function Save-WithRetry {
    param(
        [string]$Uri,
        [string]$OutFile,
        [int]$Attempts = 3
    )
    $headers = @{ 'User-Agent' = 'rayucode-desktop-installer' }
    for ($i = 1; $i -le $Attempts; $i++) {
        $prevProgress = $ProgressPreference
        try {
            $ProgressPreference = 'SilentlyContinue'
            Invoke-WebRequest -Uri $Uri -OutFile $OutFile -Headers $headers -UseBasicParsing
            return
        } catch {
            if ($i -eq $Attempts) {
                throw
            }
            Write-Host "Download attempt $i/$Attempts failed, retrying..." -ForegroundColor Yellow
            Start-Sleep -Seconds ($i * 2)
        } finally {
            $ProgressPreference = $prevProgress
        }
    }
}

$Repo = if ($env:RAYU_DESKTOP_REPO) { $env:RAYU_DESKTOP_REPO } else { 'Choeng-Rayu/rayucode-app' }
if (-not $Version -and $env:RAYU_DESKTOP_VERSION) {
    $Version = $env:RAYU_DESKTOP_VERSION
}

$TargetArch = Get-TargetArch
$ApiBase = "https://api.github.com/repos/$Repo/releases"

if (-not $Version) {
    if ($Preview) {
        $Version = Resolve-NewestReleaseTag -RepoName $Repo -ApiBaseUrl $ApiBase
    } else {
        $Version = Resolve-LatestStableTag -RepoName $Repo -ApiBaseUrl $ApiBase
        if (-not $Version) {
            $Version = Resolve-NewestReleaseTag -RepoName $Repo -ApiBaseUrl $ApiBase
            if ($Version) {
                Write-Host "No stable release found yet; installing latest preview build $Version..." -ForegroundColor Cyan
            }
        }
    }
}

if (-not $Version) {
    throw "Could not resolve a published RayuCode Desktop release from https://github.com/$Repo/releases."
}

# Report existing install version when upgrading in place.
try {
    $localAppDataCheck = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData) }
    $existingCandidates = @(
        (Join-Path $localAppDataCheck 'Programs\RayuCode\RayuCode.exe'),
        (Join-Path $localAppDataCheck 'RayuCode\RayuCode.exe')
    )
    if ($InstallDir) {
        $existingCandidates = @((Join-Path $InstallDir 'RayuCode.exe')) + $existingCandidates
    }
    foreach ($cand in $existingCandidates) {
        if ($cand -and (Test-Path $cand)) {
            $verInfo = (Get-Item $cand).VersionInfo.ProductVersion
            if ($verInfo) {
                $cleanVer = ($verInfo -split '\+')[0].Trim()
                if ($cleanVer -eq $Version.TrimStart('v')) {
                    Write-Host "RayuCode Desktop $Version is already installed — reinstalling verified build..." -ForegroundColor Cyan
                } else {
                    Write-Host "Upgrading RayuCode Desktop (v$cleanVer -> $Version)..." -ForegroundColor Cyan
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

try {
    $DestDir = $TempDir
    if ($DownloadOnly) {
        if (-not $DownloadDir) {
            $downloads = Join-Path $env:USERPROFILE 'Downloads'
            $DownloadDir = if (Test-Path $downloads) { $downloads } else { (Get-Location).Path }
        }
        New-Item -ItemType Directory -Path $DownloadDir -Force | Out-Null
        $DestDir = $DownloadDir
    }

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

    $InstallerPath = Join-Path $DestDir $InstallerName
    Write-Host "Downloading $InstallerName ($Version)..." -ForegroundColor Cyan
    Save-WithRetry -Uri $InstallerUrl -OutFile $InstallerPath

    $ActualSha = (Get-FileHash -Path $InstallerPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($ActualSha -ne $ExpectedSha) {
        Remove-Item -Path $InstallerPath -Force -ErrorAction SilentlyContinue
        throw "SHA-256 verification failed for $InstallerName (expected $ExpectedSha, got $ActualSha)."
    }

    Write-Host "SHA-256 verified ($ActualSha)." -ForegroundColor Green
    Unblock-File -Path $InstallerPath -ErrorAction SilentlyContinue

    if ($DownloadOnly) {
        Write-Host "Saved verified package to $InstallerPath" -ForegroundColor Green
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

        $ExtractDir = Join-Path $TempDir 'extract'
        New-Item -ItemType Directory -Path $ExtractDir -Force | Out-Null
        Write-Host "Extracting portable binary archive to $InstallDir..." -ForegroundColor Cyan
        Expand-Archive -Path $InstallerPath -DestinationPath $ExtractDir -Force

        $FoundExe = Get-ChildItem -Path $ExtractDir -Filter 'RayuCode.exe' -File -Recurse | Select-Object -First 1
        if (-not $FoundExe) {
            throw "Extracted archive $InstallerName did not contain RayuCode.exe."
        }
        $SourceDir = $FoundExe.Directory.FullName

        if (Test-Path $InstallDir) {
            Remove-Item -Path $InstallDir -Recurse -Force
        }
        New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
        Copy-Item -Path (Join-Path $SourceDir '*') -Destination $InstallDir -Recurse -Force
        Get-ChildItem -Path $InstallDir -Recurse -File | Unblock-File -ErrorAction SilentlyContinue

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

        Write-Host "Installed RayuCode Desktop portable ($Version, $TargetArch) -> $InstalledExe" -ForegroundColor Green
        return
    }

    $InstallArgs = @()
    if ($Silent) {
        $InstallArgs += '/S'
    }

    Write-Host "Launching RayuCode Desktop setup ($Version, $TargetArch)..." -ForegroundColor Cyan
    if ($InstallArgs.Count -gt 0) {
        $proc = Start-Process -FilePath $InstallerPath -ArgumentList $InstallArgs -Wait -PassThru
    } else {
        $proc = Start-Process -FilePath $InstallerPath -Wait -PassThru
    }

    if ($proc.ExitCode -ne 0) {
        throw "Installer exited with code $($proc.ExitCode)."
    }

    Write-Host "RayuCode Desktop setup completed ($Version)." -ForegroundColor Green
} finally {
    if (Test-Path $TempDir) {
        Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
