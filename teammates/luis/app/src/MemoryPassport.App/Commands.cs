using MemoryPassport.Core;

namespace MemoryPassport.App;

/// <summary>Terminal commands. Policy changes happen here, in the UI process, never over the pipe.</summary>
internal sealed class Commands
{
    private readonly Services _s;
    private readonly TerminalView _t;
    private readonly MainWindow _shell;

    public Commands(Services s, TerminalView t, MainWindow shell) { _s = s; _t = t; _shell = shell; }

    private void Out(string s) => _t.Print(s, "Fg");
    private void Dim(string s) => _t.Print(s, "Dim");
    private void Ok(string s) => _t.Print(s, "Ok");
    private void Warn(string s) => _t.Print(s, "Warn");

    public void Run(string line)
    {
        var a = Tokenize(line);
        if (a.Count == 0) return;
        switch (a[0].ToLowerInvariant())
        {
            case "help": Help(); break;
            case "status": Status(); break;
            case "agents": Agents(); break;
            case "rules": Rules(a.Count > 1 ? a[1] : null); break;
            case "allow": AddRule(a, Effect.Allow); break;
            case "ask": AddRule(a, Effect.Ask); break;
            case "deny": case "block": AddRule(a, Effect.Deny); break;
            case "unrule": Unrule(a); break;
            case "level": Level(a); break;
            case "mcp": Mcp(a); break;
            case "log": Log(a.Count > 1 && int.TryParse(a[1], out var n) ? n : 20); break;
            case "verify": Verify(); break;
            case "stealth": Stealth(a.Count > 1 ? a[1] : ""); break;
            case "go": if (a.Count > 1) _s.Navigate(a[1]); break;
            case "clear": _t.Clear(); break;
            case "hide": _shell.Hide(); break;
            case "quit": case "exit": _shell.Quit(); break;
            default: Warn($"unknown command '{a[0]}'. type 'help'"); break;
        }
    }

    private void Help()
    {
        Out("status                          pipe, ports, rules, pending");
        Out("agents                          agents that have asked");
        Out("level relaxed|balanced|strict   protection level for every agent");
        Out("rules [agent]                   custom rules");
        Out("allow|ask|block <agent|*> <pat> add a rule. patterns: tool:Bash  bash:git *  path:C:\\secret\\*  net:*linkedin.com");
        Out("unrule <id>                     remove a custom rule");
        Out("mcp [scan|import <n>|grant <agent> <n>|revoke <agent> <n>|rm <n>]");
        Out("log [n]  |  verify              receipts and their hash chain");
        Out("stealth on|off                  hide this window from screenshots and screen recording");
        Out("go home|agents|permissions|rules|connections|activity|safebox");
        Out("clear | hide | quit");
    }

    private void Status()
    {
        Out($"pipe:     \\\\.\\pipe\\{_s.Pipe.Name}   (your user only, network denied)");
        Out("ports:    none");
        Out($"data:     {Paths.DataDir}");
        Out($"level:    {_s.Store.Read(d => d.Profile)}   custom rules: {_s.Store.Read(d => d.Rules.Count)}   mcp: {_s.Store.Read(d => d.McpServers.Count)}");
        Out($"pending:  {_s.Gate.PendingCount}");
        Out($"safebox:  {(_s.Sandbox.GetStatus().Installed ? "installed" : "not installed")}");
        Out($"stealth:  {(_shell.Stealth ? "on" : "off")}");
    }

    private void Agents()
    {
        var agents = _s.Store.Read(d => d.Agents.OrderByDescending(x => x.LastSeen).ToList());
        if (agents.Count == 0) { Dim("no agent has asked yet"); return; }
        foreach (var x in agents) Out($"{x.Id,-16} requests {x.Requests,6}   last seen {x.LastSeen:yyyy-MM-dd HH:mm:ss}");
    }

    private void Level(List<string> a)
    {
        if (a.Count < 2 || !Presets.Profiles.Contains(a[1])) { Warn("usage: level relaxed|balanced|strict"); return; }
        _s.Store.Mutate(d => { d.Profile = a[1]; d.PresetLevels = Presets.Levels(a[1]); });
        Ok($"protection level: {a[1]}");
    }

    private void Rules(string? agent)
    {
        var rules = _s.Store.Read(d => d.Rules.Where(r => agent is null || r.Agent == "*" || r.Agent.Equals(agent, StringComparison.OrdinalIgnoreCase)).ToList());
        if (rules.Count == 0) Dim("no custom rules");
        foreach (var r in rules)
            _t.Print($"{r.Id}  {EffectNames.Label(r.Effect),-6}  {r.Agent,-14} {r.Pattern}{(r.Exact ? " (exact)" : "")}   [{r.Source}]",
                r.Effect switch { Effect.Allow => "Ok", Effect.Deny => "Err", _ => "Warn" });
        Dim("presets: see the Permissions section or 'level'. passwords/keys and Passport's own files are always blocked.");
    }

