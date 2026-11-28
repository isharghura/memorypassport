using System.Windows;
using System.Windows.Controls;
using MemoryPassport.Core;
using static MemoryPassport.App.Ui;

namespace MemoryPassport.App;

public sealed class HomeView : View
{
    public HomeView(Services s) : base(s) { }

    protected override void Build()
    {
        Root.Children.Add(Header("home", "Every AI agent on this PC asks Memory Passport before it acts."));

        var pending = S.Gate.PendingCount;
        var profile = S.Store.Read(d => d.Profile);
        if (pending > 0)
            Root.Children.Add(Card(Row(T("! ", "Warn", 16, true), T($"{pending} request{(pending == 1 ? "" : "s")} waiting for your answer", "Warn", 15, true)), "Warn", "WarnBg"));
        else
            Root.Children.Add(Card(Col(
                Row(T("● ", "Ok", 16), T("Protection is ON", "Ok", 16, true)),
                Pad(T($"level: {profile}   ·   network ports open: 0   ·   receipts: {(AuditLog.Verify() == 0 ? "intact" : "MODIFIED")}", "Dim"), 0, 4, 0, 0)),
                "Line", "OkBg"));

        // today's numbers
        var today = S.Audit.Recent(1000).Where(e => e.At.LocalDateTime.Date == DateTime.Today).ToList();
        var allowed = today.Count(e => e.Decision == "allow");
        var blocked = today.Count - allowed;
        var asked = today.Count(e => e.Reason.StartsWith("you ", StringComparison.Ordinal) || e.Reason.StartsWith("no answer", StringComparison.Ordinal));
        var tiles = new UniformGrid3();
        tiles.Add(Tile(allowed.ToString(), "allowed today", "Ok"));
        tiles.Add(Tile(blocked.ToString(), "blocked today", "Err"));
        tiles.Add(Tile(asked.ToString(), "asked you today", "Warn"));
        Root.Children.Add(tiles.Panel);

        // agents
        Root.Children.Add(Label("your agents"));
        var agents = new WrapPanel();
        foreach (var a in AgentCatalog.All)
        {
            var (status, brush) = S.StatusOf(a);
            var tile = Card(Row(Logos.Badge(a.Id, 36), Pad(Col(T(a.Name, "Fg", 13, true, false), T(status, brush, 12, false, false)), 10, 0, 6, 0)));
            tile.Margin = new Thickness(0, 0, 10, 10);
            tile.Cursor = System.Windows.Input.Cursors.Hand;
            tile.MouseLeftButtonUp += (_, _) => S.Navigate("agents");
            agents.Children.Add(tile);
        }
        Root.Children.Add(agents);

        // recent
        Root.Children.Add(Label("last actions"));
        var recent = S.Audit.Recent(8).Reverse().ToList();
        if (recent.Count == 0) Root.Children.Add(T("Nothing yet. Connect an agent in the Agents section.", "Dim"));
        var list = new StackPanel();
        foreach (var e in recent) list.Children.Add(ActivityView.Line(e, compact: true));
        Root.Children.Add(Card(list));
        Root.Children.Add(Row(
            Btn("[ see all activity ]", () => S.Navigate("activity")),
            Btn("[ change permissions ]", () => S.Navigate("permissions")),
            Btn("[ test the safe box ]", () => S.Navigate("safebox"))));
    }

    private static Border Tile(string number, string label, string brush)
    {
        var c = Card(Col(T(number, brush, 28, true, false), T(label, "Dim", 12)));
        c.Margin = new Thickness(0, 0, 10, 10);
        return c;
    }

    /// <summary>Three equal columns.</summary>
    private sealed class UniformGrid3
    {
        public Grid Panel { get; } = new();
        private int _n;
        public UniformGrid3() { for (var i = 0; i < 3; i++) Panel.ColumnDefinitions.Add(new ColumnDefinition()); }
        public void Add(UIElement e) { Grid.SetColumn(e, _n++); Panel.Children.Add(e); }
    }
}
