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
        "ProgramData\\MemoryPassport",
        // String matching is a best-effort guard for agents running as you.
        // The real guarantee is the sandbox user, which cannot read your profile at all.
    ];
}

/// <summary>
/// Policy persisted as JSON with an HMAC whose key is DPAPI-protected for the current user.
/// A file edited outside the app fails verification: it is quarantined and the app starts from safe defaults.
/// Limit: a process already running as you can use DPAPI too; this detects tampering, it is not a vault.
/// </summary>
public sealed class PolicyStore
{
    private readonly object _gate = new();
    private readonly byte[] _key;
    private PolicyDocument _doc;
    public string? LoadWarning { get; private set; }
    public event Action? Changed;

    public PolicyStore()
    {
        Directory.CreateDirectory(Paths.DataDir);
        _key = LoadOrCreateKey(out var keyWarning);
        _doc = Load();
        if (keyWarning is not null) LoadWarning = keyWarning + (LoadWarning is null ? "" : " " + LoadWarning);
    }

    public T Read<T>(Func<PolicyDocument, T> f) { lock (_gate) return f(_doc); }

    public void Mutate(Action<PolicyDocument> change)
    {
        lock (_gate)
        {
            change(_doc);
            Save();
        }
        Changed?.Invoke();
    }

    /// <summary>Request bookkeeping. Persists only when a new agent appears; counters ride along with the next save.</summary>
    public void Touch(string agent)
    {
        var isNew = false;
        lock (_gate)
        {
            var a = _doc.Agents.FirstOrDefault(x => x.Id == agent);
            if (a is null) { a = new AgentInfo { Id = agent }; _doc.Agents.Add(a); isNew = true; }
            a.LastSeen = DateTimeOffset.Now;
            a.Requests++;
            if (isNew) Save();
        }
        if (isNew) Changed?.Invoke();
    }

    public void Flush() { lock (_gate) Save(); }

    private PolicyDocument Load()
    {
        if (!File.Exists(Paths.PolicyFile))
        {
            _doc = PolicyDocument.WithDefaults();
            Save();
            return _doc;
        }
        try
        {
            var bytes = File.ReadAllBytes(Paths.PolicyFile);
            var sigText = File.Exists(Paths.PolicySig) ? File.ReadAllText(Paths.PolicySig).Trim() : "";
            var sigOk = sigText.Length == 64 && CryptographicOperations.FixedTimeEquals(Convert.FromHexString(sigText), Sign(bytes));
            if (!sigOk) return Quarantine("failed its integrity check");
            var doc = JsonSerializer.Deserialize<PolicyDocument>(bytes, Json.Pretty);
            if (doc is null) return Quarantine("was empty");
            var before = doc.Version;
            doc.Migrate();
            _doc = doc;
            if (before != doc.Version) Save();
            return doc;
        }
        catch (Exception ex) when (ex is JsonException or FormatException or IOException)
        {
            return Quarantine("could not be read");
        }
    }

    private PolicyDocument Quarantine(string why)
    {
        var quarantine = Paths.PolicyFile + ".quarantined-" + DateTime.Now.ToString("yyyyMMdd-HHmmss");
        try { File.Move(Paths.PolicyFile, quarantine); } catch (IOException) { }
        LoadWarning = $"policy.json {why}; moved to {Path.GetFileName(quarantine)} and started from safe defaults.";
        _doc = PolicyDocument.WithDefaults();
        Save();
        return _doc;
    }

    private void Save()
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(_doc, Json.Pretty);
        var tmp = Paths.PolicyFile + ".tmp";
        File.WriteAllBytes(tmp, bytes);
        File.Move(tmp, Paths.PolicyFile, overwrite: true);
        File.WriteAllText(Paths.PolicySig, Convert.ToHexString(Sign(bytes)));
    }

    private byte[] Sign(byte[] data) => HMACSHA256.HashData(_key, data);

    private static byte[] LoadOrCreateKey(out string? warning)
    {
        warning = null;
        if (File.Exists(Paths.KeyFile))
        {
            try { return ProtectedData.Unprotect(File.ReadAllBytes(Paths.KeyFile), null, DataProtectionScope.CurrentUser); }
            catch (CryptographicException) { warning = "integrity key was unreadable and was replaced."; }
        }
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
    // Nullable + omitted when null, so receipts written before this field existed keep their hashes.
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public string? Explain { get; init; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public string? UserPrompt { get; init; }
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
    public event Action<AuditEntry>? Appended;

    public AuditLog()
    {
        Directory.CreateDirectory(Paths.DataDir);
        if (!File.Exists(Paths.AuditLog)) return;
        foreach (var line in File.ReadLines(Paths.AuditLog))
        {
            AuditEntry? e = null;
            try { e = JsonSerializer.Deserialize<AuditEntry>(line, Json.Options); } catch (JsonException) { }
            if (e is null) continue; // a damaged line is reported by Verify(), it must not stop the app
            _last = e.Hash;
            _recent.Add(e);
            if (_recent.Count > 1000) _recent.RemoveAt(0);
        }
    }

    public AuditEntry Append(AuditEntry e)
    {
        AuditEntry full;
        lock (_gate)
        {
            var body = e with { Prev = _last, Hash = "" };
            var hash = HashOf(body);
            full = body with { Hash = hash };
            File.AppendAllText(Paths.AuditLog, JsonSerializer.Serialize(full, Json.Options) + "\n");
            _last = hash;
            _recent.Add(full);
            if (_recent.Count > 1000) _recent.RemoveAt(0);
        }
        Appended?.Invoke(full);
        return full;
    }

    public IReadOnlyList<AuditEntry> Recent(int n)
    {
        lock (_gate) return _recent.Skip(Math.Max(0, _recent.Count - n)).ToList();
    }

    private static string HashOf(AuditEntry body) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(body, Json.Options))))[..16];

    /// <summary>Re-reads the file and checks the hash chain. Returns the first broken line number, or 0 if intact.</summary>
    public static int Verify()
    {
        if (!File.Exists(Paths.AuditLog)) return 0;
        var prev = "genesis";
        var n = 0;
        foreach (var line in File.ReadLines(Paths.AuditLog))
        {
            n++;
            AuditEntry? e;
            try { e = JsonSerializer.Deserialize<AuditEntry>(line, Json.Options); } catch (JsonException) { return n; }
            if (e is null) return n;
            if (e.Prev != prev || e.Hash != HashOf(e with { Hash = "" })) return n;
            prev = e.Hash;
        }
        return 0;
    }
}
