param(
  [string]$ServerUrl = "https://cctv.example.com",
  [string]$PublicDownloads = "$(Resolve-Path "$PSScriptRoot/../public/downloads")"
)
$ErrorActionPreference = "Stop"
& "$PSScriptRoot/build-windows-installer.ps1" -ServerUrl $ServerUrl
$root = Resolve-Path "$PSScriptRoot/.."
$dist = Join-Path $root "dist/windows"
$zip = Get-ChildItem "$dist/CCTV-Hub-windows-*.zip" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
$exe = Get-ChildItem "$dist/CCTV-Hub-Setup-*.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
Copy-Item $zip.FullName (Join-Path $PublicDownloads "CCTV-Hub-windows.zip") -Force
Copy-Item $exe.FullName (Join-Path $PublicDownloads "CCTV-Hub-Setup.exe") -Force
$version = (Select-String -Path "$root/flutter_app/pubspec.yaml" -Pattern '^version:\s*(.+)$').Matches.Groups[1].Value.Trim()
$parts = $version -split '\+'
$meta = Get-Content (Join-Path $PublicDownloads "version.json") | ConvertFrom-Json
$meta.version = $parts[0]
$meta.build = [int]$parts[1]
$meta.windows_installer_url = "/downloads/CCTV-Hub-Setup.exe"
$meta.windows_portable_url = "/downloads/CCTV-Hub-windows.zip"
$meta.windows_sha256 = (Get-FileHash (Join-Path $PublicDownloads "CCTV-Hub-Setup.exe") -Algorithm SHA256).Hash.ToLowerInvariant()
$meta | ConvertTo-Json | Set-Content (Join-Path $PublicDownloads "version.json")
Write-Host "Published Windows artifacts to $PublicDownloads"
