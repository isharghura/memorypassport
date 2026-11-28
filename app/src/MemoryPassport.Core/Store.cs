using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace MemoryPassport.Core;

public static class Paths
{
    public static string DataDir { get; } = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MemoryPassport");
    public static string PolicyFile => Path.Combine(DataDir, "policy.json");
    public static string PolicySig => Path.Combine(DataDir, "policy.sig");
    public static string KeyFile => Path.Combine(DataDir, "integrity.key");
    public static string AuditLog => Path.Combine(DataDir, "audit.jsonl");

    /// <summary>Strings that, if they appear in any tool argument, make the call denied outright.</summary>
    public static IReadOnlyList<string> Protected { get; } =
    [
        DataDir,
        DataDir.Replace('\\', '/'),
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "MemoryPassport"),
        "AppData\\Local\\MemoryPassport",
        "AppData/Local/MemoryPassport",
        "LOCALAPPDATA%\\MemoryPassport",
        "LOCALAPPDATA\\MemoryPassport",
        "LOCALAPPDATA/MemoryPassport",
        // String matching is a best-effort guard for agents running as you.
        // The real guarantee is the sandbox user, which cannot read your profile at all.
    ];
}

/// <summary>
/// Policy persisted as JSON with an HMAC whose key is DPAPI-protected for the current user.
/// A file edited outside the app fails verification: the app then refuses it and starts from defaults.
/// Limit: a process already running as you can use DPAPI too; this detects tampering, it is not a vault.
/// </summary>
public sealed class PolicyStore
{
    private readonly object _gate = new();
    private readonly byte[] _key;
    public PolicyDocument Doc { get; private set; }
    public string? LoadWarning { get; private set; }

    public PolicyStore()
    {
        Directory.CreateDirectory(Paths.DataDir);
        _key = LoadOrCreateKey();
        Doc = Load();
    }

    public T Read<T>(Func<PolicyDocument, T> f) { lock (_gate) return f(Doc); }

    public void Mutate(Action<PolicyDocument> change)
    {
        lock (_gate)
        {
            change(Doc);
            Save();
        }
    }

    private PolicyDocument Load()
    {
        if (!File.Exists(Paths.PolicyFile))
        {
            var d = PolicyDocument.WithDefaults();
            Doc = d;
            Save();
            return d;
        }
        var bytes = File.ReadAllBytes(Paths.PolicyFile);
        var sigOk = File.Exists(Paths.PolicySig) &&
                    CryptographicOperations.FixedTimeEquals(Convert.FromHexString(File.ReadAllText(Paths.PolicySig).Trim()), Sign(bytes));
        if (!sigOk)
        {
            var quarantine = Paths.PolicyFile + ".tampered-" + DateTime.Now.ToString("yyyyMMdd-HHmmss");
            File.Move(Paths.PolicyFile, quarantine);
            LoadWarning = $"policy.json failed its integrity check and was moved to {Path.GetFileName(quarantine)}. Started from safe defaults.";
            var d = PolicyDocument.WithDefaults();
            Doc = d;
            Save();
            return d;
        }
        return JsonSerializer.Deserialize<PolicyDocument>(bytes, Json.Pretty) ?? PolicyDocument.WithDefaults();
    }

    private void Save()
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(Doc, Json.Pretty);
        var tmp = Paths.PolicyFile + ".tmp";
        File.WriteAllBytes(tmp, bytes);
        File.Move(tmp, Paths.PolicyFile, overwrite: true);
        File.WriteAllText(Paths.PolicySig, Convert.ToHexString(Sign(bytes)));
    }

    private byte[] Sign(byte[] data) => HMACSHA256.HashData(_key, data);

    private static byte[] LoadOrCreateKey()
    {
        if (File.Exists(Paths.KeyFile))
            return ProtectedData.Unprotect(File.ReadAllBytes(Paths.KeyFile), null, DataProtectionScope.CurrentUser);
        var key = RandomNumberGenerator.GetBytes(32);
        File.WriteAllBytes(Paths.KeyFile, ProtectedData.Protect(key, null, DataProtectionScope.CurrentUser));
        return key;
    }
}

public sealed record AuditEntry
{
    public DateTimeOffset At { get; init; } = DateTimeOffset.Now;
    public string Agent { get; init; } = "";
    public string Tool { get; init; } = "";
    public string Summary { get; init; } = "";
    public string Decision { get; init; } = "";
    public string Reason { get; init; } = "";
    public int ClientPid { get; init; }
    public string ClientProcess { get; init; } = "";
    public string Prev { get; init; } = "";
    public string Hash { get; init; } = "";
}

/// <summary>Append-only receipts. Each line carries the hash of the previous one, so edits or deletions are detectable.</summary>
public sealed class AuditLog
{
    private readonly object _gate = new();
    private string _last = "genesis";
    private readonly List<AuditEntry> _recent = new();

    public AuditLog()
    {
        Directory.CreateDirectory(Paths.DataDir);
        if (!File.Exists(Paths.AuditLog)) return;
        foreach (var line in File.ReadLines(Paths.AuditLog))
        {
            var e = JsonSerializer.Deserialize<AuditEntry>(line, Json.Options);
            if (e is null) continue;
            _last = e.Hash;
            _recent.Add(e);
            if (_recent.Count > 500) _recent.RemoveAt(0);
        }
    }

    public AuditEntry Append(AuditEntry e)
    {
        lock (_gate)
        {
            var body = e with { Prev = _last, Hash = "" };
            var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(body, Json.Options))))[..16];
            var full = body with { Hash = hash };
            File.AppendAllText(Paths.AuditLog, JsonSerializer.Serialize(full, Json.Options) + "\n");
            _last = hash;
            _recent.Add(full);
            if (_recent.Count > 500) _recent.RemoveAt(0);
            return full;
        }
    }

    public IReadOnlyList<AuditEntry> Recent(int n)
    {
        lock (_gate) return _recent.Skip(Math.Max(0, _recent.Count - n)).ToList();
    }

    /// <summary>Re-reads the file and checks the hash chain. Returns the first broken line number, or 0 if intact.</summary>
    public static int Verify()
    {
        if (!File.Exists(Paths.AuditLog)) return 0;
        var prev = "genesis";
        var n = 0;
        foreach (var line in File.ReadLines(Paths.AuditLog))
        {
            n++;
            var e = JsonSerializer.Deserialize<AuditEntry>(line, Json.Options);
            if (e is null) return n;
            var body = e with { Hash = "" };
            var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(body, Json.Options))))[..16];
            if (e.Prev != prev || e.Hash != hash) return n;
            prev = e.Hash;
        }
        return 0;
    }
}
