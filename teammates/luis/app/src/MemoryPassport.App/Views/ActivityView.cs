using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;
using MemoryPassport.Core;
using static MemoryPassport.App.Ui;

namespace MemoryPassport.App;

/// <summary>Receipts: every decision, newest first, with a tamper-evident hash chain.</summary>
public sealed class ActivityView : View
{
    private string _filter = "all";
    private string _verify = "";

    public ActivityView(Services s) : base(s) { }

    protected override void Build()
    {
        Root.Children.Add(Header("activity", "Every decision, with a receipt. Receipts are chained, so editing or deleting one is detectable."));

        var filters = new WrapPanel();
        foreach (var (id, label) in new[] { ("all", "all"), ("allow", "allowed"), ("deny", "blocked"), ("asked", "asked you") })
        {
            var f = id;
            filters.Children.Add(Chip(label, "act-filter", _filter == id, () => { _filter = f; Refresh(); }));
        }
        Root.Children.Add(Split(filters, Row(
            Btn("[ verify receipts ]", Verify, "Term", "Re-reads the receipt file and checks the hash chain"),
            Btn("[ open folder ]", () => Process.Start("explorer.exe", Paths.DataDir), "TermLink"))));
        if (_verify.Length > 0) Root.Children.Add(Pad(T(_verify, _verify.StartsWith("Intact") ? "Ok" : "Err"), 0, 0, 0, 8));

        var entries = S.Audit.Recent(400).AsEnumerable().Reverse();
        entries = _filter switch
        {
            "allow" => entries.Where(e => e.Decision == "allow"),
            "deny" => entries.Where(e => e.Decision != "allow"),
            "asked" => entries.Where(e => e.Reason.StartsWith("you ", StringComparison.Ordinal) || e.Reason.StartsWith("no answer", StringComparison.Ordinal)),
            _ => entries,
        };
        var list = new StackPanel();
        foreach (var e in entries.Take(200)) list.Children.Add(Line(e, compact: false));
        if (list.Children.Count == 0) list.Children.Add(T("Nothing here yet.", "Dim"));
        Root.Children.Add(Card(list));
    }

    private void Verify()
    {
        var broken = AuditLog.Verify();
        _verify = broken == 0 ? "Intact: every receipt matches the chain." : $"MODIFIED: the chain breaks at line {broken} of audit.jsonl.";
        Refresh();
    }

    /// <summary>One receipt line, shared with the home page.</summary>
    public static UIElement Line(AuditEntry e, bool compact)
    {
        var g = new Grid { Margin = new Thickness(0, 3, 0, 3) };
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(compact ? 62 : 110) });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(30) });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(62) });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        var time = T(compact ? e.At.LocalDateTime.ToString("HH:mm:ss") : e.At.LocalDateTime.ToString("MMM d HH:mm:ss"), "Dim", 12, false, false);
        var badge = Logos.Badge(e.Agent, 20);
        badge.HorizontalAlignment = HorizontalAlignment.Left;
        var word = T(DecisionWord(e.Decision), DecisionBrush(e.Decision), 12, true, false);
        var text = e.Explain ?? e.Summary;
        var body = compact
            ? T($"{AgentName(e.Agent)}: {text}", "Fg", 12, false, false)
            : (UIElement)Col(T($"{AgentName(e.Agent)}: {text}", "Fg", 12), T($"{e.Summary}   <- {e.Reason}   #{e.Hash}", "Dim", 11));
        if (body is TextBlock tb) tb.TextTrimming = TextTrimming.CharacterEllipsis;

        UIElement[] cells = [time, badge, word, body];
        for (var i = 0; i < cells.Length; i++) { Grid.SetColumn(cells[i], i); g.Children.Add(cells[i]); }
        return g;
    }
}
