using System.Media;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Threading;
using MemoryPassport.Core;

namespace MemoryPassport.App;

public partial class MainWindow : Window
{
    private const int HotkeyId = 0x4D50; // "MP"
    private static readonly (string id, string label)[] Sections =
    [
        ("home", "home"), ("agents", "agents"), ("permissions", "permissions"), ("rules", "custom rules"),
        ("connections", "connections"), ("activity", "activity"), ("safebox", "safe box"), ("terminal", "terminal"),
    ];

    internal Services S { get; }
    private readonly Dictionary<string, UIElement> _views = new();
    private readonly Dictionary<string, RadioButton> _nav = new();
    private readonly DispatcherTimer _tick = new() { Interval = TimeSpan.FromMilliseconds(250) };
    private System.Windows.Forms.NotifyIcon? _tray;
    private string _current = "home";
    private PendingApproval? _shown;
    private DateTime _armedAt;
    private bool _stealth;

    public MainWindow()
    {
        InitializeComponent();
        S = new Services { };
        S.Navigate = Navigate;

        foreach (var (id, label) in Sections)
        {
            var tb = new TextBlock { Text = "  " + label };
            var r = new RadioButton { Content = tb, Style = (Style)FindResource("Nav") };
            var sid = id; var l = label;
            r.Checked += (_, _) => { tb.Text = "> " + l; Show(sid); };
            r.Unchecked += (_, _) => tb.Text = "  " + l;
            _nav[id] = r;
            Nav.Children.Add(r);
        }

        S.Gate.ApprovalQueued += _ => Dispatcher.BeginInvoke(OnApprovalQueued);
        S.Gate.ApprovalsChanged += () => Dispatcher.BeginInvoke(RefreshApproval);
        S.Audit.Appended += e => Dispatcher.BeginInvoke(() => OnDecision(e));

        _tick.Tick += (_, _) => Tick();
        _tick.Start();

        Loaded += OnLoaded;
        PreviewKeyDown += OnPreviewKeyDown;
        Closing += (_, e) => { e.Cancel = true; Hide(); };
    }

    private void OnLoaded(object? sender, RoutedEventArgs e)
    {
        var hwnd = new WindowInteropHelper(this).Handle;
        HwndSource.FromHwnd(hwnd)?.AddHook(WndProc);
        var hotkeyOk = NativeMethods.RegisterHotKey(hwnd, HotkeyId, NativeMethods.MOD_CONTROL | NativeMethods.MOD_ALT | NativeMethods.MOD_NOREPEAT, (uint)KeyInterop.VirtualKeyFromKey(Key.P));
        SetupTray();
        S.Pipe.Start();

        StatusBar.Text = hotkeyOk ? "ready. agents talk to Passport through a private named pipe; no network ports are open." : "ready. Ctrl+Alt+P is taken by another app; use the tray icon.";
        if (S.Store.LoadWarning is not null) StatusBar.Text = "WARNING: " + S.Store.LoadWarning;
        if (AuditLog.Verify() > 0) StatusBar.Text = "WARNING: the receipts file was modified outside Passport (see activity > verify)";
        _nav["home"].IsChecked = true;
    }

    // ---------- navigation ----------

    public void Navigate(string target)
    {
        var id = target;
        if (target.StartsWith("rules:", StringComparison.Ordinal))
        {
            id = "rules";
            ((RulesView)GetView("rules")).FilterAgent(target[6..]);
        }
        if (!_nav.ContainsKey(id)) return;
        if (_nav[id].IsChecked == true) Show(id); else _nav[id].IsChecked = true;
    }

    private UIElement GetView(string id)
    {
        if (_views.TryGetValue(id, out var v)) return v;
        v = id switch
        {
            "agents" => new AgentsView(S),
            "permissions" => new PermissionsView(S),
            "rules" => new RulesView(S),
            "connections" => new ConnectionsView(S),
            "activity" => new ActivityView(S),
            "safebox" => new SafeBoxView(S),
            "terminal" => new TerminalView(S, this),
            _ => new HomeView(S),
        };
        _views[id] = v;
        return v;
    }

    private void Show(string id)
    {
        _current = id;
        var v = GetView(id);
        if (v is View view) view.Refresh();
        Page.Content = v;
    }

    private void OnDecision(AuditEntry e)
    {
        StatusBar.Text = $"{e.At.LocalDateTime:HH:mm:ss}  {Ui.DecisionWord(e.Decision)}  {Ui.AgentName(e.Agent)}: {e.Explain ?? e.Summary}   <- {e.Reason}";
        StatusBar.Foreground = Ui.B(Ui.DecisionBrush(e.Decision));
        if (_current is "home" or "activity" && ApprovalLayer.Visibility != Visibility.Visible && GetView(_current) is View v) v.Refresh();
    }

    // ---------- approvals ----------

    private void OnApprovalQueued()
    {
        ShowAndFocus();
        SystemSounds.Exclamation.Play();
        RefreshApproval();
    }

