<#
.SYNOPSIS
  Hides folders that Windows shares with every account from the Safe box account. Needs admin.

.DESCRIPTION
  Looks at the top-level folders of YOUR profile. Any folder whose permissions let every local account in
  (Users, Authenticated Users, Everyone, Interactive) gets one extra entry: "deny MemPassportAgent".
  Your own access and every other account's access stay exactly as they were.
  Each change is recorded in the manifest; mp-uninstall.ps1 removes these entries again.

.PARAMETER Path
  Protect these folders instead of scanning.
#>
[CmdletBinding()]
param([string[]]$Path)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'mp-common.ps1')

if (-not (Test-MPAdmin)) { throw 'Run this from an elevated PowerShell (Run as administrator).' }
$manifest = Read-MPManifest
if ($null -eq $manifest -or -not $manifest.user) { throw 'Safe box is not installed (no manifest). Run mp-setup.ps1 first.' }
$sid = $manifest.user.sid
Start-MPLog 'protect'

# Profile of the person who installed the box (not the elevated admin, in case they differ).
$profilePath = (Get-CimInstance Win32_UserProfile -Filter "SID='$($manifest.installedBySid)'").LocalPath
if (-not $profilePath) { throw "Could not find the profile folder for $($manifest.installedBySid)." }

$broad = @('S-1-5-32-545', 'S-1-5-11', 'S-1-1-0', 'S-1-5-4')  # Users, Authenticated Users, Everyone, Interactive
if (-not $Path) {
    $Path = @()
    foreach ($d in Get-ChildItem -LiteralPath $profilePath -Directory -Force -ErrorAction SilentlyContinue) {
        if ($d.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }  # skip junctions like "My Documents"
        try { $acl = Get-Acl -LiteralPath $d.FullName } catch { continue }
        $open = $acl.Access | Where-Object {
            $_.AccessControlType -eq 'Allow' -and
            ($broad -contains ($_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value)) -and
            ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData)
        }
        if ($open) { $Path += $d.FullName }
    }
}

$done = @()
if ($manifest.PSObject.Properties.Name -contains 'protectedFolders') { $done = @($manifest.protectedFolders) }
foreach ($p in $Path) {
    if ($done -contains $p) { Write-MPLog "Already protected: $p"; continue }
    Write-MPLog "Blocking the safe box from: $p (this can take a while on big folders)"
    & icacls.exe $p /deny "*${sid}:(OI)(CI)(F)" /C /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { Write-MPLog "icacls reported problems on $p (exit $LASTEXITCODE); some items may be skipped" 'WARN' }
    $done += $p
    $manifest | Add-Member -NotePropertyName protectedFolders -NotePropertyValue $done -Force
    Save-MPManifest $manifest
}
if ($Path.Count -eq 0) { Write-MPLog 'No shared folders found in your profile. Nothing to do.' }
Write-MPLog ("PROTECT OK: {0} folder(s) hidden from the safe box" -f $done.Count)
