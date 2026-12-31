$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:RUNNER_TEMP 'AMDM'
gh release download v26.12.3 -p AMDM.Setup.26.12.3.exe -D $env:RUNNER_TEMP
$old = Join-Path $env:RUNNER_TEMP 'AMDM.Setup.26.12.3.exe'
$new = (Get-Item dist/release/*.exe).FullName
$checksum = gh release view v26.12.3 --json assets --jq '.assets[] | select(.name=="AMDM.Setup.26.12.3.exe") | .digest'
if ("sha256:$((Get-FileHash $old).Hash)" -ne $checksum) { throw 'Unexpected installer digest' }
foreach ($exe in @($old, $new)) {
    $install = Start-Process $exe -ArgumentList "/S /D=$dir" -PassThru -Wait
    if ($install.ExitCode -ne 0 -or !(Test-Path "$dir/AMDM.exe")) { throw "Installation failed for $exe" }
}
if (Test-Path "$dir/resources/app.asar") { throw 'Old app still installed' }
if (!(Test-Path "$dir/desktop/nsh/app.json")) { throw 'NSH application missing' }
$profileDir = Join-Path $env:APPDATA 'amdm'
New-Item -ItemType Directory -Path $profileDir -Force | Out-Null
'{"version":1,"settings":{"theme":"dark"}}' | Set-Content "$profileDir/settings.json" -Encoding utf8NoBOM
'{"version":1,"connections":[{"id":"fixture","name":"Upgrade","encPassword":"plain:dGVzdA=="}]}' | Set-Content "$profileDir/connections.json" -Encoding utf8NoBOM
$app = Start-Process "$dir/AMDM.exe" -PassThru
Start-Sleep -Seconds 12
$converted = Get-Content "$env:APPDATA/AMDM Preview/connections.json" -Raw | ConvertFrom-Json
if (!$converted.connections[0].encPassword -or $converted.connections[0].encPassword.StartsWith('plain:')) { throw 'Credential conversion failed' }
if (!(Test-Path "$env:APPDATA/AMDM Preview/settings.json")) { throw 'Settings migration failed' }
$hostApp = Get-Process AMDM | Where-Object { $_.Path -eq "$dir\desktop\AMDM.exe" }
if (!$hostApp) { throw 'NSH host did not start' }
$hostApp | Stop-Process
Start-Sleep -Seconds 2
$uninstaller = (Get-Item "$dir/Uninstall*.exe").FullName
Start-Process $uninstaller -ArgumentList '/S' -Wait
if (Test-Path "$dir/desktop/AMDM.exe") { throw 'Uninstall failed' }