    private void RefreshApproval()
    {
        var p = S.Gate.Current;
        if (p is null)
        {
            ApprovalLayer.Visibility = Visibility.Collapsed;
            _shown = null;
            StatusDot.Fill = Ui.B("Ok");
            TitleState.Text = "protection: ON   ";
            TitleState.Foreground = Ui.B("Ok");
            if (_current is "home" or "activity" && GetView(_current) is View v) v.Refresh();
            return;
        }
        if (!ReferenceEquals(p, _shown))
        {
            _shown = p;
            _armedAt = DateTime.Now.AddMilliseconds(700); // no instant double-click approvals
            ApprovalBadge.Content = Logos.Badge(p.Agent, 52);
            var more = S.Gate.PendingCount > 1 ? $"  (+{S.Gate.PendingCount - 1} more)" : "";
            ApprovalWho.Text = $"{Ui.AgentName(p.Agent)} wants to{more}";
            ApprovalWhat.Text = p.Explain;
            ApprovalWhyBox.Visibility = p.UserPrompt is null ? Visibility.Collapsed : Visibility.Visible;
            ApprovalWhy.Text = p.UserPrompt is null ? "" : $"you asked it: \"{p.UserPrompt}\"";
            ApprovalArgs.Text = $"tool: {p.Tool}" + (p.ArgsPreview.Length > 0 ? "\n" + p.ArgsPreview : "");
            ApprovalDetail.Text = $"via {p.ClientProcess}   ·   checks: {string.Join("  ", p.Capabilities.Select(c => c.Length > 90 ? c[..90] + "..." : c))}";
        }
        ApprovalLayer.Visibility = Visibility.Visible;
        StatusDot.Fill = Ui.B("Warn");
        TitleState.Text = "waiting for you   ";
        TitleState.Foreground = Ui.B("Warn");
    }

    private void Tick()
    {
        var p = _shown;
        if (p is null || ApprovalLayer.Visibility != Visibility.Visible) return;
        var left = Limits.ApprovalTimeout - (DateTimeOffset.Now - p.Asked);
        var frac = Math.Clamp(left.TotalSeconds / Limits.ApprovalTimeout.TotalSeconds, 0, 1);
        ApprovalBar.Width = 596 * frac;
        ApprovalTimer.Text = $"blocks itself in {Math.Max(0, (int)left.TotalSeconds)}s if you do nothing";
        var armed = DateTime.Now >= _armedAt;
        BtnAllowOnce.IsEnabled = BtnAllowAlways.IsEnabled = BtnBlock.IsEnabled = BtnBlockAlways.IsEnabled = armed;
    }

    private void Answer(bool allow, bool remember)
    {
        if (DateTime.Now < _armedAt) return;
        S.Gate.Resolve(allow, remember);
    }

    private void AllowOnce_Click(object sender, RoutedEventArgs e) => Answer(true, false);
    private void AllowAlways_Click(object sender, RoutedEventArgs e) => Answer(true, true);
    private void Block_Click(object sender, RoutedEventArgs e) => Answer(false, false);
    private void BlockAlways_Click(object sender, RoutedEventArgs e) => Answer(false, true);

    private void OnPreviewKeyDown(object sender, KeyEventArgs e)
    {
        if (ApprovalLayer.Visibility == Visibility.Visible && Keyboard.FocusedElement is not TextBox && Keyboard.Modifiers == ModifierKeys.None)
        {
            switch (e.Key)
            {
                case Key.Y: Answer(true, false); e.Handled = true; return;
                case Key.A: Answer(true, true); e.Handled = true; return;
                case Key.N: Answer(false, false); e.Handled = true; return;
                case Key.D: Answer(false, true); e.Handled = true; return;
            }
        }
        if (e.Key == Key.Escape && ApprovalLayer.Visibility != Visibility.Visible) { Hide(); e.Handled = true; }
    }

    // ---------- window plumbing ----------

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == NativeMethods.WM_HOTKEY && wParam.ToInt32() == HotkeyId)
        {
            if (IsVisible && IsActive) Hide(); else ShowAndFocus();
            handled = true;
        }
        return IntPtr.Zero;
    }

    internal void ShowAndFocus()
    {
        Show();
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        Topmost = true;
        Activate();
    }

    private void SetupTray()
    {
        var menu = new System.Windows.Forms.ContextMenuStrip();
        menu.Items.Add("Open Memory Passport", null, (_, _) => Dispatcher.Invoke(ShowAndFocus));
        menu.Items.Add("Quit (agents will be blocked)", null, (_, _) => Dispatcher.Invoke(Quit));
        _tray = new System.Windows.Forms.NotifyIcon
        {
            Icon = System.Drawing.SystemIcons.Shield,
            Text = "Memory Passport: protecting your agents",
            Visible = true,
            ContextMenuStrip = menu,
        };
        _tray.MouseClick += (_, e) => { if (e.Button == System.Windows.Forms.MouseButtons.Left) Dispatcher.Invoke(ShowAndFocus); };
    }

    internal bool SetStealth(bool on)
    {
        var hwnd = new WindowInteropHelper(this).Handle;
        var ok = NativeMethods.SetWindowDisplayAffinity(hwnd, on ? NativeMethods.WDA_EXCLUDEFROMCAPTURE : NativeMethods.WDA_NONE);
        if (ok) _stealth = on;
        return ok;
    }

    internal bool Stealth => _stealth;

    private void TitleBar_MouseDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ButtonState == MouseButtonState.Pressed) DragMove();
    }

    private void Hide_Click(object sender, RoutedEventArgs e) => Hide();

    private void Minimize_Click(object sender, RoutedEventArgs e) => WindowState = WindowState.Minimized;

    internal void Quit()
    {
        S.Pipe.Stop();
        S.Store.Flush();
        if (_tray is not null) { _tray.Visible = false; _tray.Dispose(); }
        NativeMethods.UnregisterHotKey(new WindowInteropHelper(this).Handle, HotkeyId);
        Application.Current.Shutdown();
    }
}
