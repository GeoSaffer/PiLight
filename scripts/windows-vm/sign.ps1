# Signs one file with Microsoft's SignTool (part of the Windows SDK). Tauri calls it for the program, the uninstaller and the installer
# when a release is built with:
#   npx tauri build --bundles nsis --config scripts/windows-vm/signing.conf.json
#
# What to sign with is in %USERPROFILE%\pilight-private\signing.json, never in this repository. One of:
#   { "thumbprint": "...", "timestamp": "http://time.certum.pl" }      a code signing certificate in this user's certificate store
#   { "dlib": "...\\Azure.CodeSigning.Dlib.dll", "metadata": "...\\metadata.json" }      Microsoft Artifact Signing
# "Test": true takes a certificate that Windows doesn't trust, to try this out.
param([Parameter(Mandatory)][string]$File)
$ErrorActionPreference = "Stop"
$where = "$env:USERPROFILE\pilight-private\signing.json"
if (-not (Test-Path $where)) { Write-Error "Nothing to sign with: $where is missing."; exit 1 }
$with = Get-Content $where -Raw | ConvertFrom-Json
$tool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.*\x64\signtool.exe" | Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1
if (-not $tool) { Write-Error "SignTool is missing: install the Windows SDK."; exit 1 }

$how = @("sign", "/fd", "SHA256", "/td", "SHA256", "/d", "PiLight", "/du", "https://pilight.app")
if ($with.thumbprint) { $how += "/sha1", $with.thumbprint } else { $how += "/dlib", $with.dlib, "/dmdf", $with.metadata }
# the time stamp keeps a signature good after its certificate has run out
$stamp = if ($with.timestamp) { $with.timestamp } else { "http://timestamp.acs.microsoft.com" }
$how += "/tr", $stamp, $File
# a time server is sometimes too busy
foreach ($try in 1..3) {
  & $tool.FullName @how
  if ($LASTEXITCODE -eq 0) { break }
  if ($try -eq 3) { exit 1 }
  Start-Sleep 5
}
if (-not $with.test) { & $tool.FullName verify /pa /tw $File; exit $LASTEXITCODE }
