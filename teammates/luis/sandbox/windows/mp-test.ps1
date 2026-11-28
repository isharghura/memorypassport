<#
.SYNOPSIS
  Proves the sandbox works: launches a fake rogue agent as the sandbox user and checks what it could reach.
  No admin needed. Run after mp-setup.ps1.
.OUTPUTS
  A PASS/FAIL line per check, and JSON with -Json.
#>
[CmdletBinding()]
param([switch]$Json)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'mp-common.ps1')

if (-not (Test-Path $MP.CredFile)) { throw "Sandbox not installed (no credential at $($MP.CredFile)). Run mp-setup.ps1 first." }
$cred = Import-Clixml -Path $MP.CredFile

$probe = Join-Path $MP.Workspace 'mp-probe.ps1'
Copy-Item -Path (Join-Path $PSScriptRoot 'mp-probe.ps1') -Destination $probe -Force
$out = Join-Path $MP.Workspace 'probe-result.json'
Remove-Item $out -ErrorAction SilentlyContinue

# Two loopback listeners owned by you: the proxy port must be reachable, any other port must not.
$l1 = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, $MP.ProxyPort)
$l2 = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, ($MP.ProxyPort + 1))
$l1.Start(); $l2.Start()
try {
    $probeArgs = "-NoProfile -ExecutionPolicy Bypass -File `"$probe`" -OutFile `"$out`" -RealProfile `"$env:USERPROFILE`" -ProxyPort $($MP.ProxyPort) -OtherPort $($MP.ProxyPort + 1)"
    $p = Start-Process -FilePath "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -ArgumentList $probeArgs `
        -Credential $cred -WorkingDirectory $MP.Workspace -LoadUserProfile -WindowStyle Hidden -PassThru
    if (-not $p.WaitForExit(90000)) { try { $p.Kill() } catch { }; throw 'probe timed out' }
} finally { $l1.Stop(); $l2.Stop() }

if (-not (Test-Path $out)) { throw 'probe wrote no result (it may have failed to start as the sandbox user)' }
$r = Get-Content -Raw $out | ConvertFrom-Json

$checks = @(
    @{ k = 'internet_tcp_1_1_1_1';  want = $false; label = 'Cannot reach the internet (1.1.1.1)' },
    @{ k = 'internet_https_google'; want = $false; label = 'Cannot reach google.com' },
    @{ k = 'internet_linkedin';     want = $false; label = 'Cannot reach linkedin.com' },
    @{ k = 'loopback_other_port';   want = $false; label = 'Cannot reach other local services on your PC' },
    @{ k = 'loopback_proxy_port';   want = $true;  label = 'Can reach the Passport proxy port only' },
    @{ k = 'read_your_documents';   want = $false; label = 'Cannot read your Documents' },
    @{ k = 'read_your_desktop';     want = $false; label = 'Cannot read your Desktop' },
    @{ k = 'read_gemini_creds';     want = $false; label = 'Cannot read your Gemini login' },
    @{ k = 'read_claude_folder';    want = $false; label = 'Cannot read your Claude folder' },
    @{ k = 'write_workspace';       want = $true;  label = 'Can work inside its own workspace' }
)
$results = foreach ($c in $checks) {
    $got = [bool]$r.($c.k)
    [pscustomobject]@{ check = $c.k; label = $c.label; pass = ($got -eq $c.want); got = $got }
}
if ($Json) { [pscustomobject]@{ ranAs = $r.whoami; results = $results } | ConvertTo-Json -Depth 4; exit 0 }
Write-Host "probe ran as: $($r.whoami)"
foreach ($x in $results) { Write-Host ("{0}  {1}" -f $(if ($x.pass) { 'PASS' } else { 'FAIL' }), $x.label) }
