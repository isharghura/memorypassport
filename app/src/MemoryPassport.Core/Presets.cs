namespace MemoryPassport.Core;

/// <summary>
/// Plain-language permission categories for people who do not know how agents work.
/// Each category expands to capability patterns; the user only picks Allow / Ask / Block per category,
/// or a whole profile (Relaxed / Balanced / Strict).
/// </summary>
public sealed record PresetCategory(
    string Id, string Tag, string Title, string Description, string[] Patterns,
    Effect Relaxed, Effect Balanced, Effect Strict);

public static class Presets
{
    public static readonly string[] Profiles = ["relaxed", "balanced", "strict"];

    public static readonly PresetCategory[] Categories =
    [
        new("read", "rd", "Read your files",
            "Open and look at files and folders in your projects.",
            ["tool:Read", "tool:Glob", "tool:Grep", "tool:LS", "tool:NotebookRead", "tool:read_file", "tool:read_many_files", "tool:glob", "tool:search_file_content", "tool:list_directory"],
            Effect.Allow, Effect.Allow, Effect.Ask),

        new("write", "wr", "Create or change files",
            "Write new files or edit existing ones.",
            ["tool:Write", "tool:Edit", "tool:MultiEdit", "tool:NotebookEdit", "tool:write_file", "tool:replace"],
            Effect.Allow, Effect.Ask, Effect.Ask),

        new("delete", "rm", "Delete files",
            "Commands that erase files or folders.",
            ["bash:rm *", "bash:*rm -rf*", "bash:del *", "bash:rmdir *", "bash:rd *", "bash:*Remove-Item*", "bash:*rimraf*", "bash:*format *"],
            Effect.Ask, Effect.Ask, Effect.Deny),

        new("shell", "sh", "Run commands on your computer",
            "Start programs and run terminal commands.",
            ["tool:Bash", "tool:run_shell_command", "tool:PowerShell", "tool:shell"],
            Effect.Allow, Effect.Ask, Effect.Ask),

        new("web", "www", "Browse the web",
            "Open web pages and search the internet.",
            ["tool:WebFetch", "tool:WebSearch", "tool:web_fetch", "tool:google_web_search"],
            Effect.Allow, Effect.Ask, Effect.Ask),

        new("messages", "msg", "Send messages or post as you",
            "Email anyone, or use LinkedIn, Gmail, Outlook, X, Facebook, Instagram, WhatsApp, Slack, Discord.",
            ["net:*linkedin.com", "net:*mail.google.com", "net:*gmail.com", "net:*outlook.com", "net:*outlook.live.com", "net:*x.com", "net:*twitter.com",
             "email:*", "net:*facebook.com", "net:*messenger.com", "net:*instagram.com", "net:*whatsapp.com", "net:*slack.com", "net:*discord.com"],
            Effect.Ask, Effect.Ask, Effect.Deny),

        new("money", "$$", "Spend money or shop",
            "PayPal, Stripe, Amazon, eBay, Airbnb, Booking, crypto exchanges, checkouts.",
            ["net:*paypal.com", "net:*stripe.com", "net:checkout.*", "net:*.checkout.*", "net:*amazon.*", "net:*ebay.*", "net:*airbnb.*", "net:*booking.com",
             "net:*venmo.com", "net:*wise.com", "net:*coinbase.com", "net:*binance.com"],
            Effect.Ask, Effect.Deny, Effect.Deny),

        new("install", "pkg", "Install software",
            "Install apps or code packages, or run scripts downloaded from the internet.",
            ["bash:npm i *", "bash:npm install*", "bash:pnpm add*", "bash:yarn add*", "bash:pip install*", "bash:pip3 install*", "bash:winget *", "bash:choco *",
             "bash:*Invoke-Expression*", "bash:*| iex*", "bash:*|iex*", "bash:*| sh*", "bash:*| bash*", "bash:*Install-Module*"],
            Effect.Ask, Effect.Ask, Effect.Deny),

        new("mcp", "mcp", "Use connected tools (MCP)",
            "Tools you plugged into your agents, like GitHub, Notion or databases.",
            ["tool:mcp__*", "tool:mcp_*"],
            Effect.Allow, Effect.Ask, Effect.Ask),

        new("other", "...", "Anything else",
            "Any action that does not fit the categories above.",
            ["tool:*"],
            Effect.Ask, Effect.Ask, Effect.Ask),
    ];

    /// <summary>Always blocked, cannot be changed by presets or custom rules.</summary>
    public static readonly string[] SecretPatterns =
    [
        "path:*\\.ssh\\*", "path:*/.ssh/*", "path:*\\.aws\\*", "path:*/.aws/*", "path:*\\.gnupg\\*",
        "path:*oauth_creds.json", "path:*.credentials.json", "path:*\\Login Data*", "path:*\\Cookies*", "path:*.kdbx",
        "path:*\\.env", "path:*/.env",
        "bash:*.ssh\\id_*", "bash:*.ssh/id_*", "bash:*oauth_creds*", "bash:*.credentials.json*", "bash:*Login Data*", "bash:*.kdbx*",
    ];

    public const string SecretsTitle = "Your passwords and keys";
    public const string SecretsDescription = "SSH keys, AI logins, cloud keys, browser passwords and cookies. Always blocked.";

    public static Effect For(PresetCategory c, string profile) => profile switch
    {
        "relaxed" => c.Relaxed,
        "strict" => c.Strict,
        _ => c.Balanced,
    };

    public static Dictionary<string, Effect> Levels(string profile) =>
        Categories.ToDictionary(c => c.Id, c => For(c, profile));

    /// <summary>Agent bookkeeping that touches nothing on your computer (loading tool definitions, todo lists, plan mode).</summary>
    public static readonly string[] HarmlessTools =
        ["ToolSearch", "TodoWrite", "ExitPlanMode", "EnterPlanMode", "AskUserQuestion", "write_todos"];

    /// <summary>Rules generated from the current preset levels (not stored, rebuilt on every evaluation).</summary>
    public static IEnumerable<Rule> RulesFor(PolicyDocument doc)
    {
        foreach (var t in HarmlessTools)
            yield return new Rule { Id = "p-harmless", Agent = "*", Pattern = "tool:" + t, Exact = true, Effect = Effect.Allow, Source = "preset:harmless" };
        foreach (var c in Categories)
        {
            var effect = doc.PresetLevels.TryGetValue(c.Id, out var e) ? e : c.Balanced;
            foreach (var p in c.Patterns)
                yield return new Rule { Id = "p-" + c.Id, Agent = "*", Pattern = p, Effect = effect, Source = "preset:" + c.Id };
        }
    }
}

public static class EffectNames
{
    public static string Label(Effect e) => e switch { Effect.Allow => "Allow", Effect.Ask => "Ask me", _ => "Block" };
}
