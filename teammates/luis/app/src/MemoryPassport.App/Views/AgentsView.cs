using System.Windows;
using System.Windows.Controls;
using MemoryPassport.Core;
using static MemoryPassport.App.Ui;

namespace MemoryPassport.App;

public sealed class AgentsView : View
{
    private string _message = "";
    private string _messageBrush = "Dim";

    public AgentsView(Services s) : base(s) { }

    protected override void Build()
    {
        Root.Children.Add(Header("agents", "Connect your AI apps. A connected agent asks Memory Passport before every action."));
        if (_message.Length > 0) Root.Children.Add(Card(T(_message, _messageBrush), _messageBrush == "Err" ? "Err" : "Line"));

        var stats = S.Store.Read(d => d.Agents.ToDictionary(a => a.Id, a => a));
        foreach (var a in AgentCatalog.All)
        {
            var (status, brush) = S.StatusOf(a);
            var info = Col(
                Row(T(a.Name, "Fg", 15, true, false), Pad(T("by " + a.Maker, "Dim", 12, false, false), 8, 0, 0, 0)),
                Pad(T(a.About, "Dim"), 0, 3, 0, 0),
                Pad(Row(T("status: ", "Dim", 12), T(status, brush, 12, true),
                    T(stats.TryGetValue(a.Id, out var st) ? $"   ·   {st.Requests} request{(st.Requests == 1 ? "" : "s")}, last {st.LastSeen:MMM d HH:mm}" : "", "Dim", 12)), 0, 6, 0, 0));

            var buttons = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 10, 0, 0) };
            switch (a.Kind)
            {
                case ConnectKind.ClaudeCode:
                case ConnectKind.GeminiCli:
                    if (AgentCatalog.IsConnected(a)) buttons.Children.Add(Btn("[ disconnect ]", () => Disconnect(a), "TermErr"));
                    else buttons.Children.Add(Btn("[ connect ]", () => Connect(a), "TermOk"));
                    break;
                case ConnectKind.Manual:
                    buttons.Children.Add(Btn("[ copy setup ]", () => CopySetup(a), "Term", "Copies the hook settings to paste into the agent's settings file"));
                    break;
                case ConnectKind.SandboxOnly:
                    buttons.Children.Add(Btn("[ open the safe box ]", () => S.Navigate("safebox"), "TermWarn"));
                    break;
            }
            buttons.Children.Add(Btn("[ its rules ]", () => S.Navigate("rules:" + a.Id), "TermLink"));

            var body = new Grid();
            body.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            body.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            var badge = Logos.Badge(a.Id, 48);
            badge.VerticalAlignment = VerticalAlignment.Top;
            var right = Col(info, buttons);
            right.Margin = new Thickness(14, 0, 0, 0);
            Grid.SetColumn(right, 1);
            body.Children.Add(badge);
            body.Children.Add(right);
            Root.Children.Add(Card(body));
        }

        Root.Children.Add(Card(Col(
            T("Any other app", "Fg", 15, true),
            Pad(T("Apps that cannot be connected (desktop agents, scripts, anything you do not trust) can run inside the Safe box: no internet, no access to your files.", "Dim"), 0, 3, 0, 8),
            Row(Btn("[ open the safe box ]", () => S.Navigate("safebox"))))));
    }

    private void Connect(AgentProfile a)
    {
        var ok = MessageBox.Show(
            $"{a.Name} will ask Memory Passport before every action, in every folder.\n\n" +
            "If Memory Passport is closed, it cannot act until you open Passport again. That is on purpose: safe by default.\n\n" +
            $"A backup of {a.SettingsPath} is saved first. Continue?",
            "Connect " + a.Name, MessageBoxButton.YesNo, MessageBoxImage.Question);
        if (ok != MessageBoxResult.Yes) return;
        try { _message = AgentCatalog.Connect(a, S.HookExe); _messageBrush = "Ok"; }
        catch (Exception ex) { _message = "Could not connect: " + ex.Message; _messageBrush = "Err"; }
        Refresh();
    }

    private void Disconnect(AgentProfile a)
    {
        try { _message = AgentCatalog.Disconnect(a); _messageBrush = "Warn"; }
        catch (Exception ex) { _message = "Could not disconnect: " + ex.Message; _messageBrush = "Err"; }
        Refresh();
    }

    private void CopySetup(AgentProfile a)
    {
        var json = "{\n  \"hooks\": {\n    \"PreToolUse\": [\n      { \"matcher\": \"*\", \"hooks\": [ { \"type\": \"command\", \"command\": "
                   + System.Text.Json.JsonSerializer.Serialize(AgentCatalog.HookCommand(a, S.HookExe)) + ", \"timeout\": 150 } ] }\n    ]\n  }\n}\n";
        Clipboard.SetText(json);
        _message = $"Copied. Paste it into {a.Name}'s settings (Grok Build reads ~/.grok/hooks/*.json and also .claude/settings.json in a project).";
        _messageBrush = "Ok";
        Refresh();
    }
}
