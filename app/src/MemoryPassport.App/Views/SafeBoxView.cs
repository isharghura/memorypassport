using System.Diagnostics;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using static MemoryPassport.App.Ui;

namespace MemoryPassport.App;

/// <summary>The OS-level sandbox, explained for people who do not know what a sandbox is.</summary>
public sealed class SafeBoxView : View
{
    private bool _busy;
    private string _busyText = "";
    private string _log = "";
    private List<SandboxCheck>? _checks;
    private string? _ranAs;
    private string _runTarget = "powershell";
    private string _custom = "";

    public SafeBoxView(Services s) : base(s) { }

    protected override void Build()
    {
        Root.Children.Add(Header("safe box", "A separate Windows account for apps you do not fully trust, like Muse. Windows itself enforces it: no internet, none of your files."));
        var st = S.Sandbox.GetStatus();

        // status
        if (st.Installed)
        {
            Root.Children.Add(Card(Col(
                Row(T("● ", "Ok", 16), T("Safe box is installed", "Ok", 15, true)),
                Pad(T($"account: {st.User}   ·   firewall rules: {st.FirewallRules}   ·   protected folders: {st.ProtectedFolders}", "Dim", 12), 0, 4, 0, 0),
                T($"workspace (the only folder it can write): {st.Workspace}", "Dim", 12),
                Pad(Row(
                    Btn("[ open workspace ]", () => Process.Start("explorer.exe", st.Workspace), "TermLink"),
                    Btn("[ uninstall ]", Uninstall, "TermErr", "Removes the account, its firewall rules and its settings (one admin prompt)")), 0, 8, 0, 0)), "Line", "OkBg"));
        }
        else
        {
            Root.Children.Add(Card(Col(
                Row(T("○ ", "Dim", 16), T("Safe box is not installed", "Fg", 15, true)),
                Pad(T("Installing adds one hidden Windows account and three firewall rules that apply only to that account. Nothing of yours is changed or deleted, a backup is made first, and if your own internet stops working it undoes itself.", "Dim"), 0, 4, 0, 8),
                Row(Btn(_busy ? "[ working... ]" : "[ install the safe box (admin) ]", Install, "TermOk")))));
        }
        if (_busy) Root.Children.Add(T(_busyText, "Warn"));

        if (st.Installed)
        {
            // test
            Root.Children.Add(Label("prove it"));
            var test = Col(
                T("Runs a fake rogue agent inside the box and shows what it could and could not do.", "Dim"),
                Pad(Row(Btn(_busy ? "[ testing... ]" : "[ run safety test ]", Test, "TermOk")), 0, 8, 0, 0));
            if (_checks is not null)
            {
                if (_ranAs is not null) test.Children.Add(Pad(T($"ran as {_ranAs}", "Dim", 12), 0, 10, 0, 4));
                foreach (var c in _checks)
                {
                    var (mark, brush) = c.Pass ? ("[ok]  ", "Ok") : c.KnownGap ? ("[gap] ", "Warn") : ("[!!]  ", "Err");
                    test.Children.Add(Row(T(mark, brush, 13, true, false), T(c.Label, c.Pass ? "Fg" : brush, 13, false, false)));
                }
            }
            Root.Children.Add(Card(test));

            // run
            Root.Children.Add(Label("open a program inside the box"));
            var targets = new WrapPanel();
            targets.Children.Add(Chip("PowerShell", "box-run", _runTarget == "powershell", () => _runTarget = "powershell"));
            targets.Children.Add(Chip("Command Prompt", "box-run", _runTarget == "cmd", () => _runTarget = "cmd"));
            targets.Children.Add(Chip("Other program", "box-run", _runTarget == "custom", () => _runTarget = "custom"));
            var custom = Box(width: 460);
            custom.Text = _custom;
            custom.TextChanged += (_, _) => _custom = custom.Text;
            Root.Children.Add(Card(Col(
                T("The window opens on your screen, but the program runs as the box account. Try reaching a website from it.", "Dim"),
                Pad(targets, 0, 8, 0, 4),
                T("other program (full path; must be outside your user folder, e.g. under C:\\Program Files):", "Dim", 12),
                Pad(Row(custom), 0, 4, 0, 8),
                Row(Btn("[ run in safe box ]", Run, "TermWarn")))));

            // gaps
            Root.Children.Add(Label("known gaps (being honest)"));
            Root.Children.Add(Card(Col(
                Lead(T("[gap] ", "Warn", 13, true, false), T("Local services on this PC (localhost) are reachable from the box. Windows Firewall does not filter local traffic; closing this needs a WFP filter (next step).", "Fg")),
                Pad(Lead(T("[gap] ", "Warn", 13, true, false), T("Folders that Windows shares with every account (for example a Desktop opened to all users) are visible to the box. The button below blocks the box from those folders only; your own access does not change.", "Fg")), 0, 6, 0, 0),
                Pad(Row(Btn("[ hide shared folders from the box (admin) ]", Protect, "TermWarn")), 0, 10, 0, 0))));
        }

        if (_log.Length > 0)
        {
            Root.Children.Add(Label("last admin action log"));
            Root.Children.Add(Card(T(_log, "Dim", 11)));
        }
    }

