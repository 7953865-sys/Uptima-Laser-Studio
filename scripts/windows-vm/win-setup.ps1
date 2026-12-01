# Installs PiLight's build tools on a Windows test VM from the makers' official downloads.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$dl = "$env:USERPROFILE\Downloads\pilight-setup"
New-Item -ItemType Directory -Force $dl | Out-Null

function Get($url, $file) {
  $out = Join-Path $dl $file
  Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $out
  "{0}  {1:N1} MB  from {2}" -f $file, ((Get-Item $out).Length / 1MB), $url | Write-Host
  return $out
}

$have = { param($exe) [bool](Get-Command $exe -EA SilentlyContinue) -or (Test-Path $exe) }
# Git for Windows (latest release on GitHub)
if (-not (Test-Path "$env:ProgramFiles\Git\cmd\git.exe")) {
$rel = Invoke-RestMethod -UseBasicParsing https://api.github.com/repos/git-for-windows/git/releases/latest
$asset = $rel.assets | Where-Object { $_.name -match '^Git-[\d.]+-64-bit\.exe$' } | Select-Object -First 1
$git = Get $asset.browser_download_url $asset.name
Start-Process $git -ArgumentList '/VERYSILENT', '/NORESTART', '/SP-' -Wait
Write-Output "Git installed"
}

# Node.js LTS (newest LTS in nodejs.org's release index)
if (-not (Test-Path "$env:ProgramFiles\nodejs\node.exe")) {
$index = Invoke-RestMethod -UseBasicParsing https://nodejs.org/dist/index.json
$lts = (@($index) | ForEach-Object { $_ } | Where-Object { $_.lts } | Select-Object -First 1).version
$node = Get "https://nodejs.org/dist/$lts/node-$lts-x64.msi" "node-$lts-x64.msi"
Start-Process msiexec.exe -ArgumentList '/i', "`"$node`"", '/qn', '/norestart' -Wait
Write-Output "Node $lts installed"
}

# Microsoft C++ build tools (needed by Rust on Windows)
$vs = Get 'https://aka.ms/vs/17/release/vs_BuildTools.exe' 'vs_BuildTools.exe'
$p = Start-Process $vs -ArgumentList '--quiet', '--wait', '--norestart', '--nocache', '--add', 'Microsoft.VisualStudio.Workload.VCTools', '--includeRecommended' -Wait -PassThru
Write-Output "C++ build tools installed (exit $($p.ExitCode); 3010 means a restart is wanted)"

# Rust (rustup, stable, MSVC toolchain)
$rustup = Get 'https://win.rustup.rs/x86_64' 'rustup-init.exe'
& $rustup -y --default-toolchain stable --profile minimal 2>&1 | Select-Object -Last 2
Write-Output "Rust installed"
