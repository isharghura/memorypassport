using System.Text.Json;
using System.Text.Json.Nodes;

namespace MemoryPassport.Core;

public enum ConnectKind { ClaudeCode, GeminiCli, Manual, SandboxOnly }

public sealed record AgentProfile(
    string Id, string Name, string Maker, string About, string LogoKey, string Color,
    ConnectKind Kind, string? Exe, string? SettingsPath);

/// <summary>The agents Passport knows how to connect, and the code that wires the hook into their settings.</summary>
public static class AgentCatalog
{
    private static readonly string Home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    public const string HookMarker = "MemoryPassport.Hook";

    public static readonly IReadOnlyList<AgentProfile> All =
    [
        new("claude-code", "Claude Code", "Anthropic", "AI assistant that writes code and runs commands in your terminal.",
            "claude", "#D97757", ConnectKind.ClaudeCode, "claude", Path.Combine(Home, ".claude", "settings.json")),
        new("gemini-cli", "Gemini CLI", "Google", "Google's AI assistant for the terminal.",
            "gemini", "#8E75B2", ConnectKind.GeminiCli, "gemini", Path.Combine(Home, ".gemini", "settings.json")),
        new("grok-build", "Grok Build", "xAI", "xAI's coding agent for the terminal.",
            "grok", "#E6EDF3", ConnectKind.Manual, "grok", null),
        new("muse", "Meta Muse", "Meta", "Meta's personal agent. Not released for Windows yet; when it is, run it in the Safe box.",
            "meta", "#0467DF", ConnectKind.SandboxOnly, null, null),
    ];

    public static AgentProfile? Find(string id) => All.FirstOrDefault(a => a.Id.Equals(id, StringComparison.OrdinalIgnoreCase));

    public static string? FindOnPath(string exe)
    {
        var exts = new[] { ".exe", ".cmd", ".bat", ".ps1", "" };
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            foreach (var ext in exts)
            {
                try
                {
                    var p = Path.Combine(dir.Trim('"'), exe + ext);
                    if (File.Exists(p)) return p;
                }
                catch (ArgumentException) { }
            }
        }
        return null;
    }

    public static bool IsInstalled(AgentProfile a) => a.Exe is not null && FindOnPath(a.Exe) is not null;

    public static bool IsConnected(AgentProfile a, string? settingsPath = null)
    {
        var path = settingsPath ?? a.SettingsPath;
        if (path is null || !File.Exists(path)) return false;
        try { return File.ReadAllText(path).Contains(HookMarker, StringComparison.OrdinalIgnoreCase); }
        catch (IOException) { return false; }
    }

    public static string HookCommand(AgentProfile a, string hookExe)
    {
        var format = a.Kind == ConnectKind.GeminiCli ? "gemini" : "claude";
        // Forward slashes: valid on Windows and safe in both JSON and the shells agents use to run hooks.
        return $"\"{hookExe.Replace('\\', '/')}\" --agent {a.Id} --format {format}";
    }

    /// <summary>Adds the Passport hook to the agent's settings file. Makes a backup first. Returns a human message.</summary>
    public static string Connect(AgentProfile a, string hookExe, string? settingsPath = null)
    {
        var path = settingsPath ?? a.SettingsPath ?? throw new InvalidOperationException($"{a.Name} has no settings file Passport can edit.");
        if (IsConnected(a, path)) return $"{a.Name} is already connected.";
        var root = LoadObject(path);
        Backup(path);

        var hooks = root["hooks"] as JsonObject ?? new JsonObject();
        root["hooks"] = hooks;
        if (a.Kind == ConnectKind.ClaudeCode)
        {
            var list = hooks["PreToolUse"] as JsonArray ?? new JsonArray();
            hooks["PreToolUse"] = list;
            list.Add(new JsonObject
            {
                ["matcher"] = "*",
                ["hooks"] = new JsonArray(new JsonObject
                {
                    ["type"] = "command",
                    ["command"] = HookCommand(a, hookExe),
                    ["timeout"] = 150,
                    ["onFailure"] = "block",
                }),
            });
        }
        else if (a.Kind == ConnectKind.GeminiCli)
        {
            var list = hooks["BeforeTool"] as JsonArray ?? new JsonArray();
            hooks["BeforeTool"] = list;
            list.Add(new JsonObject
            {
                ["matcher"] = ".*",
                ["hooks"] = new JsonArray(new JsonObject
                {
                    ["name"] = "memory-passport",
                    ["type"] = "command",
                    ["command"] = HookCommand(a, hookExe),
                    ["timeout"] = 150000,
                }),
            });
        }
        else throw new InvalidOperationException($"{a.Name} cannot be connected automatically.");

        Write(path, root);
        return $"{a.Name} connected. It now asks Memory Passport before every action.";
    }

    /// <summary>Removes only the hook entries Passport added. Leaves everything else in the file as it was.</summary>
    public static string Disconnect(AgentProfile a, string? settingsPath = null)
    {
        var path = settingsPath ?? a.SettingsPath;
        if (path is null || !IsConnected(a, path)) return $"{a.Name} was not connected.";
        var root = LoadObject(path);
        Backup(path);
        if (root["hooks"] is JsonObject hooks)
        {
            foreach (var evt in new[] { "PreToolUse", "BeforeTool" })
            {
                if (hooks[evt] is not JsonArray list) continue;
                for (var i = list.Count - 1; i >= 0; i--)
                {
                    if (list[i] is not JsonObject entry || entry["hooks"] is not JsonArray inner) continue;
                    for (var j = inner.Count - 1; j >= 0; j--)
                        if ((inner[j]?["command"]?.GetValue<string>() ?? "").Contains(HookMarker, StringComparison.OrdinalIgnoreCase))
                            inner.RemoveAt(j);
                    if (inner.Count == 0) list.RemoveAt(i);
                }
                if (list.Count == 0) hooks.Remove(evt);
            }
            if (hooks.Count == 0) root.Remove("hooks");
        }
        Write(path, root);
        return $"{a.Name} disconnected.";
    }

    private static JsonObject LoadObject(string path)
    {
        if (!File.Exists(path)) return new JsonObject();
        var text = File.ReadAllText(path);
        if (string.IsNullOrWhiteSpace(text)) return new JsonObject();
        var node = JsonNode.Parse(text, documentOptions: new JsonDocumentOptions { AllowTrailingCommas = true, CommentHandling = JsonCommentHandling.Skip });
        return node as JsonObject ?? throw new InvalidDataException($"{path} is not a JSON object; not touching it.");
    }

    private static void Backup(string path)
    {
        if (File.Exists(path)) File.Copy(path, path + ".memorypassport-backup-" + DateTime.Now.ToString("yyyyMMdd-HHmmss"), overwrite: false);
    }

    private static void Write(string path, JsonObject root)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var tmp = path + ".tmp";
        File.WriteAllText(tmp, root.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
        File.Move(tmp, path, overwrite: true);
    }
}
