$exe = "$env:USERPROFILE\PiLight\target\debug\pilight.exe"
Get-Process pilight -EA SilentlyContinue | Stop-Process -Force
$a = New-ScheduledTaskAction -Execute $exe -WorkingDirectory (Split-Path $exe)
$p = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive
Register-ScheduledTask -TaskName PiLightTest -Action $a -Principal $p -Force | Out-Null
Start-ScheduledTask -TaskName PiLightTest
Start-Sleep 15
$pr = Get-Process pilight -EA SilentlyContinue
if ($pr) { "PiLight running: PID $($pr.Id), session $($pr.SessionId), window '$($pr.MainWindowTitle)', memory $([math]::Round($pr.WorkingSet64/1MB)) MB" } else { "PiLight is NOT running" }
"WebView2 processes: " + @(Get-Process msedgewebview2 -EA SilentlyContinue).Count
(Get-ScheduledTaskInfo -TaskName PiLightTest).LastTaskResult
Get-WinEvent -FilterHashtable @{LogName='Application'; Level=2; StartTime=(Get-Date).AddMinutes(-2)} -EA SilentlyContinue | Select-Object -First 3 | ForEach-Object { "ERROR: " + $_.ProviderName + ": " + ($_.Message -split "`n")[0] }
