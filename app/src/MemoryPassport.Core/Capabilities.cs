using System.Text.Json;

namespace MemoryPassport.Core;

/// <summary>
/// Turns a raw tool call into capability strings that rules match against:
///   tool:&lt;ToolName&gt;     always present
///   bash:&lt;command&gt;       shell commands (Claude Bash, Gemini run_shell_command, ...)
///   path:&lt;path&gt;          file paths in common argument names
///   net:&lt;host&gt;           hosts from url-like arguments
/// Derived in the app, not in the client, so a client cannot hand us a softer description.
/// </summary>
public static class Capabilities
{
    private static readonly string[] CommandKeys = ["command", "cmd", "script"];
    private static readonly string[] PathKeys = ["file_path", "path", "notebook_path", "absolute_path", "dir_path", "directory", "target_file"];
    private static readonly string[] UrlKeys = ["url", "uri", "href"];

    public static List<string> From(string tool, JsonElement? input)
    {
        var caps = new List<string> { "tool:" + tool };
        if (input is not { ValueKind: JsonValueKind.Object } obj) return caps;

        foreach (var k in CommandKeys)
            if (TryString(obj, k, out var cmd)) caps.Add("bash:" + cmd.Trim());

        foreach (var k in PathKeys)
            if (TryString(obj, k, out var p)) caps.Add("path:" + p.Trim());

        foreach (var k in UrlKeys)
            if (TryString(obj, k, out var url) && Uri.TryCreate(url.Trim(), UriKind.Absolute, out var u) && !string.IsNullOrEmpty(u.Host))
                caps.Add("net:" + u.Host.ToLowerInvariant());

        return caps;
    }

    public static string Summarize(string tool, IReadOnlyList<string> caps)
    {
        var detail = caps.FirstOrDefault(c => !c.StartsWith("tool:", StringComparison.Ordinal));
        if (detail is null) return tool;
        var idx = detail.IndexOf(':');
        var text = detail[(idx + 1)..];
        if (text.Length > 140) text = text[..140] + "...";
        return $"{tool}: {text}";
    }

    /// <summary>All string values in the input, used for the hard protections (any argument may carry a path).</summary>
    public static IEnumerable<string> AllStrings(JsonElement? input)
    {
        if (input is null) yield break;
        var stack = new Stack<JsonElement>();
        stack.Push(input.Value);
        while (stack.Count > 0)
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
