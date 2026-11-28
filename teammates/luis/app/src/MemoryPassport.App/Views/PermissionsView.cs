using System.Windows;
using System.Windows.Controls;
using MemoryPassport.Core;
using static MemoryPassport.App.Ui;

namespace MemoryPassport.App;

/// <summary>The preset, plain-language permissions every agent gets.</summary>
public sealed class PermissionsView : View
{
    private static readonly Dictionary<string, (string title, string about)> ProfileText = new()
    {
        ["relaxed"] = ("Relaxed", "Fewer questions. Still asks before messages, money and installs."),
        ["balanced"] = ("Balanced", "Asks before changes, commands, the web and messages. Blocks spending money."),
        ["strict"] = ("Strict", "Asks before almost everything. Blocks deleting, messaging, spending and installs."),
    };

    public PermissionsView(Services s) : base(s) { }

    protected override void Build()
    {
        Root.Children.Add(Header("permissions", "What any agent may do on this computer. Pick a level, then fine-tune each line."));

        var (profile, levels) = S.Store.Read(d => (d.Profile, new Dictionary<string, Effect>(d.PresetLevels)));

        // profile picker
        var picker = new WrapPanel();
        foreach (var p in Presets.Profiles)
            picker.Children.Add(Chip(ProfileText[p].title, "profile", profile == p, () => SetProfile(p)));
        if (profile == "custom") picker.Children.Add(Pad(T("(custom mix)", "Warn", 12), 4, 4, 0, 0));
        var about = ProfileText.TryGetValue(profile, out var pt) ? pt.about : "You changed individual lines below.";
        Root.Children.Add(Card(Col(T("Protection level", "Fg", 14, true), Pad(picker, 0, 8, 0, 0), T(about, "Dim"))));

        Root.Children.Add(Label("what agents can do"));
        foreach (var c in Presets.Categories)
        {
            var current = levels.TryGetValue(c.Id, out var e) ? e : c.Balanced;
            var left = Lead(
                Tag(c.Tag),
                Pad(Col(T(c.Title, "Fg", 14, true), T(c.Description, "Dim", 12)), 12, 0, 12, 0));
            var cat = c;
            Root.Children.Add(Card(Split(left, Segments("cat-" + c.Id, current, eff => SetLevel(cat.Id, eff)))));
        }

        Root.Children.Add(Label("always protected"));
        Root.Children.Add(Card(Split(
            Lead(Tag("key"), Pad(Col(T(Presets.SecretsTitle, "Fg", 14, true), T(Presets.SecretsDescription, "Dim", 12)), 12, 0, 12, 0)),
            T("ALWAYS BLOCKED", "Err", 12, true, false)), "Line", "ErrBg"));
        Root.Children.Add(Card(Split(
            Lead(Tag("mp"), Pad(Col(T("Memory Passport itself", "Fg", 14, true), T("No agent can change Passport's settings, rules or receipts.", "Dim", 12)), 12, 0, 12, 0)),
            T("ALWAYS BLOCKED", "Err", 12, true, false)), "Line", "ErrBg"));

        Root.Children.Add(Pad(T("Need an exception for one agent or one website? Use Custom rules.", "Dim"), 0, 6, 0, 6));
        Root.Children.Add(Row(Btn("[ custom rules ]", () => S.Navigate("rules"))));
    }

    private static Border Tag(string tag) => new()
    {
        Width = 44, Height = 30, CornerRadius = new CornerRadius(4), BorderThickness = new Thickness(1),
        BorderBrush = B("Line"), Background = B("Bg"), VerticalAlignment = VerticalAlignment.Center,
        Child = new TextBlock { Text = tag, Foreground = B("Accent"), FontFamily = Mono, FontSize = 12, FontWeight = FontWeights.Bold, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center },
    };

    private void SetProfile(string p)
    {
        S.Store.Mutate(d => { d.Profile = p; d.PresetLevels = Presets.Levels(p); });
        Dispatcher.BeginInvoke(Refresh);
    }

    private void SetLevel(string id, Effect e)
    {
        S.Store.Mutate(d =>
        {
            d.PresetLevels[id] = e;
            d.Profile = Presets.Profiles.FirstOrDefault(p => Presets.Categories.All(c => d.PresetLevels.GetValueOrDefault(c.Id, c.Balanced) == Presets.For(c, p))) ?? "custom";
        });
        Dispatcher.BeginInvoke(Refresh);
    }
}
