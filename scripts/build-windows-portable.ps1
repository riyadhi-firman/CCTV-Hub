param(
  [string]$ServerUrl = "https://cctv.example.com",
  [string]$OutputDir = "$(Resolve-Path "$PSScriptRoot/../dist/windows" -ErrorAction SilentlyContinue)"
)
$ErrorActionPreference = "Stop"
$root = Resolve-Path "$PSScriptRoot/../flutter_app"
if (-not $OutputDir) { $OutputDir = Join-Path (Split-Path $root) "dist/windows" }

Push-Location $root
try {
  flutter pub get
  flutter build windows --release --dart-define="CCTV_HUB_SERVER_URL=$ServerUrl"
  $release = Join-Path $root "build/windows/x64/runner/Release"
  if (-not (Test-Path $release)) { throw "Flutter Windows release output missing: $release" }
  New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
  $version = (Select-String -Path pubspec.yaml -Pattern '^version:\s*(.+)$').Matches.Groups[1].Value.Trim()
  $zip = Join-Path $OutputDir "CCTV-Hub-windows-$version.zip"
  if (Test-Path $zip) { Remove-Item $zip -Force }
  Compress-Archive -Path "$release/*" -DestinationPath $zip
  $hash = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
  @{ version = ($version -split '\+')[0]; build = [int](($version -split '\+')[-1]); file = (Split-Path $zip -Leaf); sha256 = $hash } | ConvertTo-Json | Set-Content (Join-Path $OutputDir "windows-release.json")
  Write-Host "Created $zip"
} finally { Pop-Location }