    private void AddRule(List<string> a, Effect effect)
    {
        if (a.Count < 3) { Warn($"usage: {a[0]} <agent|*> <pattern>"); return; }
        var pattern = string.Join(' ', a.Skip(2));
        if (!pattern.Contains(':') && pattern != "*") { Warn("pattern needs a prefix: tool: bash: path: net:"); return; }
        var rule = new Rule { Agent = a[1], Pattern = pattern, Effect = effect, Source = "user" };
        _s.Store.Mutate(d => d.Rules.Add(rule));
        Ok($"added {rule.Id}: {EffectNames.Label(effect)} {rule.Agent} {rule.Pattern}");
    }

    private void Unrule(List<string> a)
    {
        if (a.Count < 2) { Warn("usage: unrule <id>"); return; }
        var removed = 0;
        _s.Store.Mutate(d => removed = d.Rules.RemoveAll(r => r.Id == a[1]));
        if (removed > 0) Ok($"removed {a[1]}"); else Warn($"no rule {a[1]}");
    }

    private void Mcp(List<string> a)
    {
        var sub = a.Count > 1 ? a[1].ToLowerInvariant() : "list";
        switch (sub)
        {
            case "list":
                var list = _s.Store.Read(d => d.McpServers.ToList());
                if (list.Count == 0) { Dim("no MCP servers registered. try 'mcp scan'"); return; }
                foreach (var s in list) Out($"{s.Name,-20} {s.Url ?? s.Command}   agents: {(s.GrantedAgents.Count == 0 ? "none" : string.Join(",", s.GrantedAgents))}   [{s.Origin}]");
                break;
            case "scan":
                var found = McpImport.Scan();
                if (found.Count == 0) { Dim("no MCP servers found in agent configs"); return; }
                foreach (var f in found) Out($"{f.Source,-14} {f.Server.Name,-20} {f.Server.Url ?? f.Server.Command}");
                break;
            case "import":
                if (a.Count < 3) { Warn("usage: mcp import <name|all>"); return; }
                var all = McpImport.Scan();
                var pick = a[2] == "all" ? all : all.Where(f => f.Server.Name.Equals(a[2], StringComparison.OrdinalIgnoreCase)).ToList();
                var added = 0;
                _s.Store.Mutate(d => { foreach (var f in pick) if (!d.McpServers.Any(s => s.Name.Equals(f.Server.Name, StringComparison.OrdinalIgnoreCase))) { d.McpServers.Add(f.Server); added++; } });
                Ok($"imported {added}. off for every agent until 'mcp grant <agent> <name>'");
                break;
            case "grant":
            case "revoke":
                if (a.Count < 4) { Warn($"usage: mcp {sub} <agent> <server>"); return; }
                var ok = false;
                _s.Store.Mutate(d =>
                {
                    var s = d.McpServers.FirstOrDefault(x => x.Name.Equals(a[3], StringComparison.OrdinalIgnoreCase));
                    if (s is null) return;
                    ok = true;
                    s.GrantedAgents.RemoveAll(x => x.Equals(a[2], StringComparison.OrdinalIgnoreCase));
                    if (sub == "grant") s.GrantedAgents.Add(a[2]);
                });
                if (ok) Ok($"{sub}ed {a[2]} on {a[3]}"); else Warn($"no MCP server named {a[3]}");
                break;
            case "rm":
                if (a.Count < 3) { Warn("usage: mcp rm <name>"); return; }
                var n = 0;
                _s.Store.Mutate(d => n = d.McpServers.RemoveAll(s => s.Name.Equals(a[2], StringComparison.OrdinalIgnoreCase)));
                if (n > 0) Ok($"removed {a[2]}"); else Warn($"no MCP server named {a[2]}");
                break;
            default: Warn("mcp list|scan|import|grant|revoke|rm"); break;
        }
    }

    private void Log(int n)
    {
        foreach (var e in _s.Audit.Recent(n))
            _t.Print($"{e.At:MM-dd HH:mm:ss} {Ui.DecisionWord(e.Decision),-5} {e.Agent,-12} {e.Summary}   <- {e.Reason}   #{e.Hash}", Ui.DecisionBrush(e.Decision));
    }

    private void Verify()
    {
        var broken = AuditLog.Verify();
        if (broken == 0) Ok("receipts intact: hash chain verified");
        else _t.Print($"receipts were modified: chain breaks at line {broken}", "Err");
    }

    private void Stealth(string arg)
    {
        if (arg != "on" && arg != "off") { Out($"stealth is {(_shell.Stealth ? "on" : "off")}. usage: stealth on|off"); return; }
        if (_shell.SetStealth(arg == "on")) Ok(arg == "on" ? "hidden from screenshots and recordings (agents that look at your screen cannot see it)" : "visible to screenshots again");
        else Warn("Windows refused the display affinity change");
    }

    private static List<string> Tokenize(string s)
    {
        var res = new List<string>();
        var cur = new System.Text.StringBuilder();
        var inQ = false;
        foreach (var ch in s)
        {
            if (ch == '"') { inQ = !inQ; continue; }
            if (ch == ' ' && !inQ) { if (cur.Length > 0) { res.Add(cur.ToString()); cur.Clear(); } continue; }
            cur.Append(ch);
        }
        if (cur.Length > 0) res.Add(cur.ToString());
        return res;
    }
}
