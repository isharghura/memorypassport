<#
.SYNOPSIS
  One-time setup of the Memory Passport agent sandbox on Windows. Needs admin (one UAC prompt).

.DESCRIPTION
  Adds, never deletes or edits anything of yours:
    1. Backup: firewall policy export + a System Restore point (if System Restore is on).
    2. A local standard user 'MemPassportAgent' (not admin), hidden from the logon screen.
    3. Its random password, encrypted with DPAPI for your account only.
    4. C:\MemoryPassport\workspace, the only folder the agent user can write to.
    5. Three firewall rules (group 'MemoryPassport') that apply ONLY to that user:
       no internet, no loopback except the Passport proxy port.
  After each firewall rule it checks that the rule is scoped to the agent user.
  At the end it checks that YOUR internet still works; if not, it undoes everything.
  Any error also undoes everything done so far.

.PARAMETER DryRun
  Print the plan and current state without changing anything. Does not need admin.
#>
[CmdletBinding()]
param([switch]$DryRun)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'mp-common.ps1')

$me = Get-MPCurrentUserSid
$specs = Get-MPFirewallRuleSpecs 'S-1-5-21-0-0-0-0'

if ($DryRun) {
    Write-Host "DRY RUN - nothing will be changed.`n"
    Write-Host "Would create:"
    Write-Host "  - backup: $($MP.BackupDir)\firewall-<time>.wfw and a restore point"
    Write-Host "  - local user $($MP.AgentUser) (member of Users only), hidden from the logon screen"
    Write-Host "  - encrypted credential at $($MP.CredFile)"
    Write-Host "  - $($MP.Workspace) (you: full control, agent: modify)"
    Write-Host "  - state + logs at $($MP.StateDir) (admins: full, you: read, agent: none)"
    foreach ($s in $specs) { Write-Host "  - firewall rule $($s.Name): $($s.Params.Protocol) to $($s.Params.RemoteAddress -join ', ')" }
    Write-Host "  - loopback TCP port $($MP.ProxyPort) stays open for the Passport proxy"
    Write-Host "`nCurrent state:"
    Write-Host ("  admin now:            {0}" -f (Test-MPAdmin))
    Write-Host ("  agent user exists:    {0}" -f [bool](Get-LocalUser -Name $MP.AgentUser -ErrorAction SilentlyContinue))
    Write-Host ("  our firewall rules:   {0}" -f @(Get-NetFirewallRule -Group $MP.FirewallGroup -ErrorAction SilentlyContinue).Count)
    Write-Host ("  manifest present:     {0}" -f (Test-Path $MP.ManifestFile))
    Write-Host ("  your internet works:  {0}" -f (Test-MPInternet))
    exit 0
}

if (-not (Test-MPAdmin)) { throw 'Run this from an elevated PowerShell (Run as administrator), or use -DryRun.' }
if (Test-Path $MP.ManifestFile) { throw "Already installed (manifest at $($MP.ManifestFile)). Run mp-uninstall.ps1 first." }
if (Get-LocalUser -Name $MP.AgentUser -ErrorAction SilentlyContinue) { throw "A user named $($MP.AgentUser) already exists and is not tracked by a manifest. Not touching it." }

# State dir first so the log and manifest have a home. Locked down so the agent cannot edit the manifest.
$stateDirCreated = -not (Test-Path $MP.StateDir)
New-Item -ItemType Directory -Force -Path $MP.StateDir, $MP.LogDir, $MP.BackupDir | Out-Null
Invoke-MPIcacls @($MP.StateDir, '/inheritance:r', '/grant:r', "*$($MP.SystemSid):(OI)(CI)F", "*$($MP.AdminsSid):(OI)(CI)F", "*${me}:(OI)(CI)RX")
Start-MPLog 'setup'

$manifest = [ordered]@{
    version = 1; createdAt = (Get-Date).ToString('o'); installedBySid = $me
    stateDirCreated = $stateDirCreated; backup = $null; restorePoint = $false
    user = $null; hiddenFromLogon = $false; userListKeyCreated = $false
    credFile = $null; rootDirCreated = $false; workspaceAclGranted = $false
    firewallRules = @()
}
Save-MPManifest $manifest

