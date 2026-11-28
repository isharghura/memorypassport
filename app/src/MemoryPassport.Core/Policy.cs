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
    /// <summary>Exact rules compare the whole capability literally ('*' is just a character). Used by "always" answers.</summary>
    public bool Exact { get; set; }
    public Effect Effect { get; set; }
    /// <summary>user | prompt | preset:&lt;id&gt; | mcp:&lt;server&gt;</summary>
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
    public const int CurrentVersion = 2;
    public int Version { get; set; } = CurrentVersion;
    /// <summary>relaxed | balanced | strict | custom</summary>
    public string Profile { get; set; } = "balanced";
    public Dictionary<string, Effect> PresetLevels { get; set; } = Presets.Levels("balanced");
    public List<AgentInfo> Agents { get; set; } = new();
    /// <summary>Only user-made rules (custom section and "always" answers). Presets and MCP grants are generated.</summary>
    public List<Rule> Rules { get; set; } = new();
    public List<McpServerEntry> McpServers { get; set; } = new();

    public static PolicyDocument WithDefaults() => new();

    /// <summary>Upgrades older documents. v1 stored default rules inline; they are replaced by presets.</summary>
    public void Migrate()
    {
        if (Version < 2)
        {
            Rules.RemoveAll(r => r.Source == "default");
            Profile = "balanced";
            PresetLevels = Presets.Levels("balanced");
        }
        foreach (var c in Presets.Categories)
            if (!PresetLevels.ContainsKey(c.Id)) PresetLevels[c.Id] = c.Balanced;
        Version = CurrentVersion;
    }
}

public sealed record Decision(Effect Effect, string Reason, Rule? Rule, IReadOnlyList<string> Capabilities);

/// <summary>
/// Rule evaluation, in this order:
///   1. Passport's own files: always denied.
///   2. Secrets (SSH keys, AI logins, browser passwords): always denied.
///   3. Most specific matching rule among custom rules, MCP grants and presets:
///      detail patterns (bash:, path:, net:) beat tool: patterns, exact beats wildcard, more literal
///      characters beat fewer, an agent-specific rule beats "*". On a tie the stricter effect wins.
///   4. Nothing matched: ask.
/// </summary>
public static class PolicyEngine
{
    public static IEnumerable<Rule> AllRules(PolicyDocument doc) =>
        doc.Rules.Concat(McpRules(doc)).Concat(Presets.RulesFor(doc));

    public static IEnumerable<Rule> McpRules(PolicyDocument doc)
    {
        foreach (var s in doc.McpServers)
        {
            var safe = Regex.Replace(s.Name, "[^A-Za-z0-9_-]", "");
            if (safe.Length == 0) continue;
            string[] patterns = [$"tool:mcp__{safe}__*", $"tool:mcp_{safe}_*"];
            foreach (var p in patterns)
            {
                yield return new Rule { Id = "m-" + safe, Agent = "*", Pattern = p, Effect = Effect.Deny, Source = "mcp:" + s.Name };
                foreach (var a in s.GrantedAgents)
                    yield return new Rule { Id = "m-" + safe, Agent = a, Pattern = p, Effect = Effect.Allow, Source = "mcp:" + s.Name };
            }
        }
    }

    public static Decision Evaluate(PolicyDocument doc, string agent, IReadOnlyList<string> caps, IEnumerable<string> rawStrings, IReadOnlyList<string> protectedPaths)
    {
        var raw = rawStrings.ToList();
        foreach (var s in raw.Concat(caps))
            foreach (var p in protectedPaths)
                if (s.Contains(p, StringComparison.OrdinalIgnoreCase))
                    return new Decision(Effect.Deny, "protected: agents may not touch Memory Passport's own files", null, caps);

        foreach (var c in caps)
            foreach (var p in Presets.SecretPatterns)
                if (Glob.IsMatch(p, c))
                    return new Decision(Effect.Deny, "your passwords and keys are always blocked", null, caps);

        Rule? best = null;
        (int tier, int exact, int literal, int agentSpecific, int strictness) bestScore = (-1, -1, -1, -1, -1);
        foreach (var r in AllRules(doc))
        {
            if (r.Agent != "*" && !string.Equals(r.Agent, agent, StringComparison.OrdinalIgnoreCase)) continue;
            if (!caps.Any(c => Matches(r, c))) continue;
            var score = (Tier(r.Pattern), r.Exact ? 1 : 0, Literal(r.Pattern), r.Agent == "*" ? 0 : 1, (int)r.Effect);
            if (score.CompareTo(bestScore) > 0) { best = r; bestScore = score; }
        }

        if (best is null) return new Decision(Effect.Ask, "no rule matched", null, caps);
        return new Decision(best.Effect, Describe(best), best, caps);
    }

    public static string Describe(Rule r)
    {
        var who = r.Agent == "*" ? "any agent" : r.Agent;
        var what = EffectNames.Label(r.Effect).ToLowerInvariant();
        if (r.Source == "preset:harmless") return "agent bookkeeping that touches nothing (always allowed)";
        if (r.Source.StartsWith("preset:", StringComparison.Ordinal))
        {
            var cat = Presets.Categories.FirstOrDefault(c => "preset:" + c.Id == r.Source);
            return $"preset \"{cat?.Title ?? r.Source}\" = {what}";
        }
        if (r.Source.StartsWith("mcp:", StringComparison.Ordinal))
            return r.Effect == Effect.Allow ? $"MCP server {r.Source[4..]} granted to {who}" : $"MCP server {r.Source[4..]} not granted";
        return $"rule {r.Id}: {what} {who} {r.Pattern}";
    }

    public static bool Matches(Rule r, string cap) =>
        r.Exact ? string.Equals(r.Pattern, cap, StringComparison.OrdinalIgnoreCase) : Glob.IsMatch(r.Pattern, cap);

    private static int Tier(string pattern)
    {
        if (pattern == "*") return 0;
        return pattern.StartsWith("tool:", StringComparison.OrdinalIgnoreCase) ? 1 : 2;
    }

    private static int Literal(string pattern) => pattern.Count(ch => ch != '*');

    /// <summary>The most specific capability, used when the user picks "always" in a prompt.</summary>
    public static string MostSpecific(IReadOnlyList<string> caps) =>
        caps.FirstOrDefault(c => c.StartsWith("bash:", StringComparison.Ordinal))
        ?? caps.FirstOrDefault(c => c.StartsWith("net:", StringComparison.Ordinal))
        ?? caps.FirstOrDefault(c => c.StartsWith("path:", StringComparison.Ordinal))
        ?? caps[0];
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
                if (Cache.Count > 4000) Cache.Clear();
                Cache[pattern] = rx;
            }
        }
        try { return rx.IsMatch(value); }
        catch (RegexMatchTimeoutException) { return false; }
    }
}
