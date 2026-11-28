using System.Windows;

namespace MemoryPassport.App;

public partial class App : Application
{
    private Mutex? _single;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        // One copy per user session. A second copy would fight over the pipe name.
        _single = new Mutex(true, @"Local\MemoryPassport.App.v1", out var first);
        if (!first)
        {
            MessageBox.Show("Memory Passport is already running. Press Ctrl+Alt+P to show it.", "Memory Passport");
            Shutdown();
            return;
        }
        var w = new MainWindow();
        MainWindow = w;
        w.Show();
    }

    protected override void OnExit(ExitEventArgs e)
    {
        _single?.Dispose();
        base.OnExit(e);
    }
}
