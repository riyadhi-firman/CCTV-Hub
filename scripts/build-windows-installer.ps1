param(
  [string]$ServerUrl = "https://cctv.example.com",
  [string]$Iscc = "${env:ISCC_PATH}"
)
$ErrorActionPreference = "Stop"
& "$PSScriptRoot/build-windows-portable.ps1" -ServerUrl $ServerUrl
$root = Resolve-Path "$PSScriptRoot/.."
$version = (Select-String -Path "$root/flutter_app/pubspec.yaml" -Pattern '^version:\s*(.+)$').Matches.Groups[1].Value.Trim()
if (-not $Iscc) { $Iscc = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe" }
if (-not (Test-Path $Iscc)) { throw "Inno Setup compiler not found. Set ISCC_PATH or install Inno Setup 6." }
$env:CCTV_HUB_VERSION = $version
& $Iscc "$root/installer/CCTV-Hub.iss"
$installer = Get-ChildItem "$root/dist/windows/CCTV-Hub-Setup-*.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
(Get-FileHash $installer.FullName -Algorithm SHA256).Hash.ToLowerInvariant() | Set-Content "$($installer.FullName).sha256"
Write-Host "Created $($installer.FullName)"
