using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Security;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Xml.Linq;

namespace MemoryPassport.App;

public sealed record SandboxStatus(bool Installed, string? User, string? Sid, int FirewallRules, int ProtectedFolders, string Workspace, string? Since);
public sealed record SandboxCheck(string Key, string Label, bool Pass, bool KnownGap);

/// <summary>
/// The Safe box: a separate Windows account with per-user firewall rules (see sandbox/windows/*.ps1).
/// Install/uninstall need one UAC prompt; status, tests and launching programs do not.
/// </summary>
public sealed class SandboxService
{
    public string ScriptsDir { get; } = Path.Combine(AppContext.BaseDirectory, "sandbox");
    public static string StateDir { get; } = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "MemoryPassport");
    public static string Workspace => @"C:\MemoryPassport\workspace";
    private static string CredFile => Path.Combine(Core.Paths.DataDir, "agent-credential.xml");

    public SandboxStatus GetStatus()
    {
        var manifest = Path.Combine(StateDir, "manifest.json");
        if (!File.Exists(manifest) || !File.Exists(CredFile)) return new SandboxStatus(false, null, null, 0, 0, Workspace, null);
        try
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(manifest));
            var r = doc.RootElement;
            string? user = null, sid = null, since = null;
            if (r.TryGetProperty("user", out var u) && u.ValueKind == JsonValueKind.Object)
            {
                user = u.TryGetProperty("name", out var n) ? n.GetString() : null;
                sid = u.TryGetProperty("sid", out var s) ? s.GetString() : null;
            }
            if (r.TryGetProperty("completedAt", out var c)) since = c.GetString();
            var rules = r.TryGetProperty("firewallRules", out var fr) && fr.ValueKind == JsonValueKind.Array ? fr.GetArrayLength() : 0;
            var denies = r.TryGetProperty("protectedFolders", out var pf) && pf.ValueKind == JsonValueKind.Array ? pf.GetArrayLength() : 0;
            return new SandboxStatus(since is not null, user, sid, rules, denies, Workspace, since);
        }
        catch (Exception) { return new SandboxStatus(false, null, null, 0, 0, Workspace, null); }
    }

    /// <summary>Runs one of the sandbox scripts elevated. Returns false if the user declined UAC.</summary>
    public async Task<(bool ok, string log)> RunElevated(string script, string args = "")
    {
        var path = Path.Combine(ScriptsDir, script);
        if (!File.Exists(path)) return (false, $"missing script {path}");
        var started = DateTime.Now.AddSeconds(-2);
        try
        {
            var psi = new ProcessStartInfo("powershell.exe", $"-NoProfile -ExecutionPolicy Bypass -File \"{path}\" {args}")
            {
                UseShellExecute = true, Verb = "runas", WindowStyle = ProcessWindowStyle.Hidden,
            };
            using var p = Process.Start(psi)!;
            await p.WaitForExitAsync();
            return (p.ExitCode == 0, LatestLog(started));
        }
        catch (Win32Exception) { return (false, "You declined the Windows admin prompt. Nothing was changed."); }
    }

    private static string LatestLog(DateTime since)
    {
        try
        {
            var dir = Path.Combine(StateDir, "logs");
            var f = new DirectoryInfo(dir).GetFiles("*.log").Where(x => x.LastWriteTime >= since).OrderBy(x => x.LastWriteTime).LastOrDefault();
            return f is null ? "(no log written)" : File.ReadAllText(f.FullName);
        }
        catch (Exception ex) { return "(could not read log: " + ex.Message + ")"; }
    }

    /// <summary>Launches a fake rogue agent inside the box and reports what it could and could not do.</summary>
    public async Task<(List<SandboxCheck> checks, string? ranAs, string? error)> Test()
    {
        var script = Path.Combine(ScriptsDir, "mp-test.ps1");
        var psi = new ProcessStartInfo("powershell.exe", $"-NoProfile -ExecutionPolicy Bypass -File \"{script}\" -Json")
        {
            UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true,
        };
        using var p = Process.Start(psi)!;
        var stdout = await p.StandardOutput.ReadToEndAsync();
        var stderr = await p.StandardError.ReadToEndAsync();
        await p.WaitForExitAsync();
        try
        {
            using var doc = JsonDocument.Parse(stdout);
            var list = new List<SandboxCheck>();
            foreach (var r in doc.RootElement.GetProperty("results").EnumerateArray())
            {
                var key = r.GetProperty("check").GetString() ?? "";
                list.Add(new SandboxCheck(key, r.GetProperty("label").GetString() ?? key, r.GetProperty("pass").GetBoolean(),
                    key is "loopback_other_port"));
            }
            return (list, doc.RootElement.TryGetProperty("ranAs", out var ra) ? ra.GetString() : null, null);
        }
        catch (Exception) { return (new(), null, (stderr + stdout).Trim()); }
    }

    /// <summary>Opens a program as the box account. Its window appears on your desktop, but it runs with the box's limits.</summary>
    public Process RunInBox(string file, string args)
    {
        var (domain, user, password) = ReadCredential();
        var psi = new ProcessStartInfo(file, args)
        {
            UseShellExecute = false, LoadUserProfile = true, WorkingDirectory = Workspace,
            Domain = domain, UserName = user, Password = password,
        };
        return Process.Start(psi) ?? throw new InvalidOperationException("Windows did not start the program.");
    }

    /// <summary>Reads the DPAPI-protected PSCredential that mp-setup.ps1 stored for your account only.</summary>
    private static (string domain, string user, SecureString password) ReadCredential()
    {
        if (!File.Exists(CredFile)) throw new InvalidOperationException("The Safe box is not installed.");
        var x = XDocument.Load(CredFile);
        string? Val(string tag, string name) => x.Descendants().FirstOrDefault(e => e.Name.LocalName == tag && (string?)e.Attribute("N") == name)?.Value;
        var full = Val("S", "UserName") ?? throw new InvalidDataException("credential without user name");
        var hex = Val("SS", "Password") ?? throw new InvalidDataException("credential without password");
        var plain = ProtectedData.Unprotect(Convert.FromHexString(hex), null, DataProtectionScope.CurrentUser);
        var secure = new SecureString();
        foreach (var ch in Encoding.Unicode.GetString(plain)) secure.AppendChar(ch);
        CryptographicOperations.ZeroMemory(plain);
        secure.MakeReadOnly();
        var slash = full.IndexOf('\\');
        return slash > 0 ? (full[..slash], full[(slash + 1)..], secure) : (".", full, secure);
    }
}
