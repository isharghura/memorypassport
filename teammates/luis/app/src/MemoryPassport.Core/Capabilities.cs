using System.Text.Json;
using System.Text.RegularExpressions;

namespace MemoryPassport.Core;

/// <summary>
/// Turns a raw tool call into capability strings that rules match against:
///   tool:&lt;ToolName&gt;     always present
///   bash:&lt;command&gt;       shell commands (Claude Bash, Gemini run_shell_command, ...)
///   path:&lt;path&gt;          file paths in common argument names
///   net:&lt;host&gt;           every web address found in ANY argument (urls, prompts, curl commands)
/// Derived in the app, not in the client, so a client cannot hand us a softer description.
/// </summary>
public static partial class Capabilities
{
    private static readonly string[] CommandKeys = ["command", "cmd", "script"];
    private static readonly string[] PathKeys = ["file_path", "path", "notebook_path", "absolute_path", "dir_path", "directory", "target_file"];

    [GeneratedRegex(@"https?://([A-Za-z0-9.-]+)", RegexOptions.IgnoreCase)]
    private static partial Regex UrlRx();

    // Bare domains such as "curl linkedin.com" or "open www.paypal.com/checkout".
    [GeneratedRegex(@"(?<![\w@./\\-])((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|io|ai|co|app|dev|me|ca|uk|us|gg|so|xyz|info|tv|ly))(?![\w-])", RegexOptions.IgnoreCase)]
    private static partial Regex BareDomainRx();

    public static List<string> From(string tool, JsonElement? input)
    {
        var caps = new List<string> { "tool:" + tool };
        if (input is not { ValueKind: JsonValueKind.Object } obj) return caps;

        foreach (var k in CommandKeys)
            if (TryString(obj, k, out var cmd)) caps.Add("bash:" + cmd.Trim());

        foreach (var k in PathKeys)
            if (TryString(obj, k, out var p)) caps.Add("path:" + p.Trim());

        var hosts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var s in AllStrings(input))
        {
            foreach (Match m in UrlRx().Matches(s)) hosts.Add(m.Groups[1].Value.TrimEnd('.').ToLowerInvariant());
            foreach (Match m in BareDomainRx().Matches(s)) hosts.Add(m.Groups[1].Value.ToLowerInvariant());
        }
        foreach (var h in hosts.Take(20)) caps.Add("net:" + h);

        return caps;
    }

    public static string Summarize(string tool, IReadOnlyList<string> caps)
    {
        var detail = caps.FirstOrDefault(c => c.StartsWith("bash:", StringComparison.Ordinal))
                  ?? caps.FirstOrDefault(c => c.StartsWith("path:", StringComparison.Ordinal))
                  ?? caps.FirstOrDefault(c => c.StartsWith("net:", StringComparison.Ordinal));
        if (detail is null) return tool;
        var idx = detail.IndexOf(':');
        var text = detail[(idx + 1)..];
        if (text.Length > 140) text = text[..140] + "...";
        return $"{tool}: {text}";
    }

    /// <summary>One plain sentence for people who do not know tool names.</summary>
    public static string Explain(string tool, IReadOnlyList<string> caps)
    {
        string? Get(string prefix) => caps.FirstOrDefault(c => c.StartsWith(prefix, StringComparison.Ordinal))?[prefix.Length..];
        var net = Get("net:"); var path = Get("path:"); var cmd = Get("bash:");
        var t = tool.ToLowerInvariant();
        if (cmd is not null) return net is not null ? $"run a command that reaches {net}" : "run a command on your computer";
        if (t.Contains("write") || t.Contains("edit") || t == "replace") return $"change the file {Short(path)}";
        if (t.Contains("read") || t is "glob" or "grep" or "ls" or "list_directory" or "search_file_content") return $"read {Short(path)}";
        if (net is not null) return $"open {net}";
        if (t.StartsWith("mcp")) return $"use the connected tool {tool}";
        return $"use {tool}";
    }

    private static string Short(string? p)
    {
        if (string.IsNullOrEmpty(p)) return "files";
        return p.Length > 60 ? "..." + p[^57..] : p;
    }

    /// <summary>All string values in the input, used for the hard protections (any argument may carry a path).</summary>
    public static IEnumerable<string> AllStrings(JsonElement? input)
    {
        if (input is null) yield break;
        var stack = new Stack<JsonElement>();
        stack.Push(input.Value);
        var seen = 0;
        while (stack.Count > 0 && seen++ < 10_000)
        {
            var e = stack.Pop();
            switch (e.ValueKind)
            {
                case JsonValueKind.String: yield return e.GetString() ?? ""; break;
                case JsonValueKind.Object: foreach (var p in e.EnumerateObject()) stack.Push(p.Value); break;
                case JsonValueKind.Array: foreach (var a in e.EnumerateArray()) stack.Push(a); break;
            }
        }
    }

    private static bool TryString(JsonElement obj, string key, out string value)
    {
        value = "";
        foreach (var p in obj.EnumerateObject())
        {
            if (string.Equals(p.Name, key, StringComparison.OrdinalIgnoreCase) && p.Value.ValueKind == JsonValueKind.String)
            {
                value = p.Value.GetString() ?? "";
                return value.Length > 0;
            }
        }
        return false;
    }
}
