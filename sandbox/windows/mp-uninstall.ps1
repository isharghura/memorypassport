<#
.SYNOPSIS
  Removes everything mp-setup.ps1 created, using its manifest. Needs admin.

.DESCRIPTION
  Removes: the three 'MemoryPassport' firewall rules, the MemPassportAgent user and its
  profile folder, the logon-screen hiding value, and the stored credential.
  Keeps by default: C:\MemoryPassport\workspace (agent output you may want) and the logs.
  Each item is re-checked before removal (rule name prefix, user SID + description marker).

.PARAMETER RemoveWorkspace
  Also delete C:\MemoryPassport (only if setup created it).

.PARAMETER Purge
  Also delete the state folder with logs and the firewall backup.
#>
[CmdletBinding()]
param([switch]$RemoveWorkspace, [switch]$Purge)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'mp-common.ps1')

if (-not (Test-MPAdmin)) { throw 'Run this from an elevated PowerShell (Run as administrator).' }

$manifest = Read-MPManifest
if ($null -eq $manifest) { Write-Host "No manifest at $($MP.ManifestFile): nothing to uninstall."; exit 0 }

Start-MPLog 'uninstall'
Remove-MPInstall -Manifest $manifest -RemoveWorkspace:$RemoveWorkspace
Move-Item $MP.ManifestFile ($MP.ManifestFile + '.uninstalled-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))

$left = @()
if (Get-LocalUser -Name $MP.AgentUser -ErrorAction SilentlyContinue) { $left += "user $($MP.AgentUser)" }
$rules = @(Get-NetFirewallRule -Group $MP.FirewallGroup -ErrorAction SilentlyContinue)
if ($rules.Count -gt 0) { $left += "$($rules.Count) firewall rule(s) in group $($MP.FirewallGroup)" }
if ($left.Count -gt 0) { Write-MPLog ("Still present: " + ($left -join '; ')) 'WARN' } else { Write-MPLog 'UNINSTALL OK: nothing left except what you chose to keep' }

if ($Purge -and $manifest.stateDirCreated) {
    $script:MPLogFile = $null
    Remove-Item -Path $MP.StateDir -Recurse -Force
    Write-Host "Removed $($MP.StateDir)"
}