    private async void Install() => await Elevated("mp-setup.ps1", "", "Installing... accept the Windows admin prompt.");
    private async void Uninstall()
    {
        if (MessageBox.Show("Remove the Safe box account, its firewall rules and its saved credential?\nThe workspace folder is kept.", "Uninstall safe box", MessageBoxButton.YesNo) != MessageBoxResult.Yes) return;
        await Elevated("mp-uninstall.ps1", "", "Uninstalling... accept the Windows admin prompt.");
    }
    private async void Protect() => await Elevated("mp-protect.ps1", "", "Scanning your folders... accept the Windows admin prompt. Large folders can take a minute.");

    private async Task Elevated(string script, string args, string busyText)
    {
        if (_busy) return;
        _busy = true; _busyText = busyText; _checks = null; Refresh();
        try { var (_, log) = await S.Sandbox.RunElevated(script, args); _log = log.Trim(); }
        finally { _busy = false; Refresh(); }
    }

    private async void Test()
    {
        if (_busy) return;
        _busy = true; _busyText = "Testing: a fake agent is trying to escape the box (about 20 seconds)..."; Refresh();
        try
        {
            var (checks, ranAs, error) = await S.Sandbox.Test();
            _checks = checks; _ranAs = ranAs;
            _log = error ?? "";
        }
        finally { _busy = false; Refresh(); }
    }

    private void Run()
    {
        try
        {
            var me = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            var sys = Environment.GetFolderPath(Environment.SpecialFolder.System);
            switch (_runTarget)
            {
                case "powershell":
                    var banner = "$Host.UI.RawUI.WindowTitle = 'MEMORY PASSPORT SAFE BOX'; " +
                                 "Write-Host ''; Write-Host '  You are inside the Memory Passport safe box as' $env:USERNAME -ForegroundColor Green; " +
                                 "Write-Host '  Try:  curl.exe -m 5 https://www.linkedin.com' -ForegroundColor DarkGray; " +
                                 $"Write-Host '  Try:  dir \"{me}\\Documents\"' -ForegroundColor DarkGray; Write-Host ''";
                    S.Sandbox.RunInBox(Path.Combine(sys, @"WindowsPowerShell\v1.0\powershell.exe"), $"-NoExit -NoLogo -Command \"{banner.Replace("\"", "\\\"")}\"");
                    break;
                case "cmd":
                    S.Sandbox.RunInBox(Path.Combine(sys, "cmd.exe"), "/k title MEMORY PASSPORT SAFE BOX && echo You are inside the Memory Passport safe box as %USERNAME%");
                    break;
                default:
                    var path = _custom.Trim().Trim('"');
                    if (!File.Exists(path)) throw new InvalidOperationException("Give the full path to a program (.exe).");
                    S.Sandbox.RunInBox(path, "");
                    break;
            }
            _log = "";
        }
        catch (Exception ex) { _log = "Could not start it: " + ex.Message; }
        Refresh();
    }
}
