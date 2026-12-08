<#
.SYNOPSIS
  Installs Grafana Alloy as a Windows service using a generated client config.alloy.
.USAGE
  Run as Administrator:
  .\install-windows.ps1 -ConfigPath .\config.alloy
#>
param(
  [Parameter(Mandatory=$true)]
  [string]$ConfigPath
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $ConfigPath)) {
  throw "Config file not found: $ConfigPath"
}

$InstallerUrl = "https://github.com/grafana/alloy/releases/latest/download/alloy-installer-windows-amd64.exe"
$TempInstaller = "$env:TEMP\alloy-installer-windows-amd64.exe"
$TargetConfig = "C:\Program Files\GrafanaLabs\Alloy\config.alloy"

Write-Host "Downloading Grafana Alloy Windows installer..."
Invoke-WebRequest -Uri $InstallerUrl -OutFile $TempInstaller

Write-Host "Installing Grafana Alloy silently..."
Start-Process -FilePath $TempInstaller -ArgumentList "/S" -Wait

Write-Host "Copying client config to $TargetConfig..."
# Note: On Windows, replace prometheus.exporter.unix with prometheus.exporter.windows in config.alloy
$ConfigContent = Get-Content $ConfigPath -Raw
$ConfigContent = $ConfigContent -replace 'prometheus\.exporter\.unix "host" \{[\s\S]*?\}', 'prometheus.exporter.windows "host" {}'
$ConfigContent = $ConfigContent -replace 'prometheus\.exporter\.unix\.host\.targets', 'prometheus.exporter.windows.host.targets'
Set-Content -Path $TargetConfig -Value $ConfigContent -Encoding UTF8

Write-Host "Restarting Alloy service..."
Restart-Service -Name "Alloy"
Get-Service -Name "Alloy"
Write-Host "Done! Grafana Alloy is running on Windows."
