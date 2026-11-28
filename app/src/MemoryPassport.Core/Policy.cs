using System.Text.RegularExpressions;

namespace MemoryPassport.Core;

public enum Effect { Allow, Ask, Deny }

public sealed class Rule
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..6];
    /// <summary>Agent id, or "*" for every agent.</summary>
    public string Agent { get; set; } = "*";
    /// <summary>Capability pattern, '*' is the only wildcard. Case-insensitive. Example: bash:git *</summary>
    public string Pattern { get; set; } = "";
    public Effect Effect { get; set; }
    /// <summary>default | user | prompt</summary>
    public string Source { get; set; } = "user";
    public DateTimeOffset Created { get; set; } = DateTimeOffset.Now;
}

public sealed class AgentInfo
{
    public string Id { get; set; } = "";
    public DateTimeOffset FirstSeen { get; set; } = DateTimeOffset.Now;
    public DateTimeOffset LastSeen { get; set; } = DateTimeOffset.Now;
    public long Requests { get; set; }
}

public sealed class McpServerEntry
{
    public string Name { get; set; } = "";
    /// <summary>stdio server: executable to launch.</summary>
    public string? Command { get; set; }
    public List<string> Args { get; set; } = new();
    /// <summary>Remote server URL (https only).</summary>
    public string? Url { get; set; }
    /// <summary>Names of env vars the server needs. Values are never copied into Passport's files.</summary>
    public List<string> EnvKeys { get; set; } = new();
    /// <summary>manual | imported:&lt;where&gt;</summary>
    public string Origin { get; set; } = "manual";
    public List<string> GrantedAgents { get; set; } = new();
    public DateTimeOffset Added { get; set; } = DateTimeOffset.Now;
}

public sealed class PolicyDocument
{
    public int Version { get; set; } = 1;
    public List<AgentInfo> Agents { get; set; } = new();
    public List<Rule> Rules { get; set; } = new();
    public List<McpServerEntry> McpServers { get; set; } = new();

    public static PolicyDocument WithDefaults()
    {
        var d = new PolicyDocument();
        void Add(Effect e, string pattern) => d.Rules.Add(new Rule { Agent = "*", Pattern = pattern, Effect = e, Source = "default" });

        // Read-only tools of the common harnesses run without a prompt.
        foreach (var t in new[] { "Read", "Glob", "Grep", "LS", "TodoWrite", "read_file", "read_many_files", "glob", "search_file_content", "list_directory" })
            Add(Effect.Allow, "tool:" + t);
        // Everything else asks first.
        Add(Effect.Ask, "tool:*");
        // Secrets: always denied, whatever tool touches them.
        foreach (var p in new[] { "path:*\\.ssh\\*", "path:*/.ssh/*", "path:*.aws\\credentials*", "path:*\\.gemini\\oauth_creds.json", "path:*\\.claude\\.credentials.json", "bash:*oauth_creds.json*", "bash:*.ssh*id_*" })
            Add(Effect.Deny, p);
        // Sites where an agent can act as you in public: always ask.
        foreach (var h in new[] { "net:*linkedin.com", "net:*facebook.com", "net:*x.com", "net:*mail.google.com" })
            Add(Effect.Ask, h);
        return d;
    }
}

public sealed record Decision(Effect Effect, string Reason, Rule? Rule, IReadOnlyList<string> Capabilities);

/// <summary>
/// Rule evaluation. Hard protections come first and cannot be overridden by any rule.
/// Then the most specific matching rule wins: detail patterns (bash:, path:, net:) beat tool: patterns,
/// more literal characters beat fewer, an agent-specific rule beats "*". On a tie the stricter effect wins.
/// No matching rule means Ask.
/// </summary>
public static class PolicyEngine
{
    public static Decision Evaluate(PolicyDocument doc, string agent, IReadOnlyList<string> caps, IEnumerable<string> rawStrings, IReadOnlyList<string> protectedPaths)
    {
        foreach (var s in rawStrings.Concat(caps))
        {
            foreach (var p in protectedPaths)
            {
                if (s.Contains(p, StringComparison.OrdinalIgnoreCase))
                    return new Decision(Effect.Deny, "protected: an agent may not touch Memory Passport's own files", null, caps);
            }
        }

        Rule? best = null;
        (int tier, int literal, int agentSpecific, int strictness) bestScore = (-1, -1, -1, -1);
        foreach (var r in doc.Rules)
        {
            if (r.Agent != "*" && !string.Equals(r.Agent, agent, StringComparison.OrdinalIgnoreCase)) continue;
            if (!caps.Any(c => Glob.IsMatch(r.Pattern, c))) continue;
            var score = (Tier(r.Pattern), Literal(r.Pattern), r.Agent == "*" ? 0 : 1, (int)r.Effect);
            if (score.CompareTo(bestScore) > 0) { best = r; bestScore = score; }
        }

        if (best is null) return new Decision(Effect.Ask, "no rule matched", null, caps);
        return new Decision(best.Effect, $"rule {best.Id} ({best.Agent} {best.Effect.ToString().ToLowerInvariant()} {best.Pattern})", best, caps);
    }

    private static int Tier(string pattern)
    {
        if (pattern == "*") return 0;
        return pattern.StartsWith("tool:", StringComparison.OrdinalIgnoreCase) ? 1 : 2;
    }

    private static int Literal(string pattern) => pattern.Count(ch => ch != '*');

    /// <summary>The most specific capability, used when the user picks "always" in a prompt.</summary>
    public static string MostSpecific(IReadOnlyList<string> caps) =>
        caps.FirstOrDefault(c => !c.StartsWith("tool:", StringComparison.Ordinal)) ?? caps[0];
}

public static class Glob
{
    private static readonly Dictionary<string, Regex> Cache = new();

    public static bool IsMatch(string pattern, string value)
    {
        Regex rx;
        lock (Cache)
        {
            if (!Cache.TryGetValue(pattern, out rx!))
            {
                rx = new Regex("^" + Regex.Escape(pattern).Replace("\\*", ".*") + "$",
                    RegexOptions.IgnoreCase | RegexOptions.Singleline | RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(50));
                Cache[pattern] = rx;
            }
        }
        try { return rx.IsMatch(value); }
        catch (RegexMatchTimeoutException) { return false; }
    }
}
