using System.Collections.ObjectModel;
using System.Media;
using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using MemoryPassport.Core;

namespace MemoryPassport.App;

public sealed record TermLine(string Text, Brush Brush);

public partial class MainWindow : Window
{
    private const int HotkeyId = 0x4D50; // "MP"
    private readonly ObservableCollection<TermLine> _lines = new();
    private readonly List<string> _history = new();
    private int _historyPos;
    private readonly DispatcherTimer _tick = new() { Interval = TimeSpan.FromSeconds(1) };

    internal PolicyStore Store { get; }
    internal AuditLog Audit { get; }
    internal Gatekeeper Gate { get; }
    internal PipeServer Pipe { get; }
    private readonly Commands _commands;
    private bool _stealth;

    public MainWindow()
    {
        InitializeComponent();
        Output.ItemsSource = _lines;

        Store = new PolicyStore();
        Audit = new AuditLog();
        Gate = new Gatekeeper(Store, Audit);
        Pipe = new PipeServer(Gate.Handle);
        _commands = new Commands(this);

        Gate.ApprovalQueued += _ => Dispatcher.BeginInvoke(OnApprovalQueued);
        Gate.ApprovalsChanged += () => Dispatcher.BeginInvoke(RefreshApproval);
        Gate.Decided += e => Dispatcher.BeginInvoke(() =>
            Print($"{e.At:HH:mm:ss} {(e.Decision == "allow" ? "ALLOW" : "DENY ")} {e.Agent,-12} {e.Summary}   <- {e.Reason}",
                e.Decision == "allow" ? Brush("Ok") : Brush("Err")));

        _tick.Tick += (_, _) => RefreshApproval();
        _tick.Start();

        Loaded += OnLoaded;
        PreviewKeyDown += OnPreviewKeyDown;
        Closing += (_, e) => { e.Cancel = true; Hide(); };
    }

    private void OnLoaded(object? sender, RoutedEventArgs e)
    {
        var area = SystemParameters.WorkArea;
        Left = area.Right - Width - 24;
        Top = area.Top + 24;

        var hwnd = new WindowInteropHelper(this).Handle;
        HwndSource.FromHwnd(hwnd)?.AddHook(WndProc);
        var hotkeyOk = NativeMethods.RegisterHotKey(hwnd, HotkeyId, NativeMethods.MOD_CONTROL | NativeMethods.MOD_ALT | NativeMethods.MOD_NOREPEAT, (uint)KeyInterop.VirtualKeyFromKey(Key.P));

        Pipe.Start();
        Print("Memory Passport: every agent asks here before it acts.", Brush("Fg"));
        Print($"listening on named pipe \\\\.\\pipe\\{Pipe.Name}  (your user only, network denied, no TCP ports)", Brush("Dim"));
        if (!hotkeyOk) Print("could not register Ctrl+Alt+P (another app uses it); use the window instead", Brush("Warn"));
        if (Store.LoadWarning is not null) Print("WARNING: " + Store.LoadWarning, Brush("Err"));
        var broken = AuditLog.Verify();
        if (broken > 0) Print($"WARNING: audit log hash chain breaks at line {broken} (someone edited it)", Brush("Err"));
        Print("type 'help' for commands", Brush("Dim"));
        Input.Focus();
    }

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
        Input.Focus();
    }

    private void OnApprovalQueued()
    {
        ShowAndFocus();
        SystemSounds.Exclamation.Play();
        RefreshApproval();
    }

    private void RefreshApproval()
    {
        var p = Gate.Current;
        if (p is null) { ApprovalPanel.Visibility = Visibility.Collapsed; StatusDot.Fill = Brush("Ok"); return; }
        var left = Limits.ApprovalTimeout - (DateTimeOffset.Now - p.Asked);
        ApprovalPanel.Visibility = Visibility.Visible;
        StatusDot.Fill = Brush("Warn");
        var more = Gate.PendingCount > 1 ? $"   (+{Gate.PendingCount - 1} more waiting)" : "";
        ApprovalTitle.Text = $"{p.Agent} wants to: {p.Summary}{more}";
        ApprovalDetail.Text = $"via {p.ClientProcess}   capabilities: {string.Join(", ", p.Capabilities)}";
        ApprovalKeys.Text = $"[y] allow once   [a] always allow   [n] deny   [d] always deny      auto-deny in {Math.Max(0, (int)left.TotalSeconds)}s";
    }

    private void OnPreviewKeyDown(object sender, KeyEventArgs e)
    {
        // Approval keys work only when the command line is empty, so typing commands never answers a prompt by accident.
        if (Gate.Current is not null && Input.Text.Length == 0 && Keyboard.Modifiers == ModifierKeys.None)
        {
            bool? allow = null; var remember = false;
            switch (e.Key)
            {
                case Key.Y: allow = true; break;
                case Key.A: allow = true; remember = true; break;
                case Key.N: allow = false; break;
                case Key.D: allow = false; remember = true; break;
            }
            if (allow is not null)
            {
                Gate.Resolve(allow.Value, remember);
                e.Handled = true;
                return;
            }
        }

        if (e.Key == Key.Enter)
        {
            var text = Input.Text.Trim();
            Input.Clear();
            if (text.Length > 0)
            {
                _history.Add(text);
                _historyPos = _history.Count;
                Print("passport> " + text, Brush("Accent"));
                try { _commands.Run(text); }
                catch (Exception ex) { Print("error: " + ex.Message, Brush("Err")); }
            }
            e.Handled = true;
        }
        else if (e.Key == Key.Up && _history.Count > 0)
        {
            _historyPos = Math.Max(0, _historyPos - 1);
            Input.Text = _history[_historyPos]; Input.CaretIndex = Input.Text.Length; e.Handled = true;
        }
        else if (e.Key == Key.Down && _history.Count > 0)
        {
            _historyPos = Math.Min(_history.Count, _historyPos + 1);
            Input.Text = _historyPos < _history.Count ? _history[_historyPos] : ""; Input.CaretIndex = Input.Text.Length; e.Handled = true;
        }
        else if (e.Key == Key.Escape)
        {
            Hide(); e.Handled = true;
        }
    }

    internal void Print(string text, Brush brush)
    {
        _lines.Add(new TermLine(text, brush));
        while (_lines.Count > 1500) _lines.RemoveAt(0);
        OutputScroll.ScrollToEnd();
    }

    internal void ClearOutput() => _lines.Clear();

    internal bool SetStealth(bool on)
    {
        var hwnd = new WindowInteropHelper(this).Handle;
        var ok = NativeMethods.SetWindowDisplayAffinity(hwnd, on ? NativeMethods.WDA_EXCLUDEFROMCAPTURE : NativeMethods.WDA_NONE);
        if (ok) _stealth = on;
        return ok;
    }

    internal bool Stealth => _stealth;

    internal Brush Brush(string key) => (Brush)FindResource(key);

    private void TitleBar_MouseDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ButtonState == MouseButtonState.Pressed) DragMove();
    }

    private void Hide_Click(object sender, RoutedEventArgs e) => Hide();

    internal void Quit()
    {
        Pipe.Stop();
        var hwnd = new WindowInteropHelper(this).Handle;
        NativeMethods.UnregisterHotKey(hwnd, HotkeyId);
        Application.Current.Shutdown();
    }
}
