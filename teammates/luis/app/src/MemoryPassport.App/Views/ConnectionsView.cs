using System.Windows;
using System.Windows.Controls;
using MemoryPassport.Core;
using static MemoryPassport.App.Ui;

namespace MemoryPassport.App;

/// <summary>MCP servers: find the ones your agents already use, register them, decide which agent may use which.</summary>
public sealed class ConnectionsView : View
{
    private List<McpImport.Found>? _found;
    private string _msg = "";
    private string _msgBrush = "Dim";

    public ConnectionsView(Services s) : base(s) { }

    protected override void Build()
    {
        Root.Children.Add(Header("connections", "Tools your agents plug into (MCP servers). A registered server is off for every agent until you switch it on."));
        if (_msg.Length > 0) Root.Children.Add(Card(T(_msg, _msgBrush)));

        Root.Children.Add(Row(
            Btn("[ find servers my agents use ]", Scan, "TermOk", "Reads Claude Code, Claude Desktop, Gemini CLI, Cursor and Grok configs. Read-only; tokens are never copied."),
            Btn("[ + add a server ]", () => { _showAdd = !_showAdd; Refresh(); })));

        if (_showAdd) Root.Children.Add(AddForm());

        if (_found is not null)
        {
            Root.Children.Add(Label($"found in your agents ({_found.Count})"));
            if (_found.Count == 0) Root.Children.Add(T("None of your agents has MCP servers configured.", "Dim"));
            var registered = S.Store.Read(d => d.McpServers.Select(m => m.Name).ToHashSet(StringComparer.OrdinalIgnoreCase));
            foreach (var f in _found)
            {
                var item = f;
                var left = Col(
                    Row(T(f.Server.Name, "Fg", 14, true, false), Pad(T("in " + f.Source, "Dim", 12, false, false), 8, 0, 0, 0)),
                    T(Describe(f.Server) + (f.Server.EnvKeys.Count > 0 ? $"   ·   needs {string.Join(", ", f.Server.EnvKeys)} (values not read)" : ""), "Dim", 12));
                UIElement right = registered.Contains(f.Server.Name) ? T("registered", "Ok", 12, true, false) : Btn("[ register ]", () => Import(item), "TermOk");
                Root.Children.Add(Card(Split(left, right)));
            }
        }

        Root.Children.Add(Label("registered servers"));
        var servers = S.Store.Read(d => d.McpServers.Select(m => (m.Name, m.Origin, Desc: Describe(m), Granted: m.GrantedAgents.ToList())).ToList());
        if (servers.Count == 0) Root.Children.Add(T("Nothing registered yet.", "Dim"));
        foreach (var s in servers)
        {
            var name = s.Name;
            var toggles = new WrapPanel { Margin = new Thickness(0, 8, 0, 0) };
            toggles.Children.Add(Pad(T("may use it:", "Dim", 12, false, false), 0, 4, 8, 0));
            foreach (var a in AgentCatalog.All)
            {
                var on = s.Granted.Contains(a.Id, StringComparer.OrdinalIgnoreCase);
                var id = a.Id;
                var b = Btn((on ? "[x] " : "[ ] ") + a.Name, () => Toggle(name, id, !on), on ? "TermOk" : "Term");
                b.Margin = new Thickness(0, 0, 6, 6);
                toggles.Children.Add(b);
            }
            Root.Children.Add(Card(Col(
                Split(Col(T(s.Name, "Fg", 14, true), T($"{s.Desc}   ·   {s.Origin}", "Dim", 12)), Btn("[ remove ]", () => Remove(name), "TermErr")),
                toggles)));
        }
    }

    private bool _showAdd;
    private string _newName = "", _newTarget = "";

    private UIElement AddForm()
    {
        var name = Box(width: 200); name.Text = _newName; name.TextChanged += (_, _) => _newName = name.Text;
        var target = Box(width: 440); target.Text = _newTarget; target.TextChanged += (_, _) => _newTarget = target.Text;
        return Card(Col(
            T("name", "Dim", 12), Pad(Row(name), 0, 4, 0, 8),
            T("command to start it, or its https:// address", "Dim", 12), Pad(Row(target), 0, 4, 0, 4),
            Pad(T("example: npx -y @modelcontextprotocol/server-filesystem C:\\Projects", "Dim", 12), 0, 0, 0, 10),
            Row(Btn("[ add ]", Add, "TermOk"))));
    }

    private static string Describe(McpServerEntry s) => s.Url ?? $"{s.Command} {string.Join(' ', s.Args)}".Trim();

    private void Scan()
    {
        _found = McpImport.Scan();
        _msg = "";
        Refresh();
    }

    private void Import(McpImport.Found f)
    {
        S.Store.Mutate(d => { if (!d.McpServers.Any(m => m.Name.Equals(f.Server.Name, StringComparison.OrdinalIgnoreCase))) d.McpServers.Add(f.Server); });
        _msg = $"Registered {f.Server.Name}. It is off for every agent until you switch it on below.";
        _msgBrush = "Ok";
        Refresh();
    }

    private void Add()
    {
        var name = _newName.Trim();
        var target = _newTarget.Trim();
        if (name.Length == 0 || target.Length == 0) { _msg = "Give the server a name and a command or https:// address."; _msgBrush = "Err"; Refresh(); return; }
        var e = new McpServerEntry { Name = name, Origin = "manual" };
        if (Uri.TryCreate(target, UriKind.Absolute, out var u) && (u.Scheme == "http" || u.Scheme == "https"))
        {
            if (u.Scheme != "https") { _msg = "Remote servers must use https://"; _msgBrush = "Err"; Refresh(); return; }
            e.Url = target;
        }
        else
        {
            var parts = target.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            e.Command = parts[0];
            e.Args = parts.Skip(1).ToList();
        }
        S.Store.Mutate(d => { d.McpServers.RemoveAll(m => m.Name.Equals(name, StringComparison.OrdinalIgnoreCase)); d.McpServers.Add(e); });
        _newName = _newTarget = "";
        _showAdd = false;
        _msg = $"Registered {name}.";
        _msgBrush = "Ok";
        Refresh();
    }

    private void Toggle(string server, string agent, bool on)
    {
        S.Store.Mutate(d =>
        {
            var s = d.McpServers.FirstOrDefault(m => m.Name == server);
            if (s is null) return;
            s.GrantedAgents.RemoveAll(a => a.Equals(agent, StringComparison.OrdinalIgnoreCase));
            if (on) s.GrantedAgents.Add(agent);
        });
        Refresh();
    }

    private void Remove(string server)
    {
        S.Store.Mutate(d => d.McpServers.RemoveAll(m => m.Name == server));
        Refresh();
    }
}
