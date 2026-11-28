using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using MemoryPassport.Core;

namespace MemoryPassport.App;

/// <summary>Small builders so every section shares the same terminal look.</summary>
internal static class Ui
{
    public static Brush B(string key) => (Brush)Application.Current.FindResource(key);
    public static FontFamily Mono => (FontFamily)Application.Current.FindResource("Mono");

    public static TextBlock T(string text, string brush = "Fg", double size = 13, bool bold = false, bool wrap = true) => new()
    {
        Text = text, Foreground = B(brush), FontFamily = Mono, FontSize = size,
        FontWeight = bold ? FontWeights.Bold : FontWeights.Normal,
        TextWrapping = wrap ? TextWrapping.Wrap : TextWrapping.NoWrap,
        VerticalAlignment = VerticalAlignment.Center,
    };

    public static UIElement Header(string section, string subtitle)
    {
        var s = new StackPanel { Margin = new Thickness(0, 0, 0, 16) };
        var h = new TextBlock { FontFamily = Mono, FontSize = 20, FontWeight = FontWeights.Bold };
        h.Inlines.Add(new System.Windows.Documents.Run("> ") { Foreground = B("Ok") });
        h.Inlines.Add(new System.Windows.Documents.Run(section) { Foreground = B("Fg") });
        s.Children.Add(h);
        s.Children.Add(Pad(T(subtitle, "Dim"), 0, 4, 0, 0));
        return s;
    }

    public static TextBlock Label(string text) => Pad(T(text.ToUpperInvariant(), "Dim", 11, bold: true), 0, 14, 0, 6);

    public static Border Card(UIElement child, string border = "Line", string bg = "Panel") => new()
    {
        Background = B(bg), BorderBrush = B(border), BorderThickness = new Thickness(1),
        CornerRadius = new CornerRadius(6), Padding = new Thickness(14, 12, 14, 12), Margin = new Thickness(0, 0, 0, 10),
        Child = child,
    };

    public static Button Btn(string label, Action onClick, string style = "Term", string? tip = null)
    {
        var b = new Button { Content = label, Style = (Style)Application.Current.FindResource(style) };
        if (tip is not null) b.ToolTip = tip;
        b.Click += (_, _) => onClick();
        return b;
    }

    public static RadioButton Chip(string label, string group, bool isChecked, Action onChecked, UIElement? icon = null)
    {
        object content = label;
        if (icon is not null)
        {
            var sp = new StackPanel { Orientation = Orientation.Horizontal };
            sp.Children.Add(icon);
            sp.Children.Add(Pad(new TextBlock { Text = label, VerticalAlignment = VerticalAlignment.Center }, 6, 0, 0, 0));
            content = sp;
        }
        var r = new RadioButton { Content = content, GroupName = group, IsChecked = isChecked, Style = (Style)Application.Current.FindResource("Chip") };
        r.Checked += (_, _) => onChecked();
        return r;
    }

    /// <summary>[Allow][Ask me][Block] selector.</summary>
    public static StackPanel Segments(string group, Effect current, Action<Effect> onChange)
    {
        var sp = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
        foreach (var (e, label, brush) in new[] { (Effect.Allow, "Allow", "Ok"), (Effect.Ask, "Ask me", "Warn"), (Effect.Deny, "Block", "Err") })
        {
            var r = new RadioButton { Content = label, GroupName = group, IsChecked = e == current, Tag = B(brush), Style = (Style)Application.Current.FindResource("Seg") };
            var effect = e;
            r.Checked += (_, _) => onChange(effect);
            sp.Children.Add(r);
        }
        return sp;
    }

    /// <summary>A fixed element on the left and wrapping content filling the rest.</summary>
    public static DockPanel Lead(UIElement left, UIElement rest)
    {
        var d = new DockPanel();
        DockPanel.SetDock(left, Dock.Left);
        d.Children.Add(left);
        d.Children.Add(rest);
        return d;
    }

    public static StackPanel Row(params UIElement[] items)
    {
        var sp = new StackPanel { Orientation = Orientation.Horizontal };
        foreach (var i in items) sp.Children.Add(i);
        return sp;
    }

    public static WrapPanel Wrap(params UIElement[] items)
    {
        var wp = new WrapPanel();
        foreach (var i in items) wp.Children.Add(i);
        return wp;
    }

    public static StackPanel Col(params UIElement[] items)
    {
        var sp = new StackPanel();
        foreach (var i in items) sp.Children.Add(i);
        return sp;
    }

    public static T Pad<T>(T e, double l, double t, double r, double b) where T : FrameworkElement
    {
        e.Margin = new Thickness(l, t, r, b);
        return e;
    }

    public static TextBox Box(string placeholderTip = "", double width = double.NaN) => new()
    {
        Style = (Style)Application.Current.FindResource("TermBox"), Width = width, ToolTip = string.IsNullOrEmpty(placeholderTip) ? null : placeholderTip,
    };

    /// <summary>Two columns: content on the left, a control on the right.</summary>
    public static Grid Split(UIElement left, UIElement right)
    {
        var g = new Grid();
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(left, 0);
        Grid.SetColumn(right, 1);
        g.Children.Add(left);
        g.Children.Add(right);
        return g;
    }

    public static string AgentName(string id) => AgentCatalog.Find(id)?.Name ?? id;

    public static string DecisionWord(string decision) => decision == "allow" ? "ALLOW" : "BLOCK";
    public static string DecisionBrush(string decision) => decision == "allow" ? "Ok" : "Err";
}

/// <summary>Every section is a scrollable page rebuilt by Refresh().</summary>
public abstract class View : UserControl
{
    protected readonly Services S;
    protected readonly StackPanel Root = new() { Margin = new Thickness(26, 22, 26, 26) };

    protected View(Services s)
    {
        S = s;
        Content = new ScrollViewer { Content = Root, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled };
    }

    public void Refresh()
    {
        Root.Children.Clear();
        Build();
    }

    protected abstract void Build();
}
