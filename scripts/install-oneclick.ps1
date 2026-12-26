$ErrorActionPreference = "Stop"

# KMJ CodeBridge 1-Click Installer (Windows, zero Admin UAC required)
$InstallDir = Join-Path $env:LOCALAPPDATA "KMJCodeBridge\bin"
$GatewayUrl = if ($env:KMJ_CODEBRIDGE_GATEWAY_URL) { $env:KMJ_CODEBRIDGE_GATEWAY_URL } else { "https://codebridge.kmjtechno.com" }

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

$WrapperPath = Join-Path $InstallDir "codebridge.cmd"
@"
@echo off
npx --yes @kmjtechno/codebridge %*
"@ | Set-Content -Path $WrapperPath -Encoding ASCII

$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not ($UserPath -split ";" | Where-Object { $_ -eq $InstallDir })) {
  [Environment]::SetEnvironmentVariable("Path", "$UserPath;$InstallDir", "User")
}

Write-Host "Installed KMJ CodeBridge CLI to $WrapperPath"
Write-Host "Gateway: $GatewayUrl"
Write-Host "Open a new terminal and run: codebridge up"
