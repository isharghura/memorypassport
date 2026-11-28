using System.IO;
using MemoryPassport.Core;

namespace MemoryPassport.App;

/// <summary>Terminal commands. All policy changes happen here, in the UI process, never over the pipe.</summary>
internal sealed class Commands
{
    private readonly MainWindow _w;
    public Commands(MainWindow w) => _w = w;

    private void Out(string s) => _w.Print(s, _w.Brush("Fg"));
    private void Dim(string s) => _w.Print(s, _w.Brush("Dim"));
    private void Ok(string s) => _w.Print(s, _w.Brush("Ok"));
    private void Warn(string s) => _w.Print(s, _w.Brush("Warn"));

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
            case "deny": AddRule(a, Effect.Deny); break;
            case "unrule": Unrule(a); break;
            case "mcp": Mcp(a); break;
            case "log": Log(a.Count > 1 && int.TryParse(a[1], out var n) ? n : 20); break;
            case "verify": Verify(); break;
            case "connect": Connect(a.Count > 1 ? a[1] : ""); break;
            case "stealth": Stealth(a.Count > 1 ? a[1] : ""); break;
            case "clear": _w.ClearOutput(); break;
            case "hide": _w.Hide(); break;
            case "quit": case "exit": _w.Quit(); break;
            default: Warn($"unknown command '{a[0]}'. type 'help'"); break;
        }
    }

    private void Help()
    {
        Out("agents                         agents that have asked, with request counts");
        Out("rules [agent]                  show rules (most specific wins; ties go to the stricter)");
        Out("allow|ask|deny <agent|*> <pat> add a rule. patterns: tool:Bash  bash:git *  path:C:\\secret\\*  net:*linkedin.com");
        Out("unrule <id>                    remove a rule");
        Out("mcp                            MCP servers registered in Passport");
        Out("mcp scan                       MCP servers your agents already have configured (read-only)");
        Out("mcp import <name|all>          register servers found by scan (no tokens are copied)");
        Out("mcp add <name> <cmd> [args]    register a stdio server     mcp add <name> https://...  remote server");
        Out("mcp grant|revoke <agent> <mcp> which agents may use which server");
        Out("mcp rm <name>                  unregister");
        Out("log [n]                        last n decisions (receipts)");
        Out("verify                         check the receipts hash chain");
        Out("connect <claude-code|gemini-cli|grok-build>   hook config to paste into that agent");
        Out("stealth on|off                 hide this window from screenshots and screen recording");
        Out("status | clear | hide | quit");
        Dim("when an agent asks: [y] once  [a] always  [n] deny  [d] always deny  (empty command line only)");
    }

    private void Status()
    {
        Out($"pipe:      \\\\.\\pipe\\{_w.Pipe.Name}");
        Out($"data:      {Paths.DataDir}");
        Out($"rules:     {_w.Store.Read(d => d.Rules.Count)}   agents: {_w.Store.Read(d => d.Agents.Count)}   mcp: {_w.Store.Read(d => d.McpServers.Count)}");
        Out($"pending:   {_w.Gate.PendingCount}");
        Out($"stealth:   {(_w.Stealth ? "on" : "off")}");
        Out("ports:     none (named pipe only)");
    }

    private void Agents()
    {
        var agents = _w.Store.Read(d => d.Agents.OrderByDescending(x => x.LastSeen).ToList());
        if (agents.Count == 0) { Dim("no agent has asked yet. use 'connect <agent>' to hook one up"); return; }
        foreach (var x in agents) Out($"{x.Id,-16} requests {x.Requests,6}   last seen {x.LastSeen:yyyy-MM-dd HH:mm:ss}");
    }

    private void Rules(string? agent)
    {
        var rules = _w.Store.Read(d => d.Rules.Where(r => agent is null || r.Agent == "*" || r.Agent.Equals(agent, StringComparison.OrdinalIgnoreCase)).ToList());
        foreach (var r in rules)
        {
            var brush = r.Effect switch { Effect.Allow => _w.Brush("Ok"), Effect.Deny => _w.Brush("Err"), _ => _w.Brush("Warn") };
            _w.Print($"{r.Id}  {r.Effect.ToString().ToLowerInvariant(),-5}  {r.Agent,-14} {r.Pattern}   [{r.Source}]", brush);
        }
        Dim("always protected, no rule can override: Memory Passport's own files");
    }

    private void AddRule(List<string> a, Effect effect)
    {
        if (a.Count < 3) { Warn($"usage: {a[0]} <agent|*> <pattern>"); return; }
        var pattern = string.Join(' ', a.Skip(2));
        if (!pattern.Contains(':') && pattern != "*") { Warn("pattern needs a prefix: tool: bash: path: net:"); return; }
        var rule = new Rule { Agent = a[1], Pattern = pattern, Effect = effect, Source = "user" };
        _w.Store.Mutate(d => d.Rules.Add(rule));
        Ok($"added {rule.Id}: {effect.ToString().ToLowerInvariant()} {rule.Agent} {rule.Pattern}");
    }

    private void Unrule(List<string> a)
    {
        if (a.Count < 2) { Warn("usage: unrule <id>"); return; }
        var removed = 0;
        _w.Store.Mutate(d => removed = d.Rules.RemoveAll(r => r.Id == a[1]));
        if (removed > 0) Ok($"removed {a[1]}"); else Warn($"no rule {a[1]}");
    }

    private void Mcp(List<string> a)
    {
        var sub = a.Count > 1 ? a[1].ToLowerInvariant() : "list";
        switch (sub)
        {
            case "list":
                var list = _w.Store.Read(d => d.McpServers.ToList());
                if (list.Count == 0) { Dim("no MCP servers registered. try 'mcp scan'"); return; }
                foreach (var s in list) Out($"{s.Name,-20} {Describe(s)}   agents: {(s.GrantedAgents.Count == 0 ? "none" : string.Join(",", s.GrantedAgents))}   [{s.Origin}]");
                break;
            case "scan":
                var found = McpImport.Scan();
                if (found.Count == 0) { Dim("no MCP servers found in Claude Code, Claude Desktop, Gemini CLI, Cursor or Grok configs"); return; }
                foreach (var f in found) Out($"{f.Source,-14} {f.Server.Name,-20} {Describe(f.Server)}{(f.Server.EnvKeys.Count > 0 ? "   env: " + string.Join(",", f.Server.EnvKeys) + " (values not read)" : "")}");
                Dim("register them with 'mcp import <name>' or 'mcp import all'");
                break;
            case "import":
                if (a.Count < 3) { Warn("usage: mcp import <name|all>"); return; }
                var all = McpImport.Scan();
                var pick = a[2] == "all" ? all : all.Where(f => f.Server.Name.Equals(a[2], StringComparison.OrdinalIgnoreCase)).ToList();
                var added = 0;
                _w.Store.Mutate(d =>
                {
                    foreach (var f in pick)
                    {
                        if (d.McpServers.Any(s => s.Name.Equals(f.Server.Name, StringComparison.OrdinalIgnoreCase))) continue;
                        d.McpServers.Add(f.Server); added++;
                    }
                });
                Ok($"imported {added} server(s). no agent can use them until you 'mcp grant <agent> <name>'");
                break;
            case "add":
                if (a.Count < 4) { Warn("usage: mcp add <name> <command> [args...]  or  mcp add <name> https://..."); return; }
                var entry = new McpServerEntry { Name = a[2], Origin = "manual" };
                if (Uri.TryCreate(a[3], UriKind.Absolute, out var u) && (u.Scheme == "http" || u.Scheme == "https"))
                {
                    if (u.Scheme != "https") { Warn("remote MCP servers must use https"); return; }
                    entry.Url = a[3];
                }
                else { entry.Command = a[3]; entry.Args = a.Skip(4).ToList(); }
                _w.Store.Mutate(d => { d.McpServers.RemoveAll(s => s.Name.Equals(entry.Name, StringComparison.OrdinalIgnoreCase)); d.McpServers.Add(entry); });
                Ok($"registered {entry.Name}: {Describe(entry)}");
                break;
            case "grant":
            case "revoke":
                if (a.Count < 4) { Warn($"usage: mcp {sub} <agent> <server>"); return; }
                var ok = false;
                _w.Store.Mutate(d =>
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
                _w.Store.Mutate(d => n = d.McpServers.RemoveAll(s => s.Name.Equals(a[2], StringComparison.OrdinalIgnoreCase)));
                if (n > 0) Ok($"removed {a[2]}"); else Warn($"no MCP server named {a[2]}");
                break;
            default: Warn("mcp list|scan|import|add|grant|revoke|rm"); break;
        }
    }

    private static string Describe(McpServerEntry s) =>
        s.Url is not null ? s.Url : $"{s.Command} {string.Join(' ', s.Args)}".Trim();

    private void Log(int n)
    {
        foreach (var e in _w.Audit.Recent(n))
            _w.Print($"{e.At:MM-dd HH:mm:ss} {e.Decision.ToUpperInvariant(),-5} {e.Agent,-12} {e.Summary}   <- {e.Reason}   #{e.Hash}",
                e.Decision == "allow" ? _w.Brush("Ok") : _w.Brush("Err"));
    }

    private void Verify()
    {
        var broken = AuditLog.Verify();
        if (broken == 0) Ok("receipts intact: hash chain verified");
        else _w.Print($"receipts were modified: chain breaks at line {broken}", _w.Brush("Err"));
    }

    private void Connect(string agent)
    {
        var hook = HookPath();
        var cmd = $"\\\"{hook.Replace("\\", "\\\\")}\\\"";
        switch (agent)
        {
            case "claude-code":
                Out("add to ~/.claude/settings.json (or a project's .claude/settings.json):");
                Out("{ \"hooks\": { \"PreToolUse\": [ { \"matcher\": \"*\", \"hooks\": [ {");
                Out($"    \"type\": \"command\", \"command\": \"{cmd} --agent claude-code --format claude\",");
                Out("    \"timeout\": 150, \"onFailure\": \"block\" } ] } ] } }");
                Dim("onFailure=block makes Claude Code deny the call if the hook itself cannot run (fail-closed)");
                break;
            case "gemini-cli":
                Out("add to ~/.gemini/settings.json:");
                Out("{ \"hooks\": { \"BeforeTool\": [ { \"matcher\": \".*\", \"hooks\": [ {");
                Out($"    \"name\": \"memory-passport\", \"type\": \"command\", \"command\": \"{cmd} --agent gemini-cli --format gemini\",");
                Out("    \"timeout\": 150000 } ] } ] } }");
                break;
            case "grok-build":
                Out("add to ~/.grok/hooks/memory-passport.json (Grok Build also reads .claude/settings.json):");
                Out("{ \"hooks\": { \"PreToolUse\": [ { \"matcher\": \"*\", \"hooks\": [ {");
                Out($"    \"type\": \"command\", \"command\": \"{cmd} --agent grok-build --format claude\", \"timeout\": 150 }} ] }} ] }} }}");
                break;
            default:
                Warn("usage: connect claude-code | gemini-cli | grok-build");
                Dim("Muse and other apps without hooks go through the sandbox instead (coming next)");
                return;
        }
        Dim("Passport does not edit agent configs by itself yet; paste it where you want it");
    }

    private static string HookPath()
    {
        var local = Path.Combine(AppContext.BaseDirectory, "MemoryPassport.Hook.exe");
        return File.Exists(local) ? local : "MemoryPassport.Hook.exe";
    }

    private void Stealth(string arg)
    {
        if (arg != "on" && arg != "off") { Out($"stealth is {(_w.Stealth ? "on" : "off")}. usage: stealth on|off"); return; }
        if (_w.SetStealth(arg == "on")) Ok(arg == "on" ? "hidden from screenshots and recordings (agents that look at your screen cannot see it)" : "visible to screenshots again");
        else Warn("Windows refused the display affinity change");
    }

    /// <summary>Splits on spaces, keeps "quoted strings" together.</summary>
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
