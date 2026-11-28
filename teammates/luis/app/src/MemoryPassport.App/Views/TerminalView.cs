using System.Collections.ObjectModel;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace MemoryPassport.App;

public sealed record TermLine(string Text, Brush Brush);

/// <summary>The original command line, for people who prefer typing.</summary>
public sealed class TerminalView : UserControl
{
    private readonly ObservableCollection<TermLine> _lines = new();
    private readonly ScrollViewer _scroll;
    private readonly TextBox _input;
    private readonly List<string> _history = new();
    private int _pos;
    private readonly Commands _commands;

    public TerminalView(Services s, MainWindow shell)
    {
        _commands = new Commands(s, this, shell);
        var items = new ItemsControl { ItemsSource = _lines };
        var factory = new FrameworkElementFactory(typeof(TextBlock));
        factory.SetBinding(TextBlock.TextProperty, new System.Windows.Data.Binding("Text"));
        factory.SetBinding(TextBlock.ForegroundProperty, new System.Windows.Data.Binding("Brush"));
        factory.SetValue(TextBlock.TextWrappingProperty, TextWrapping.Wrap);
        factory.SetValue(TextBlock.FontFamilyProperty, Ui.Mono);
        factory.SetValue(TextBlock.MarginProperty, new Thickness(0, 1, 0, 1));
        items.ItemTemplate = new DataTemplate { VisualTree = factory };
        _scroll = new ScrollViewer { Content = items, Margin = new Thickness(20, 16, 12, 6), VerticalScrollBarVisibility = ScrollBarVisibility.Auto };

        _input = new TextBox { Background = Brushes.Transparent, BorderThickness = new Thickness(0), Foreground = Ui.B("Fg"), CaretBrush = Ui.B("Fg"), FontFamily = Ui.Mono, FontSize = 13, VerticalAlignment = VerticalAlignment.Center };
        _input.PreviewKeyDown += OnKey;
        var prompt = new DockPanel { Margin = new Thickness(20, 0, 20, 0) };
        prompt.Children.Add(Ui.T("passport> ", "Ok", 13, false, false));
        prompt.Children.Add(_input);
        var bar = new Border { Height = 38, Background = new SolidColorBrush(Color.FromRgb(0x0A, 0x0D, 0x12)), BorderBrush = Ui.B("Line"), BorderThickness = new Thickness(0, 1, 0, 0), Child = prompt };

        var dock = new DockPanel();
        DockPanel.SetDock(bar, Dock.Bottom);
        dock.Children.Add(bar);
        dock.Children.Add(_scroll);
        Content = dock;

        Print("Memory Passport terminal. Type 'help'.", "Dim");
        IsVisibleChanged += (_, _) => { if (IsVisible) Dispatcher.BeginInvoke(() => _input.Focus()); };
    }

    public void Print(string text, string brush = "Fg")
    {
        _lines.Add(new TermLine(text, Ui.B(brush)));
        while (_lines.Count > 1500) _lines.RemoveAt(0);
        _scroll.ScrollToEnd();
    }

    public void Clear() => _lines.Clear();

    private void OnKey(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter)
        {
            var text = _input.Text.Trim();
            _input.Clear();
            if (text.Length == 0) return;
            _history.Add(text); _pos = _history.Count;
            Print("passport> " + text, "Accent");
            try { _commands.Run(text); } catch (Exception ex) { Print("error: " + ex.Message, "Err"); }
            e.Handled = true;
        }
        else if (e.Key == Key.Up && _history.Count > 0)
        {
            _pos = Math.Max(0, _pos - 1); _input.Text = _history[_pos]; _input.CaretIndex = _input.Text.Length; e.Handled = true;
        }
        else if (e.Key == Key.Down && _history.Count > 0)
        {
            _pos = Math.Min(_history.Count, _pos + 1); _input.Text = _pos < _history.Count ? _history[_pos] : ""; _input.CaretIndex = _input.Text.Length; e.Handled = true;
        }
    }
}
