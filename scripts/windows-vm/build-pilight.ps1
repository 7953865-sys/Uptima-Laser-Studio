# Stop PiLight (it locks its own .exe), then rebuild the debug app.
Stop-ScheduledTask -TaskName PiLightTest -EA SilentlyContinue
Get-Process pilight -EA SilentlyContinue | Stop-Process -Force
Start-Sleep 3
$env:Path = "$env:Path;C:\Program Files\Git\cmd;C:\Program Files\nodejs;$env:USERPROFILE\.cargo\bin"
Set-Location "$env:USERPROFILE\PiLight"
cmd /c "npx tauri build --debug --no-bundle 2>&1" | Select-String -Pattern "Finished|rror" | Select-Object -Last 3
