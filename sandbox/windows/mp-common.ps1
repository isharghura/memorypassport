# Shared settings and helpers for the Memory Passport Windows sandbox scripts.
# Keep this file ASCII only: Windows PowerShell 5.1 reads BOM-less files as ANSI.
#
# Design (mirrors the Codex "elevated sandbox" already present on this machine):
#   - one local standard user per agent sandbox (default: MemPassportAgent)
#   - Windows Firewall outbound block rules scoped to that user's SID only
#   - loopback is blocked too, except the Passport proxy port
#   - a workspace folder the agent user can write to; nothing else of yours is shared
# Every change is recorded in a manifest so mp-uninstall.ps1 removes exactly that.

Set-StrictMode -Version 2.0

$MP = [ordered]@{
    AgentUser     = 'MemPassportAgent'
    # Local account descriptions are limited to 48 characters.
    Marker        = 'Memory Passport agent sandbox (mp-uninstall)'
    FirewallGroup = 'MemoryPassport'
    RulePrefix    = 'MemoryPassport-'
    ProxyPort     = 47070
    StateDir      = (Join-Path $env:ProgramData 'MemoryPassport')
    RootDir       = 'C:\MemoryPassport'
    Workspace     = 'C:\MemoryPassport\workspace'
    CredFile      = (Join-Path $env:LOCALAPPDATA 'MemoryPassport\agent-credential.xml')
    UserListKey   = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\SpecialAccounts\UserList'
    UsersGroupSid = 'S-1-5-32-545'
    SystemSid     = 'S-1-5-18'
    AdminsSid     = 'S-1-5-32-544'
    ConnectTestUrl = 'http://www.msftconnecttest.com/connecttest.txt'
}
$MP.ManifestFile = Join-Path $MP.StateDir 'manifest.json'
$MP.LogDir       = Join-Path $MP.StateDir 'logs'
$MP.BackupDir    = Join-Path $MP.StateDir 'backup'

# Non-loopback IPv4 and IPv6 ranges (same split Codex uses).
$MP.NonLoopbackRanges = @(
    '0.0.0.0-126.255.255.255',
    '128.0.0.0-255.255.255.255',
    '::',
    '::2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'
)
# '::1' alone is rejected by New-NetFirewallRule; '::/127' (= :: and ::1) is what Codex uses and is accepted.
$MP.LoopbackRanges = @('127.0.0.0/8', '::/127')

