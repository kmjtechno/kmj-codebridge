$ErrorActionPreference = "Stop"

# KMJ CodeBridge 1-Click Installer (Windows, zero Admin UAC required)
$InstallDir = Join-Path $env:LOCALAPPDATA "KMJCodeBridge\bin"
$GatewayUrl = if ($env:KMJ_CODEBRIDGE_GATEWAY_URL) { $env:KMJ_CODEBRIDGE_GATEWAY_URL } else { "https://kmjtechno.com" }

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

$WrapperPath = Join-Path $InstallDir "codebridge.cmd"
@"
@echo off
npx --yes github:kmjtechno/kmj-codebridge %*
"@ | Set-Content -Path $WrapperPath -Encoding ASCII

$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not ($UserPath -split ";" | Where-Object { $_ -eq $InstallDir })) {
  [Environment]::SetEnvironmentVariable("Path", "$UserPath;$InstallDir", "User")
}
if (-not ($env:Path -split ";" | Where-Object { $_ -eq $InstallDir })) {
  $env:Path = "$env:Path;$InstallDir"
}

Write-Host "Installed KMJ CodeBridge CLI to $WrapperPath"
Write-Host "Gateway: $GatewayUrl"
Write-Host "Run now: codebridge up"
