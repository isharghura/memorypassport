# Shows what the Memory Passport sandbox has installed. Read-only, no admin needed.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'mp-common.ps1')

$u = Get-LocalUser -Name $MP.AgentUser -ErrorAction SilentlyContinue
Write-Host ("Agent user:        {0}" -f $(if ($u) { "$($u.Name) $($u.SID.Value) enabled=$($u.Enabled)" } else { 'not installed' }))
$hidden = Get-ItemProperty -Path $MP.UserListKey -Name $MP.AgentUser -ErrorAction SilentlyContinue
Write-Host ("Hidden from logon: {0}" -f [bool]$hidden)
Write-Host ("Workspace:         {0} exists={1}" -f $MP.Workspace, (Test-Path $MP.Workspace))
Write-Host ("Credential file:   exists={0}" -f (Test-Path $MP.CredFile))
Write-Host ("Manifest:          exists={0}" -f (Test-Path $MP.ManifestFile))
$rules = @(Get-NetFirewallRule -Group $MP.FirewallGroup -ErrorAction SilentlyContinue)
Write-Host ("Firewall rules:    {0}" -f $rules.Count)
foreach ($r in $rules) {
    $lu = ($r | Get-NetFirewallSecurityFilter).LocalUser
    Write-Host ("  {0}  enabled={1}  action={2}  localUser={3}" -f $r.Name, $r.Enabled, $r.Action, $lu)
}
