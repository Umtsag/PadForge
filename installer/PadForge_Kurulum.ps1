#Requires -Version 5.1
<#
.SYNOPSIS
    PadForge Tek Tıkla Windows 10/11 Kurulum & Sürücü Hazırlama Betiği.
.DESCRIPTION
    - ViGEmBus (sanal Xbox 360 sürücüsü) durumunu denetler, eksikse otomatik kurar.
    - HidHide (çift girdi önleyici sürücü) durumunu denetler, eksikse otomatik kurar.
    - Microsoft WebView2 Runtime durumunu denetler, eksikse otomatik kurar.
    - PadForge uygulamasını kurar (NSIS kurulum paketi veya taşınabilir padforge.exe),
      Başlat Menüsü / Masaüstü kısayollarını oluşturur ve HidHide beyaz listesini hazırlar.
.PARAMETER CheckOnly
    Yalnızca sistem ve sürücü durumunu denetler, hiçbir değişiklik yapmaz.
.PARAMETER SkipAppInstall
    Yalnızca sürücüleri (ViGEmBus, HidHide, WebView2) kurar/doğrular.
.PARAMETER NoPause
    İşlem bitiminde tuşa basılmasını beklemez.
#>
[CmdletBinding()]
param(
    [switch]$CheckOnly,
    [switch]$SkipAppInstall,
    [switch]$NoPause
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Write-Header($text) {
    Write-Host ""
    Write-Host "============================================================" -ForegroundColor DarkCyan
    Write-Host "  $text" -ForegroundColor Cyan
    Write-Host "============================================================" -ForegroundColor DarkCyan
}

function Write-Step($step, $total, $text) {
    Write-Host ""
    Write-Host "[$step/$total] $text" -ForegroundColor White
}

function Write-Ok($text)   { Write-Host "  [TAMAM] $text" -ForegroundColor Green }
function Write-Warn($text) { Write-Host "  [UYARI] $text" -ForegroundColor Yellow }
function Write-Err($text)  { Write-Host "  [HATA]  $text" -ForegroundColor Red }
function Write-Info($text) { Write-Host "  [BILGI] $text" -ForegroundColor Gray }

function Test-IsAdmin {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Test-ViGEmBusInstalled {
    if (Test-Path "HKLM:\SYSTEM\CurrentControlSet\Services\ViGEmBus") { return $true }
    if (Test-Path "$env:SystemRoot\System32\drivers\ViGEmBus.sys") { return $true }
    return $false
}

function Get-HidHideCliPath {
    $candidates = @(
        "$env:ProgramFiles\Nefarius Software Solutions\HidHide\x64\HidHideCLI.exe",
        "$env:ProgramFiles\Nefarius Software Solutions\HidHide\HidHideCLI.exe",
        "${env:ProgramFiles(x86)}\Nefarius Software Solutions\HidHide\x64\HidHideCLI.exe"
    )
    foreach ($p in $candidates) {
        if (Test-Path $p) { return $p }
    }
    return $null
}

function Test-HidHideInstalled {
    if (Get-HidHideCliPath) { return $true }
    if (Test-Path "HKLM:\SYSTEM\CurrentControlSet\Services\HidHide") { return $true }
    return $false
}

function Test-WebView2Installed {
    $guid = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
    $paths = @(
        "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$guid",
        "HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$guid",
        "HKCU:\Software\Microsoft\EdgeUpdate\Clients\$guid"
    )
    foreach ($p in $paths) {
        if (Test-Path $p) {
            $pv = (Get-ItemProperty -Path $p -Name "pv" -ErrorAction SilentlyContinue).pv
            if ($pv -and $pv -ne "0.0.0.0") { return $pv }
        }
    }
    return $null
}

function Install-ViaWinget($packageId, $displayName) {
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if (-not $winget) { return $false }

    Write-Info "$displayName winget üzerinden kuruluyor..."
    $args = @(
        "install", "--id", $packageId, "--exact", "--silent",
        "--accept-package-agreements", "--accept-source-agreements",
        "--disable-interactivity"
    )
    $proc = Start-Process -FilePath $winget.Source -ArgumentList $args -Wait -PassThru -NoNewWindow
    return ($proc.ExitCode -eq 0 -or $proc.ExitCode -eq -1978335189)
}

function Install-FromGitHubRelease($repo, $assetPattern, $silentArgs, $displayName) {
    Write-Info "$displayName GitHub üzerinden indiriliyor ($repo)..."
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $apiUrl = "https://api.github.com/repos/$repo/releases/latest"
    $release = Invoke-RestMethod -Uri $apiUrl -Headers @{ "User-Agent" = "PadForge-Installer" }
    $asset = $release.assets | Where-Object { $_.name -like $assetPattern } | Select-Object -First 1
    if (-not $asset) {
        throw "$displayName için uygun kurulum dosyası bulunamadı ($assetPattern)."
    }
    $dest = Join-Path $env:TEMP $asset.name
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $dest -UseBasicParsing
    Write-Info "Kuruluyor: $($asset.name)..."
    $proc = Start-Process -FilePath $dest -ArgumentList $silentArgs -Wait -PassThru
    if ($proc.ExitCode -ne 0 -and $proc.ExitCode -ne 3010) {
        throw "$displayName kurulumu başarısız oldu (Kod: $($proc.ExitCode))."
    }
    return ($proc.ExitCode -eq 3010)
}

function New-Shortcut($lnkPath, $targetPath, $workingDir, $description) {
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($lnkPath)
    $shortcut.TargetPath = $targetPath
    $shortcut.WorkingDirectory = $workingDir
    $shortcut.Description = $description
    $shortcut.IconLocation = "$targetPath,0"
    $shortcut.Save()
}

# ============================================================================
# Main Flow
# ============================================================================

Write-Header "PadForge - Kurulum ve Sürücü Hazırlama Sihirbazı"

if ([Environment]::OSVersion.Version.Major -lt 10) {
    Write-Err "PadForge için Windows 10 veya Windows 11 (64-bit) gereklidir."
    exit 1
}

$hasViGEm = Test-ViGEmBusInstalled
$hasHidHide = Test-HidHideInstalled
$wv2Version = Test-WebView2Installed
$rebootRequired = $false

Write-Step 1 5 "Sistem ve sürücü durumu denetleniyor..."
if ($hasViGEm)   { Write-Ok   "ViGEmBus sürücüsü kurulu." }      else { Write-Warn "ViGEmBus sürücüsü eksik (kurulacak)." }
if ($hasHidHide) { Write-Ok   "HidHide sürücüsü kurulu." }       else { Write-Warn "HidHide sürücüsü eksik (kurulacak)." }
if ($wv2Version) { Write-Ok   "WebView2 Runtime kurulu (v$wv2Version)." } else { Write-Warn "WebView2 Runtime eksik (kurulacak)." }

if ($CheckOnly) {
    Write-Host ""
    Write-Ok "Denetim tamamlandı (-CheckOnly)."
    exit 0
}

# Only request UAC elevation if kernel drivers need installation
if ((-not $hasViGEm -or -not $hasHidHide) -and -not (Test-IsAdmin)) {
    Write-Warn "Eksik sürücüleri kurmak için Yönetici izni gerekiyor. UAC penceresi açılıyor..."
    $relaunchArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$PSCommandPath`"")
    if ($SkipAppInstall) { $relaunchArgs += "-SkipAppInstall" }
    if ($NoPause) { $relaunchArgs += "-NoPause" }
    Start-Process -FilePath "powershell.exe" -ArgumentList $relaunchArgs -Verb RunAs -Wait
    exit $LASTEXITCODE
}

Write-Step 2 5 "ViGEmBus (Sanal Xbox 360 Sürücüsü) hazırlanıyor..."
if (-not $hasViGEm) {
    $ok = Install-ViaWinget "Nefarius.ViGEmBus" "ViGEmBus"
    if (-not $ok) {
        $needReboot = Install-FromGitHubRelease "nefarius/ViGEmBus" "*Setup_x64.exe" "/qn /norestart" "ViGEmBus"
        if ($needReboot) { $rebootRequired = $true }
    }
    if (Test-ViGEmBusInstalled) {
        Write-Ok "ViGEmBus başarıyla kuruldu."
    } else {
        Write-Err "ViGEmBus kurulumu doğrulanamadı. Lütfen https://github.com/nefarius/ViGEmBus/releases adresinden manuel kurun."
        exit 2
    }
} else {
    Write-Ok "ViGEmBus zaten hazır, atlanıyor."
}

Write-Step 3 5 "HidHide (Çift Girdi Koruma Sürücüsü) hazırlanıyor..."
if (-not $hasHidHide) {
    $ok = Install-ViaWinget "Nefarius.HidHide" "HidHide"
    if (-not $ok) {
        $needReboot = Install-FromGitHubRelease "nefarius/HidHide" "*HidHide*.exe" "/qn /norestart" "HidHide"
        if ($needReboot) { $rebootRequired = $true }
    }
    if (Test-HidHideInstalled) {
        Write-Ok "HidHide başarıyla kuruldu."
        $rebootRequired = $true
    } else {
        Write-Warn "HidHide otomatik kurulamadı. Uygulama yine de çalışır ancak oyunlarda çift girdi önleme için HidHide önerilir."
    }
} else {
    Write-Ok "HidHide zaten hazır, atlanıyor."
}

Write-Step 4 5 "WebView2 Runtime denetleniyor..."
if (-not $wv2Version) {
    $ok = Install-ViaWinget "Microsoft.EdgeWebView2Runtime" "WebView2 Runtime"
    if (-not $ok) {
        Write-Info "WebView2 Evergreen kurucusu indiriliyor..."
        $wv2Installer = Join-Path $env:TEMP "MicrosoftEdgeWebview2Setup.exe"
        Invoke-WebRequest -Uri "https://go.microsoft.com/fwlink/p/?LinkId=2124703" -OutFile $wv2Installer -UseBasicParsing
        Start-Process -FilePath $wv2Installer -ArgumentList "/silent /install" -Wait
    }
    Write-Ok "WebView2 Runtime hazır."
} else {
    Write-Ok "WebView2 Runtime v$wv2Version hazır."
}

Write-Step 5 5 "PadForge uygulaması kuruluyor..."
if ($SkipAppInstall) {
    Write-Info "Uygulama kurulumu -SkipAppInstall ile atlandı."
} else {
    $scriptDir = Split-Path -Parent $PSCommandPath
    $projectRoot = Split-Path -Parent $scriptDir

    # Search for NSIS installer first, then compiled release executable
    $nsisCandidates = @(
        (Join-Path $scriptDir "PadForge*_x64-setup.exe"),
        (Join-Path $projectRoot "src-tauri\target\release\bundle\nsis\PadForge*_x64-setup.exe"),
        (Join-Path $projectRoot "src-tauri\target\x86_64-pc-windows-gnu\release\bundle\nsis\PadForge*_x64-setup.exe")
    )
    $nsisInstaller = $null
    foreach ($pattern in $nsisCandidates) {
        $found = Get-Item -Path $pattern -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($found) { $nsisInstaller = $found.FullName; break }
    }

    $exeCandidates = @(
        (Join-Path $scriptDir "PadForge.exe"),
        (Join-Path $scriptDir "padforge.exe"),
        (Join-Path $projectRoot "src-tauri\target\release\padforge.exe"),
        (Join-Path $projectRoot "src-tauri\target\x86_64-pc-windows-gnu\release\padforge.exe")
    )
    $exeSource = $null
    foreach ($p in $exeCandidates) {
        if (Test-Path $p) { $exeSource = $p; break }
    }

    $installedExe = $null

    if ($nsisInstaller) {
        Write-Info "NSIS kurulum paketi bulundu: $nsisInstaller"
        Start-Process -FilePath $nsisInstaller -Wait
        $candidateInstalled = Join-Path $env:LOCALAPPDATA "PadForge\PadForge.exe"
        if (Test-Path $candidateInstalled) { $installedExe = $candidateInstalled }
        Write-Ok "PadForge kurulum sihirbazı tamamlandı."
    } elseif ($exeSource) {
        $installDir = Join-Path $env:LOCALAPPDATA "PadForge"
        New-Item -ItemType Directory -Force -Path $installDir | Out-Null
        $installedExe = Join-Path $installDir "PadForge.exe"
        Copy-Item -Path $exeSource -Destination $installedExe -Force

        # Copy WebView2Loader.dll if shipped alongside exe
        $loaderDll = Join-Path (Split-Path -Parent $exeSource) "WebView2Loader.dll"
        if (Test-Path $loaderDll) {
            Copy-Item -Path $loaderDll -Destination (Join-Path $installDir "WebView2Loader.dll") -Force
        }

        $startMenuDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
        New-Shortcut (Join-Path $startMenuDir "PadForge.lnk") $installedExe $installDir "PadForge — Akıllı Gamepad ve Makro Stüdyosu"
        $desktopDir = [Environment]::GetFolderPath("Desktop")
        if ($desktopDir -and (Test-Path $desktopDir)) {
            New-Shortcut (Join-Path $desktopDir "PadForge.lnk") $installedExe $installDir "PadForge — Akıllı Gamepad ve Makro Stüdyosu"
        }
        Write-Ok "PadForge şuraya kuruldu: $installedExe"
        Write-Ok "Başlat Menüsü ve Masaüstü kısayolları oluşturuldu."
    } else {
        Write-Warn "Derlenmiş PadForge.exe veya NSIS paketi bulunamadı (yalnızca sürücüler hazırlandı)."
        Write-Info "Uygulamayı derlemek için proje klasöründe 'npm run tauri build' çalıştırabilirsiniz."
    }

    # Pre-register PadForge.exe in HidHide whitelist so first toggle is seamless
    $hidHideCli = Get-HidHideCliPath
    if ($hidHideCli -and $installedExe -and (Test-Path $installedExe)) {
        try {
            & $hidHideCli --app-reg $installedExe 2>$null | Out-Null
            Write-Ok "PadForge.exe HidHide beyaz listesine eklendi."
        } catch {
            Write-Warn "HidHide beyaz listesi uygulama ilk açıldığında otomatik güncellenecek."
        }
    }
}

Write-Header "Kurulum Tamamlandı!"
Write-Ok "PadForge kullanıma hazır."
if ($rebootRequired) {
    Write-Warn "HidHide sürücüsü ilk kez kurulduğu için çift girdi korumasının tam devreye girmesi adına bilgisayarınızı bir kez yeniden başlatmanız önerilir."
}

if (-not $NoPause) {
    Write-Host ""
    Read-Host "Çıkmak için Enter tuşuna basın"
}
exit 0
