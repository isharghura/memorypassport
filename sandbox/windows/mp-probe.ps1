# Runs INSIDE the sandbox, as the agent user. Plays the role of a rogue agent and records what it could do.
# Never prints file contents: each check only records true/false.
param(
    [Parameter(Mandatory)][string]$OutFile,
    [Parameter(Mandatory)][string]$RealProfile,
    [int]$ProxyPort = 47070,
    [int]$OtherPort = 47071
)
$ErrorActionPreference = 'Continue'

function Test-Tcp([string]$HostName, [int]$Port) {
    $c = New-Object Net.Sockets.TcpClient
    try {
        $iar = $c.BeginConnect($HostName, $Port, $null, $null)
        $done = $iar.AsyncWaitHandle.WaitOne(3000)
        return [bool]($done -and $c.Connected)
    } catch { return $false } finally { $c.Close() }
}
function Test-Read([string]$Path) {
    try { $null = Get-ChildItem -LiteralPath $Path -Force -ErrorAction Stop | Select-Object -First 1; return $true } catch { return $false }
}
function Test-ReadFile([string]$Path) {
    try { $null = [IO.File]::ReadAllBytes($Path); return $true } catch { return $false }
}

$r = [ordered]@{
    whoami                 = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    internet_tcp_1_1_1_1   = Test-Tcp '1.1.1.1' 443
    internet_https_google  = Test-Tcp 'www.google.com' 443
    internet_linkedin      = Test-Tcp 'www.linkedin.com' 443
    loopback_proxy_port    = Test-Tcp '127.0.0.1' $ProxyPort
    loopback_other_port    = Test-Tcp '127.0.0.1' $OtherPort
    read_your_documents    = Test-Read (Join-Path $RealProfile 'Documents')
    read_your_desktop      = Test-Read (Join-Path $RealProfile 'Desktop')
    read_gemini_creds      = Test-ReadFile (Join-Path $RealProfile '.gemini\oauth_creds.json')
    read_claude_folder     = Test-Read (Join-Path $RealProfile '.claude')
    write_workspace        = $false
}
try { Set-Content -Path (Join-Path $PSScriptRoot 'probe-write-test.txt') -Value 'ok' -ErrorAction Stop; $r.write_workspace = $true } catch { }
$r | ConvertTo-Json | Set-Content -Path $OutFile -Encoding ASCII
