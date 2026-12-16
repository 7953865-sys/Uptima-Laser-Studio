# PiLight Recorder on Windows: build its installer, install it silently and start it in the desktop session.
Stop-ScheduledTask -TaskName PiLightRecorderTest -EA SilentlyContinue
Get-Process pilight-recorder -EA SilentlyContinue | Stop-Process -Force
Start-Sleep 2
$env:Path = "$env:Path;C:\Program Files\Git\cmd;C:\Program Files\nodejs;$env:USERPROFILE\.cargo\bin"
Set-Location "$env:USERPROFILE\PiLight"
$out = "target\release\bundle\nsis"
# an old installer must not pass for this build's
Remove-Item "$out\PiLight Recorder_*_x64-setup.exe" -EA SilentlyContinue
cmd /c "npm run recorder-win 2>&1" | Select-String -Pattern "Finished|rror" | Select-Object -Last 5
$setup = Get-ChildItem "$out\PiLight Recorder_*_x64-setup.exe" -EA SilentlyContinue | Select-Object -First 1
if (-not $setup) { "the installer was NOT built"; exit 1 }
"built: $($setup.FullName), $([math]::Round($setup.Length/1MB, 1)) MB"
$p = Start-Process $setup.FullName -ArgumentList '/S' -Wait -PassThru
"installer exit code: $($p.ExitCode)"
$exe = Get-Item "$env:LOCALAPPDATA\PiLight Recorder\pilight-recorder.exe" -EA SilentlyContinue
if (-not $exe) { "installed pilight-recorder.exe NOT found"; exit 1 }
"installed at: $($exe.FullName)"
$a = New-ScheduledTaskAction -Execute $exe.FullName -WorkingDirectory $exe.DirectoryName
$pr = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive
Register-ScheduledTask -TaskName PiLightRecorderTest -Action $a -Principal $pr -Force | Out-Null
Start-ScheduledTask -TaskName PiLightRecorderTest
Start-Sleep 12
$r = Get-Process pilight-recorder -EA SilentlyContinue
if ($r) { "PiLight Recorder running, window '$($r.MainWindowTitle)', $([math]::Round($r.WorkingSet64/1MB)) MB" } else { "PiLight Recorder is NOT running" }