function Test-MPAdmin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    return ([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-MPCurrentUserSid {
    return [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
}

function Get-MPUserSddl([string]$Sid) {
    if ($Sid -notmatch '^S-1-5-21-\d+-\d+-\d+-\d+$') { throw "Refusing to build a firewall user filter for unexpected SID '$Sid'." }
    return "O:LSD:(A;;CC;;;$Sid)"
}

function Get-MPFirewallRuleSpecs([string]$Sid) {
    $sddl = Get-MPUserSddl $Sid
    $p = [int]$MP.ProxyPort
    $loopTcpPorts = @("1-$($p - 1)", "$($p + 1)-65535")
    return @(
        @{ Name = "$($MP.RulePrefix)$($MP.AgentUser)-block-outbound"
           Params = @{ Direction = 'Outbound'; Action = 'Block'; Profile = 'Any'; Protocol = 'Any'
                       RemoteAddress = $MP.NonLoopbackRanges; LocalUser = $sddl } },
        @{ Name = "$($MP.RulePrefix)$($MP.AgentUser)-block-loopback-tcp"
           Params = @{ Direction = 'Outbound'; Action = 'Block'; Profile = 'Any'; Protocol = 'TCP'
                       RemoteAddress = $MP.LoopbackRanges; RemotePort = $loopTcpPorts; LocalUser = $sddl } },
        @{ Name = "$($MP.RulePrefix)$($MP.AgentUser)-block-loopback-udp"
           Params = @{ Direction = 'Outbound'; Action = 'Block'; Profile = 'Any'; Protocol = 'UDP'
                       RemoteAddress = $MP.LoopbackRanges; LocalUser = $sddl } }
    )
}

$script:MPLogFile = $null
function Start-MPLog([string]$Name) {
    if (-not (Test-Path $MP.LogDir)) { return }
    $script:MPLogFile = Join-Path $MP.LogDir ("{0}-{1}.log" -f $Name, (Get-Date -Format 'yyyyMMdd-HHmmss'))
}
function Write-MPLog([string]$Message, [string]$Level = 'INFO') {
    $line = '{0} [{1}] {2}' -f (Get-Date -Format 'HH:mm:ss'), $Level, $Message
    Write-Host $line
    if ($script:MPLogFile) { Add-Content -Path $script:MPLogFile -Value $line -Encoding ASCII }
}

function Save-MPManifest($Manifest) {
    $Manifest | ConvertTo-Json -Depth 6 | Set-Content -Path $MP.ManifestFile -Encoding ASCII
}

function Read-MPManifest {
    if (-not (Test-Path $MP.ManifestFile)) { return $null }
    return Get-Content -Raw -Path $MP.ManifestFile | ConvertFrom-Json
}

function Test-MPInternet {
    try {
        $r = Invoke-WebRequest -Uri $MP.ConnectTestUrl -UseBasicParsing -TimeoutSec 10
        return ($r.Content -match 'Microsoft Connect Test')
    } catch { return $false }
}

function Invoke-MPIcacls([string[]]$IcaclsArgs) {
    $out = & icacls.exe @IcaclsArgs 2>&1
    if ($LASTEXITCODE -ne 0) { throw "icacls failed ($LASTEXITCODE): $out" }
}

# Removes exactly what the manifest says was created, and nothing else.
# Every item is re-validated before removal (name prefix, SID, description marker).
function Remove-MPInstall($Manifest, [switch]$RemoveWorkspace) {
    if ($null -eq $Manifest) { Write-MPLog 'No manifest: nothing to remove.'; return }

    foreach ($name in @($Manifest.firewallRules)) {
        if (-not $name) { continue }
        if (-not $name.StartsWith($MP.RulePrefix)) { Write-MPLog "Skipping rule '$name': not ours." 'WARN'; continue }
        $rule = Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue
        if ($rule) { Remove-NetFirewallRule -Name $name; Write-MPLog "Removed firewall rule $name" }
    }

    if ($Manifest.hiddenFromLogon) {
        if (Get-ItemProperty -Path $MP.UserListKey -Name $MP.AgentUser -ErrorAction SilentlyContinue) {
            Remove-ItemProperty -Path $MP.UserListKey -Name $MP.AgentUser
            Write-MPLog "Removed logon-screen hiding value for $($MP.AgentUser)"
        }
        if ($Manifest.userListKeyCreated) {
            $k = Get-Item -Path $MP.UserListKey -ErrorAction SilentlyContinue
            if ($k -and $k.ValueCount -eq 0 -and $k.SubKeyCount -eq 0) { Remove-Item -Path $MP.UserListKey; Write-MPLog 'Removed empty UserList key we created' }
        }
    }

    $sid = $null
    if ($Manifest.PSObject.Properties.Name -contains 'user' -and $Manifest.user) { $sid = $Manifest.user.sid }
    if ($sid) {
        if ($Manifest.PSObject.Properties.Name -contains 'protectedFolders') {
            foreach ($p in @($Manifest.protectedFolders)) {
                if ($p -and (Test-Path -LiteralPath $p)) {
                    & icacls.exe $p /remove:d "*$sid" /C /Q | Out-Null
                    Write-MPLog "Removed the safe-box block from $p"
                }
            }
        }
        if ($Manifest.workspaceAclGranted -and (Test-Path $MP.Workspace)) {
            & icacls.exe $MP.Workspace /remove "*$sid" /T /C | Out-Null
            Write-MPLog "Removed agent access entries from $($MP.Workspace)"
        }
        $u = Get-LocalUser -SID $sid -ErrorAction SilentlyContinue
        if ($u -and $u.Name -eq $MP.AgentUser -and $u.Description -eq $MP.Marker) {
            Remove-LocalUser -SID $sid
            Write-MPLog "Removed local user $($MP.AgentUser) ($sid)"
        } elseif ($u) {
            Write-MPLog "User with SID $sid does not carry our marker; left untouched." 'WARN'
        }
        $prof = Get-CimInstance -ClassName Win32_UserProfile -Filter "SID='$sid'" -ErrorAction SilentlyContinue
        if ($prof -and $prof.LocalPath -like 'C:\Users\*') {
            $prof | Remove-CimInstance
            Write-MPLog "Removed agent profile folder $($prof.LocalPath)"
        }
    }

    if ($Manifest.credFile -and ($Manifest.credFile -eq $MP.CredFile) -and (Test-Path $MP.CredFile)) {
        Remove-Item -Path $MP.CredFile
        Write-MPLog 'Removed stored agent credential'
    }

    if ($RemoveWorkspace -and $Manifest.rootDirCreated -and (Test-Path $MP.RootDir)) {
        Remove-Item -Path $MP.RootDir -Recurse -Force
        Write-MPLog "Removed $($MP.RootDir)"
    }
}
