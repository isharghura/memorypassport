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

        var emails = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var s in AllStrings(input))
            foreach (Match m in EmailRx().Matches(s)) emails.Add(m.Value.ToLowerInvariant());
        foreach (var e in emails.Take(10)) caps.Add("email:" + e);

        return caps;
    }

    [GeneratedRegex(@"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")]
    private static partial Regex EmailRx();

    [GeneratedRegex(@"mailto:|Send-MailMessage|smtp|Outlook\.Application|\.Send\(|sendmail|gmail\.googleapis|/messages/send|mail\.send|SendMail", RegexOptions.IgnoreCase)]
    private static partial Regex SendMailRx();

    private static readonly Dictionary<string, string> KnownSkills = new(StringComparer.OrdinalIgnoreCase)
    {
        ["claude-in-chrome"] = "controls your Chrome browser, with the accounts you are logged into",
        ["chrome-browser"] = "controls your Chrome browser, with the accounts you are logged into",
        ["computer-use"] = "controls your screen, mouse and keyboard",
        ["anthropic-skills:computer-use"] = "controls your screen, mouse and keyboard",
        ["anthropic-skills:chrome-browser"] = "controls your Chrome browser, with the accounts you are logged into",
    };

    /// <summary>
    /// Top-level arguments as "key: value" lines, for the approval card. Long values are cut, newlines shown as ⏎.
    /// </summary>
    public static string ArgsPreview(JsonElement? input, int maxLines = 8)
    {
        if (input is not { ValueKind: JsonValueKind.Object } obj) return "";
        var lines = new List<string>();
        foreach (var p in obj.EnumerateObject())
        {
            if (lines.Count >= maxLines) { lines.Add("..."); break; }
            var v = p.Value.ValueKind switch
            {
                JsonValueKind.String => p.Value.GetString() ?? "",
                JsonValueKind.Object or JsonValueKind.Array => p.Value.GetRawText(),
                _ => p.Value.ToString(),
            };
            v = v.Replace("\r", "").Replace("\n", " ⏎ ");
            if (v.Length > 220) v = v[..220] + "...";
            lines.Add($"{p.Name}: {v}");
        }
        return string.Join("\n", lines);
    }

    public static string Summarize(string tool, IReadOnlyList<string> caps)
    {
        var detail = caps.FirstOrDefault(c => c.StartsWith("bash:", StringComparison.Ordinal))
                  ?? caps.FirstOrDefault(c => c.StartsWith("path:", StringComparison.Ordinal))
                  ?? caps.FirstOrDefault(c => c.StartsWith("net:", StringComparison.Ordinal))
                  ?? caps.FirstOrDefault(c => c.StartsWith("email:", StringComparison.Ordinal));
        if (detail is null) return tool;
        var idx = detail.IndexOf(':');
        var text = detail[(idx + 1)..];
        if (text.Length > 140) text = text[..140] + "...";
        return $"{tool}: {text}";
    }

    /// <summary>One plain sentence for people who do not know tool names.</summary>
    public static string Explain(string tool, IReadOnlyList<string> caps, JsonElement? input = null)
    {
        string? Get(string prefix) => caps.FirstOrDefault(c => c.StartsWith(prefix, StringComparison.Ordinal))?[prefix.Length..];
        string? Arg(params string[] keys)
        {
            if (input is not { ValueKind: JsonValueKind.Object } o) return null;
            foreach (var k in keys) if (TryString(o, k, out var v)) return v.Trim();
            return null;
        }
        static string Cut(string s, int n) { s = s.Replace("\r", "").Replace("\n", " "); return s.Length > n ? s[..n] + "..." : s; }

        var net = Get("net:"); var path = Get("path:"); var cmd = Get("bash:"); var email = Get("email:");
        var t = tool.ToLowerInvariant();
        var everything = string.Join(" ", AllStrings(input)) + " " + tool;

        // Sending mail, by any route (shell, Outlook, Gmail API, MCP, mailto).
        if (email is not null && (SendMailRx().IsMatch(everything) || t.Contains("mail") || t.Contains("send")))
            return $"send an email to {email}";

        if (t == "skill")
        {
            var name = Arg("skill", "name", "command") ?? "?";
            return KnownSkills.TryGetValue(name, out var about) ? $"load the skill \"{name}\" ({about})" : $"load the skill \"{name}\"";
        }
        if (t is "task" or "agent")
        {
            var what = Arg("description", "prompt") ?? "a subtask";
            var kind = Arg("subagent_type");
            return $"start a helper agent{(kind is null ? "" : $" ({kind})")}: {Cut(what, 90)}";
        }
        if (IsBrowserTool(tool))
        {
            var site = net ?? "the current page";
            var act = BrowserAction(tool);
            var text = Arg("text", "value");
            var verb = Arg("action")?.ToLowerInvariant();
            switch (act)
            {
                case "navigate" or "browser_navigate" or "tabs_create_mcp": return $"open {site} in your browser";
                case "form_input" or "browser_fill_form": return $"fill in a field on {site}" + (text is null ? "" : $" with \"{Cut(text, 80)}\"");
                case "javascript_tool" or "browser_evaluate": return $"run JavaScript on {site}";
                case "file_upload" or "upload_image" or "browser_file_upload": return $"upload a file to {site}";
                case "computer" or "browser_click" or "browser_type" or "browser_press_key":
                    if (verb is "type" || act == "browser_type") return $"type \"{Cut(text ?? "", 80)}\" on {site}";
                    if (verb is "key" || act == "browser_press_key") return $"press {text ?? "a key"} on {site} (Enter can send a message)";
                    if (verb is not null && verb.Contains("click") || act == "browser_click") return $"click on {site} (this can press Send)";
                    if (verb is "screenshot" or "zoom") return $"look at {site}";
                    return $"{verb ?? "act"} on {site}";
                default:
                    return $"use the browser ({act.Replace('_', ' ')}) on {site}";
            }
        }
        if (t.StartsWith("mcp__") || t.StartsWith("mcp_"))
        {
            var parts = tool.Split("__", StringSplitOptions.RemoveEmptyEntries);
            var server = parts.Length >= 3 ? parts[1] : parts.Length == 2 ? parts[0].Replace("mcp_", "") : tool;
            var action = parts.Length >= 3 ? parts[^1] : tool;
            var text = Arg("text", "value", "message", "body");
            var verb = Arg("action");
            var detail = net is not null ? $" {net}" : "";
            if (text is not null) detail += $" and type \"{Cut(text, 80)}\"";
            if (verb is not null) detail = $" ({verb}){detail}";
            if (email is not null) detail += $" involving {email}";
            return $"use {server}: {action.Replace('_', ' ')}{detail}";
        }
        if (cmd is not null)
        {
            if (net is not null) return $"run a command that reaches {net}";
            if (email is not null) return $"run a command involving {email}";
            return $"run a command: {Cut(cmd, 80)}";
        }
        if (t is "websearch" or "google_web_search") return $"search the web for \"{Cut(Arg("query", "q") ?? "?", 80)}\"";
        if (t.Contains("write") || t.Contains("edit") || t == "replace") return $"change the file {Short(path)}";
        if (t.Contains("read") || t is "glob" or "grep" or "ls" or "list_directory" or "search_file_content") return $"read {Short(path)}";
        if (net is not null) return $"open {net}";
        if (email is not null) return $"use {tool} with {email}";
        return $"use {tool}";
    }

    /// <summary>Browser-driving MCP servers: Claude in Chrome, Playwright, Puppeteer, Chrome DevTools.</summary>
    public static bool IsBrowserTool(string tool) =>
        tool.StartsWith("mcp_", StringComparison.OrdinalIgnoreCase) &&
        (tool.Contains("chrome", StringComparison.OrdinalIgnoreCase) || tool.Contains("browser", StringComparison.OrdinalIgnoreCase) ||
         tool.Contains("playwright", StringComparison.OrdinalIgnoreCase) || tool.Contains("puppeteer", StringComparison.OrdinalIgnoreCase));

    /// <summary>The tool's own name without the mcp__server__ prefix.</summary>
    public static string BrowserAction(string tool)
    {
        var i = tool.LastIndexOf("__", StringComparison.Ordinal);
        return (i >= 0 ? tool[(i + 2)..] : tool).ToLowerInvariant();
    }

    public static bool IsBrowserNavigation(string tool) => BrowserAction(tool) is "navigate" or "browser_navigate" or "tabs_create_mcp";

    /// <summary>Actions that change something on the page (typing, clicking, keys, forms, scripts, uploads).</summary>
    public static bool IsBrowserAction(string tool, JsonElement? input)
    {
        var act = BrowserAction(tool);
        if (act is "form_input" or "javascript_tool" or "file_upload" or "upload_image"
            or "browser_click" or "browser_type" or "browser_press_key" or "browser_fill_form" or "browser_evaluate" or "browser_file_upload")
            return true;
        if (act != "computer") return false;
        var verb = input is { ValueKind: JsonValueKind.Object } o && TryString(o, "action", out var v) ? v.ToLowerInvariant() : "";
        return verb is not ("screenshot" or "zoom" or "scroll" or "scroll_to" or "hover" or "mouse_move" or "wait" or "cursor_position" or "");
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
