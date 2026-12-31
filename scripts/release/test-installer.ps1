$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:RUNNER_TEMP 'AMDM'
gh release download v26.12.3 -p AMDM.Setup.26.12.3.exe -D $env:RUNNER_TEMP
$old = Join-Path $env:RUNNER_TEMP 'AMDM.Setup.26.12.3.exe'
$new = (Get-Item dist/release/*.exe).FullName
foreach ($exe in @($old, $new)) {
    $install = Start-Process $exe -ArgumentList "/S /D=$dir" -PassThru -Wait
    if ($install.ExitCode -ne 0 -or !(Test-Path "$dir/AMDM.exe")) { throw "Installation failed for $exe" }
}
if (Test-Path "$dir/resources/app.asar") { throw 'Old app still installed' }
if (!(Test-Path "$dir/desktop/nsh/app.json")) { throw 'NSH application missing' }
$app = Start-Process "$dir/AMDM.exe" -PassThru
Start-Sleep -Seconds 6
$hostApp = Get-Process AMDM | Where-Object { $_.Path -eq "$dir\desktop\AMDM.exe" }
if (!$hostApp) { throw 'NSH host did not start' }
$hostApp | Stop-Process
Start-Sleep -Seconds 2
$uninstaller = (Get-Item "$dir/Uninstall*.exe").FullName
Start-Process $uninstaller -ArgumentList '/S' -Wait
if (Test-Path "$dir/desktop/AMDM.exe") { throw 'Uninstall failed' }
