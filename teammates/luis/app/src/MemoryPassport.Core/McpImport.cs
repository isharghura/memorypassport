using System.Text.Json;

namespace MemoryPassport.Core;

/// <summary>
/// Reads the MCP servers your agents already have configured, so Passport can list them in one place.
/// Read-only. Only names, commands, args, URLs and env var NAMES are kept; env values (tokens) are never copied.
/// </summary>
public static class McpImport
{
    public sealed record Found(string Source, McpServerEntry Server);

    public static List<Found> Scan()
    {
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        var sources = new (string label, string path)[]
        {
            ("claude-code", Path.Combine(home, ".claude.json")),
            ("claude-desktop", Path.Combine(appData, "Claude", "claude_desktop_config.json")),
            ("gemini-cli", Path.Combine(home, ".gemini", "settings.json")),
            ("cursor", Path.Combine(home, ".cursor", "mcp.json")),
            ("grok-build", Path.Combine(home, ".grok", "settings.json")),
        };
        var found = new List<Found>();
        foreach (var (label, path) in sources)
        {
            if (!File.Exists(path)) continue;
            try
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(path), new JsonDocumentOptions { AllowTrailingCommas = true, CommentHandling = JsonCommentHandling.Skip });
                foreach (var (scope, servers) in FindServerBlocks(doc.RootElement))
                {
                    foreach (var s in servers.EnumerateObject())
                    {
                        var e = new McpServerEntry { Name = s.Name, Origin = $"imported:{label}{scope}" };
                        if (s.Value.ValueKind != JsonValueKind.Object) continue;
                        if (s.Value.TryGetProperty("command", out var c) && c.ValueKind == JsonValueKind.String) e.Command = c.GetString();
                        if (s.Value.TryGetProperty("args", out var a) && a.ValueKind == JsonValueKind.Array)
                            e.Args = a.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.String).Select(x => x.GetString()!).ToList();
                        foreach (var urlKey in new[] { "url", "httpUrl", "serverUrl" })
                            if (s.Value.TryGetProperty(urlKey, out var u) && u.ValueKind == JsonValueKind.String) e.Url = u.GetString();
                        if (s.Value.TryGetProperty("env", out var env) && env.ValueKind == JsonValueKind.Object)
                            e.EnvKeys = env.EnumerateObject().Select(p => p.Name).ToList();
                        found.Add(new Found(label, e));
                    }
                }
            }
            catch (Exception) { /* unreadable or not JSON: skip, never fail the app */ }
        }
        return found;
    }

    /// <summary>Top-level "mcpServers", plus Claude Code's per-project "projects.&lt;dir&gt;.mcpServers".</summary>
    private static IEnumerable<(string scope, JsonElement servers)> FindServerBlocks(JsonElement root)
    {
        if (root.ValueKind != JsonValueKind.Object) yield break;
        if (root.TryGetProperty("mcpServers", out var top) && top.ValueKind == JsonValueKind.Object) yield return ("", top);
        if (root.TryGetProperty("projects", out var projects) && projects.ValueKind == JsonValueKind.Object)
        {
            foreach (var p in projects.EnumerateObject())
                if (p.Value.ValueKind == JsonValueKind.Object && p.Value.TryGetProperty("mcpServers", out var ps) && ps.ValueKind == JsonValueKind.Object)
                    yield return ($" ({Path.GetFileName(p.Name.TrimEnd('/', '\\'))})", ps);
        }
    }
}
