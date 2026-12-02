# Install the released Windows installer silently, then start the installed PiLight in the desktop session.
Stop-ScheduledTask -TaskName PiLightTest -EA SilentlyContinue
Get-Process pilight -EA SilentlyContinue | Stop-Process -Force
Start-Sleep 2
# the newest PiLight_X.Y.Z_x64-setup.exe copied to the home folder
$setup = Get-ChildItem "$env:USERPROFILE\PiLight_*_x64-setup.exe" | Sort-Object { [version]($_.Name -replace '^PiLight_|_x64-setup\.exe$') } | Select-Object -Last 1
"installing: $($setup.Name)"
$p = Start-Process $setup.FullName -ArgumentList '/S' -Wait -PassThru
"installer exit code: $($p.ExitCode)"
$exe = Get-ChildItem "$env:LOCALAPPDATA\PiLight", "$env:ProgramFiles\PiLight" -Filter pilight.exe -EA SilentlyContinue | Select-Object -First 1
if (-not $exe) { "installed pilight.exe NOT found"; exit 1 }
"installed at: $($exe.FullName)"
$lnk = Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs" -Recurse -Filter "PiLight*.lnk" -EA SilentlyContinue | Select-Object -First 1
"Start menu shortcut: " + $(if ($lnk) { $lnk.Name } else { "none" })
$un = Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*" -EA SilentlyContinue | Where-Object DisplayName -like "PiLight*" | Select-Object -First 1
"Apps list entry: " + $(if ($un) { "$($un.DisplayName) $($un.DisplayVersion)" } else { "none" })
$a = New-ScheduledTaskAction -Execute $exe.FullName -WorkingDirectory $exe.DirectoryName
$pr = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive
Register-ScheduledTask -TaskName PiLightTest -Action $a -Principal $pr -Force | Out-Null
Start-ScheduledTask -TaskName PiLightTest
Start-Sleep 12
$r = Get-Process pilight -EA SilentlyContinue
if ($r) { "PiLight running from $($r.Path), $([math]::Round($r.WorkingSet64/1MB)) MB" } else { "PiLight is NOT running" }
"WebView2 processes: " + @(Get-Process msedgewebview2 -EA SilentlyContinue).Count
