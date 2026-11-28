using System.IO;
using MemoryPassport.Core;

namespace MemoryPassport.App;

/// <summary>Everything the sections share. Created once by the main window.</summary>
public sealed class Services
{
    public PolicyStore Store { get; } = new();
    public AuditLog Audit { get; } = new();
    public SandboxService Sandbox { get; } = new();
    public Gatekeeper Gate { get; }
    public PipeServer Pipe { get; }
    public string HookExe => Path.Combine(AppContext.BaseDirectory, "MemoryPassport.Hook.exe");

    /// <summary>Set by the main window; sections call it to jump to another section.</summary>
    public Action<string> Navigate { get; set; } = _ => { };

    public Services()
    {
        Gate = new Gatekeeper(Store, Audit);
        Pipe = new PipeServer(Gate.Handle);
    }

    public (string text, string brush) StatusOf(AgentProfile a)
    {
        var installed = AgentCatalog.IsInstalled(a);
        return a.Kind switch
        {
            ConnectKind.ClaudeCode or ConnectKind.GeminiCli when AgentCatalog.IsConnected(a) => ("connected", "Ok"),
            ConnectKind.ClaudeCode or ConnectKind.GeminiCli when installed => ("installed, not connected", "Warn"),
            ConnectKind.ClaudeCode or ConnectKind.GeminiCli => ("not installed", "Dim"),
            ConnectKind.Manual when installed => ("installed, connect by hand", "Warn"),
            ConnectKind.Manual => ("not installed", "Dim"),
            _ => ("use the Safe box", "Accent"),
        };
    }
}
