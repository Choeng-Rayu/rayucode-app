<#
.SYNOPSIS
    Install RayuCode Desktop on Windows.
.DESCRIPTION
    Downloads the verified RayuCode Desktop NSIS installer (.exe) from GitHub
    Releases, verifies its SHA-256 checksum against SHA256SUMS, unblocks the
    downloaded executable, and launches the installer.

    One-liner install:
      irm https://rayucode.com/install-desktop.ps1 | iex

    Run with options:
      & ([scriptblock]::Create((irm https://rayucode.com/install-desktop.ps1))) -Preview
.PARAMETER Version
    Install a specific release tag (for example v0.1.0 or v0.1.0-preview.4).
.PARAMETER Preview
    Prefer the newest prerelease / preview build.
.PARAMETER Silent
    Run the NSIS installer unattended (/S).
.PARAMETER DownloadOnly
    Download and verify the installer without running it.
.PARAMETER DownloadDir
    Target directory used with -DownloadOnly (default: Downloads folder).
.PARAMETER Help
    Show this help text.
#>
param(
    [string]$Version,
    [switch]$Preview,
    [switch]$Silent,
    [switch]$DownloadOnly,
    [string]$DownloadDir,
    [switch]$Help
)

$ErrorActionPreference = 'Stop'

if ($Help) {
    Get-Help $MyInvocation.MyCommand.Path -Full 2>$null
    if (-not $?) {
        Write-Host @"
RayuCode Desktop installer (Windows)

  irm https://rayucode.com/install-desktop.ps1 | iex

Options (when run via scriptblock/file):
  -Version <tag>     Install a specific release tag (e.g. v0.1.0 or v0.1.0-preview.4)
  -Preview           Prefer the newest prerelease / preview build
  -Silent            Pass /S to the NSIS setup installer
  -DownloadOnly      Verify and keep the setup .exe without executing it
  -DownloadDir <dir> Target directory for -DownloadOnly
"@
    }
    return
}

if ($PSVersionTable.PSVersion.Major -lt 5) {
    Write-Host "error: PowerShell 5.1 or later is required." -ForegroundColor Red
    exit 1
}

try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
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

function Invoke-GitHubJson {
    param([string]$Uri)
    $headers = @{
        'Accept'     = 'application/vnd.github+json'
        'User-Agent' = 'rayucode-desktop-installer'
    }
    $irmParams = @{
        Uri             = $Uri
        Headers         = $headers
        UseBasicParsing = $true
    }
    return Invoke-RestMethod @irmParams
}

function Save-WithRetry {
    param(
        [string]$Uri,
        [string]$OutFile,
        [int]$Attempts = 3
    )
    $headers = @{ 'User-Agent' = 'rayucode-desktop-installer' }
    for ($i = 1; $i -le $Attempts; $i++) {
        try {
            Invoke-WebRequest -Uri $Uri -OutFile $OutFile -Headers $headers -UseBasicParsing
            return
        } catch {
            if ($i -eq $Attempts) {
                throw
            }
            Write-Host "Download attempt $i/$Attempts failed, retrying..." -ForegroundColor Yellow
            Start-Sleep -Seconds ($i * 2)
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
        $releases = @(Invoke-GitHubJson -Uri "$ApiBase`?per_page=20")
        $picked = $releases | Where-Object { -not $_.draft -and $_.tag_name } | Select-Object -First 1
        if ($picked) {
            $Version = [string]$picked.tag_name
        }
    } else {
        try {
            $latest = Invoke-GitHubJson -Uri "$ApiBase/latest"
            if ($latest -and $latest.tag_name) {
                $Version = [string]$latest.tag_name
            }
        } catch {
            $Version = $null
        }
        if (-not $Version) {
            $releases = @(Invoke-GitHubJson -Uri "$ApiBase`?per_page=20")
            $picked = $releases | Where-Object { -not $_.draft -and $_.tag_name } | Select-Object -First 1
            if ($picked) {
                $Version = [string]$picked.tag_name
                Write-Host "No stable release found yet; installing latest preview build $Version..." -ForegroundColor Cyan
            }
        }
    }
}

if (-not $Version) {
    throw "Could not resolve a published RayuCode Desktop release from https://github.com/$Repo/releases."
}

$Release = Invoke-GitHubJson -Uri "$ApiBase/tags/$Version"
$AssetPattern = "^RayuCode-.*-win-$TargetArch-setup\.exe$"
$InstallerAsset = $Release.assets | Where-Object { $_.name -match $AssetPattern } | Select-Object -First 1
$SumsAsset = $Release.assets | Where-Object { $_.name -eq 'SHA256SUMS' } | Select-Object -First 1

if (-not $InstallerAsset) {
    throw "Release $Version does not contain an asset matching $AssetPattern."
}
if (-not $SumsAsset) {
    throw "Release $Version is missing SHA256SUMS."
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

    $InstallerName = [string]$InstallerAsset.name
    $InstallerPath = Join-Path $DestDir $InstallerName
    $SumsPath = Join-Path $TempDir 'SHA256SUMS'

    Write-Host "Downloading $InstallerName ($Version)..." -ForegroundColor Cyan
    Save-WithRetry -Uri ([string]$InstallerAsset.browser_download_url) -OutFile $InstallerPath
    Save-WithRetry -Uri ([string]$SumsAsset.browser_download_url) -OutFile $SumsPath

    $ExpectedSha = $null
    foreach ($line in (Get-Content -Path $SumsPath -Encoding UTF8)) {
        if ($line -match '^\s*([0-9a-fA-F]{64})\s+\*?(.+?)\s*$') {
            $entryName = [System.IO.Path]::GetFileName($Matches[2].Trim())
            if ($entryName -eq $InstallerName) {
                $ExpectedSha = $Matches[1].ToLowerInvariant()
                break
            }
        }
    }

    if (-not $ExpectedSha) {
        Remove-Item -Path $InstallerPath -Force -ErrorAction SilentlyContinue
        throw "SHA256SUMS does not contain a checksum entry for $InstallerName."
    }

    $ActualSha = (Get-FileHash -Path $InstallerPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($ActualSha -ne $ExpectedSha) {
        Remove-Item -Path $InstallerPath -Force -ErrorAction SilentlyContinue
        throw "SHA-256 verification failed for $InstallerName (expected $ExpectedSha, got $ActualSha)."
    }

    Write-Host "SHA-256 verified ($ActualSha)." -ForegroundColor Green
    Unblock-File -Path $InstallerPath -ErrorAction SilentlyContinue

    if ($DownloadOnly) {
        Write-Host "Saved verified installer to $InstallerPath" -ForegroundColor Green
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
