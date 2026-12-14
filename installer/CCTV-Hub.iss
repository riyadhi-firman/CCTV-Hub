#define AppName "CCTV Hub"
#define AppPublisher "CCTV Hub"
#define AppExeName "CCTV-Hub.exe"
#define AppVersion GetEnv("CCTV_HUB_VERSION")

[Setup]
AppId={{8E3D04F5-0E3E-4D16-9E5A-CCTVHUB2026}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher={#AppPublisher}
DefaultDirName={autopf}\CCTV Hub
DefaultGroupName=CCTV Hub
OutputDir=..\dist\windows
OutputBaseFilename=CCTV-Hub-Setup-{#AppVersion}
Compression=lzma
SolidCompression=yes
ArchitecturesInstallIn64BitMode=x64
UninstallDisplayIcon={app}\{#AppExeName}

[Files]
Source: "..\flutter_app\build\windows\x64\runner\Release\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{autoprograms}\CCTV Hub"; Filename: "{app}\{#AppExeName}"
Name: "{autodesktop}\CCTV Hub"; Filename: "{app}\{#AppExeName}"

[Run]
Filename: "{app}\{#AppExeName}"; Description: "Launch CCTV Hub"; Flags: nowait postinstall skipifsilent
