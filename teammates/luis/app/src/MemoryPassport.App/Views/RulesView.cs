using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using MemoryPassport.Core;
using static MemoryPassport.App.Ui;

namespace MemoryPassport.App;

/// <summary>Custom exceptions in plain words: "When [agent] wants to [kind] [value], then [allow/ask/block]".</summary>
public sealed class RulesView : View
{
    private string _agent = "*";
    private string _kind = "website";
    private Effect _effect = Core.Effect.Deny;
    private string _value = "";
    private string _result = "";
    private string _resultBrush = "Dim";

    private static readonly (string id, string label, string hint)[] Kinds =
    [
        ("website", "open a website", "example: linkedin.com"),
        ("file", "touch a file or folder", @"example: C:\Users\me\Taxes"),
        ("command", "run a command", "example: git push"),
        ("tool", "use a tool by name", "example: WebFetch  or  mcp__github__create_issue"),
    ];

    public RulesView(Services s) : base(s) { }

    public void FilterAgent(string agent) { _agent = agent; }

    protected override void Build()
    {
        Root.Children.Add(Header("custom rules", "Your own exceptions. A specific rule always beats a general permission."));

        // --- form ---
        var agents = new WrapPanel();
        agents.Children.Add(Chip("any agent", "r-agent", _agent == "*", () => _agent = "*"));
        foreach (var a in AgentCatalog.All)
        {
            var id = a.Id;
            agents.Children.Add(Chip(a.Name, "r-agent", _agent == id, () => _agent = id, Logos.Badge(id, 18)));
        }

        var box = Box(width: 420);
        box.Text = _value;
        var hint = T(Kinds.First(k => k.id == _kind).hint, "Dim", 12);
        box.TextChanged += (_, _) => _value = box.Text;

        var kinds = new WrapPanel();
        foreach (var k in Kinds)
        {
            var kk = k;
            kinds.Children.Add(Chip(k.label, "r-kind", _kind == k.id, () => { _kind = kk.id; hint.Text = kk.hint; }));
        }

        var form = Col(
            T("When", "Dim", 12), Pad(agents, 0, 4, 0, 6),
            T("wants to", "Dim", 12), Pad(kinds, 0, 4, 0, 6),
            T("matching", "Dim", 12), Pad(Row(box), 0, 4, 0, 2), Pad(hint, 0, 0, 0, 8),
            T("then", "Dim", 12), Pad(Segments("r-effect", _effect, e => _effect = e), 0, 4, 0, 12),
            Row(Btn("[ + add rule ]", Add, "TermOk"), Btn("[ ? test it ]", TestIt, "Term", "Shows what Passport would decide right now, without changing anything")));
        if (_result.Length > 0) form.Children.Add(Pad(T(_result, _resultBrush), 0, 10, 0, 0));
        Root.Children.Add(Card(form));

        // --- list ---
        Root.Children.Add(Label("your rules"));
        var rules = S.Store.Read(d => d.Rules.ToList());
        if (rules.Count == 0) Root.Children.Add(T("No custom rules yet. Answers you give with \"always\" also show up here.", "Dim"));
        foreach (var r in rules.OrderByDescending(r => r.Created))
        {
            var rule = r;
            var effBrush = r.Effect switch { Core.Effect.Allow => "Ok", Core.Effect.Ask => "Warn", _ => "Err" };
            var who = r.Agent == "*" ? "any agent" : AgentName(r.Agent);
            var left = Lead(
                r.Agent == "*" ? T(" * ", "Dim", 14, true) : Logos.Badge(r.Agent, 26),
                Pad(Col(
                    Row(T(EffectNames.Label(r.Effect).ToUpperInvariant(), effBrush, 12, true, false), T($"  {who}", "Fg", 13, false, false)),
                    T(Describe(r), "Dim", 12)), 10, 0, 10, 0));
            Root.Children.Add(Card(Split(left, Btn("[ remove ]", () => Remove(rule.Id), "TermErr"))));
        }
    }

    private static string Describe(Rule r)
    {
        var idx = r.Pattern.IndexOf(':');
        var kind = idx > 0 ? r.Pattern[..idx] : "";
        var val = idx > 0 ? r.Pattern[(idx + 1)..] : r.Pattern;
        var what = kind switch { "net" => "website", "path" => "file", "bash" => "command", "tool" => "tool", _ => "anything" };
        var src = r.Source == "prompt" ? "from your answer" : "added by you";
        return $"{what}: {val}{(r.Exact ? "  (exact)" : "")}   ·   {src}, {r.Created:MMM d HH:mm}";
    }

    private List<string> Patterns()
    {
        var v = _value.Trim();
        if (v.Length == 0) throw new InvalidOperationException("Type what the rule should match.");
        switch (_kind)
        {
            case "website":
                if (Uri.TryCreate(v.Contains("://") ? v : "https://" + v, UriKind.Absolute, out var u)) v = u.Host;
                v = v.TrimStart('*', '.').ToLowerInvariant();
                return ["net:*" + v];
            case "file":
                var trimmed = v.TrimEnd('\\', '/');
                var isDir = System.IO.Directory.Exists(trimmed) || v.EndsWith('\\') || v.EndsWith('/');
                var p = isDir ? trimmed + "*" : v;
                return [("path:" + p.Replace('/', '\\')), ("path:" + p.Replace('\\', '/'))];
            case "command":
                return ["bash:" + (v.EndsWith('*') ? v : v + "*")];
            default:
                return ["tool:" + v];
        }
    }

    private void Add()
    {
        try
        {
            var pats = Patterns().Distinct().ToList();
            S.Store.Mutate(d => { foreach (var p in pats) d.Rules.Add(new Rule { Agent = _agent, Pattern = p, Effect = _effect, Source = "user" }); });
            _result = $"Added: {EffectNames.Label(_effect)} {(_agent == "*" ? "any agent" : AgentName(_agent))} -> {string.Join("  ", pats)}";
            _resultBrush = "Ok";
            _value = "";
        }
        catch (Exception ex) { _result = ex.Message; _resultBrush = "Err"; }
        Refresh();
    }

    private void TestIt()
    {
        try
        {
            var v = _value.Trim();
            if (v.Length == 0) throw new InvalidOperationException("Type something to test.");
            var (tool, input) = _kind switch
            {
                "website" => ("WebFetch", JsonSerializer.SerializeToElement(new { url = v.Contains("://") ? v : "https://" + v })),
                "file" => ("Read", JsonSerializer.SerializeToElement(new { file_path = v })),
                "command" => ("Bash", JsonSerializer.SerializeToElement(new { command = v })),
                _ => (v, JsonSerializer.SerializeToElement(new { })),
            };
            var agent = _agent == "*" ? "some-agent" : _agent;
            var d = S.Gate.Preview(agent, tool, input);
            var word = d.Effect switch { Core.Effect.Allow => "ALLOWED", Core.Effect.Ask => "ASKS YOU", _ => "BLOCKED" };
            _result = $"{(_agent == "*" ? "Any agent" : AgentName(_agent))} -> {Capabilities.Explain(tool, d.Capabilities)}:  {word}   ({d.Reason})";
            _resultBrush = d.Effect switch { Core.Effect.Allow => "Ok", Core.Effect.Ask => "Warn", _ => "Err" };
        }
        catch (Exception ex) { _result = ex.Message; _resultBrush = "Err"; }
        Refresh();
    }

    private void Remove(string id)
    {
        S.Store.Mutate(d => d.Rules.RemoveAll(r => r.Id == id));
        Refresh();
    }
}