try {
    $internetBefore = Test-MPInternet
    Write-MPLog "Your internet before setup: $internetBefore"

    # 1. Backups
    $wfw = Join-Path $MP.BackupDir ("firewall-{0}.wfw" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
    & netsh.exe advfirewall export "$wfw" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Firewall policy export failed; stopping before any change.' }
    $manifest.backup = $wfw; Save-MPManifest $manifest
    Write-MPLog "Firewall policy exported to $wfw"
    try {
        Checkpoint-Computer -Description 'Before Memory Passport sandbox setup' -RestorePointType MODIFY_SETTINGS -WarningAction Stop
        $manifest.restorePoint = $true; Save-MPManifest $manifest
        Write-MPLog 'System Restore point created'
    } catch {
        Write-MPLog "No restore point ($($_.Exception.Message)). Continuing: the manifest + firewall export are the rollback." 'WARN'
    }

    # 2. Agent user
    $bytes = New-Object byte[] 24
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $plain = 'Mp!' + [Convert]::ToBase64String($bytes) + '9a'
    $secure = ConvertTo-SecureString $plain -AsPlainText -Force
    $plain = $null
    $u = New-LocalUser -Name $MP.AgentUser -Password $secure -FullName 'Memory Passport Agent' -Description $MP.Marker `
            -AccountNeverExpires -PasswordNeverExpires -UserMayNotChangePassword
    $sid = $u.SID.Value
    $manifest.user = [ordered]@{ name = $MP.AgentUser; sid = $sid }; Save-MPManifest $manifest
    Write-MPLog "Created local user $($MP.AgentUser) ($sid)"
    Add-LocalGroupMember -SID $MP.UsersGroupSid -Member $MP.AgentUser
    Write-MPLog 'Added agent user to the built-in Users group (standard user, not admin)'

    # 3. Hide from the logon screen
    if (-not (Test-Path $MP.UserListKey)) {
        New-Item -Path $MP.UserListKey -Force | Out-Null
        $manifest.userListKeyCreated = $true
    }
    New-ItemProperty -Path $MP.UserListKey -Name $MP.AgentUser -Value 0 -PropertyType DWord -Force | Out-Null
    $manifest.hiddenFromLogon = $true; Save-MPManifest $manifest
    Write-MPLog 'Agent user hidden from the logon screen'

    # 4. Credential, DPAPI-encrypted for the installing user only
    New-Item -ItemType Directory -Force -Path (Split-Path $MP.CredFile) | Out-Null
    New-Object System.Management.Automation.PSCredential("$env:COMPUTERNAME\$($MP.AgentUser)", $secure) | Export-Clixml -Path $MP.CredFile
    $manifest.credFile = $MP.CredFile; Save-MPManifest $manifest
    Write-MPLog "Stored encrypted agent credential at $($MP.CredFile)"

    # 5. Workspace
    $manifest.rootDirCreated = -not (Test-Path $MP.RootDir)
    New-Item -ItemType Directory -Force -Path $MP.Workspace | Out-Null
    Save-MPManifest $manifest
    Invoke-MPIcacls @($MP.RootDir, '/inheritance:r', '/grant:r', "*$($MP.SystemSid):(OI)(CI)F", "*$($MP.AdminsSid):(OI)(CI)F", "*${me}:(OI)(CI)F")
    Invoke-MPIcacls @($MP.Workspace, '/grant', "*${sid}:(OI)(CI)M")
    $manifest.workspaceAclGranted = $true; Save-MPManifest $manifest
    Write-MPLog "Workspace ready at $($MP.Workspace)"

    # 6. Firewall rules, each verified to be scoped to the agent user
    $expectedSddl = Get-MPUserSddl $sid
    foreach ($spec in (Get-MPFirewallRuleSpecs $sid)) {
        $p = $spec.Params
        New-NetFirewallRule -Name $spec.Name -DisplayName $spec.Name -Group $MP.FirewallGroup `
            -Description "Memory Passport: applies only to $($MP.AgentUser). Remove with mp-uninstall.ps1" @p | Out-Null
        $manifest.firewallRules += $spec.Name; Save-MPManifest $manifest
        $actual = (Get-NetFirewallRule -Name $spec.Name | Get-NetFirewallSecurityFilter).LocalUser
        if ($actual -ne $expectedSddl) {
            throw "Rule $($spec.Name) is not scoped to the agent user (LocalUser='$actual'). Undoing."
        }
        Write-MPLog "Firewall rule $($spec.Name) created and verified (scoped to $sid)"
    }

    # 7. Your internet must still work
    if ($internetBefore) {
        Start-Sleep -Seconds 2
        if (-not (Test-MPInternet)) { throw 'Your internet stopped working after the firewall rules. Undoing everything.' }
        Write-MPLog 'Your internet still works after setup'
    } else {
        Write-MPLog 'Internet was already unavailable before setup; skipped the after-check.' 'WARN'
    }

    $manifest.completedAt = (Get-Date).ToString('o'); Save-MPManifest $manifest
    Write-MPLog 'SETUP OK'
    exit 0
}
catch {
    Write-MPLog "ERROR: $($_.Exception.Message)" 'ERROR'
    Write-MPLog 'Rolling back everything this run created...' 'WARN'
    try { Remove-MPInstall -Manifest ([pscustomobject]$manifest) -RemoveWorkspace } catch { Write-MPLog "Rollback problem: $($_.Exception.Message)" 'ERROR' }
    if (Test-Path $MP.ManifestFile) { Move-Item $MP.ManifestFile ($MP.ManifestFile + '.rolledback-' + (Get-Date -Format 'yyyyMMdd-HHmmss')) }
    Write-MPLog 'SETUP FAILED (rolled back)' 'ERROR'
    exit 1
}
