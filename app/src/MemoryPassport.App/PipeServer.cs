using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using Microsoft.Win32.SafeHandles;
using MemoryPassport.Core;

namespace MemoryPassport.App;

/// <summary>
/// Named pipe server. No TCP port is opened.
/// Security: DACL grants only the current user; network logons (S-1-5-2) are explicitly denied,
/// so the pipe cannot be reached over SMB from another machine. Requests are size-limited and query-only.
/// </summary>
public sealed class PipeServer
{
    private const int MaxInstances = 8;
    private readonly Func<CheckRequest, int, string, Task<CheckResponse>> _handler;
    private readonly CancellationTokenSource _cts = new();
    public string Name { get; } = PipeNames.ForCurrentUser();

    public PipeServer(Func<CheckRequest, int, string, Task<CheckResponse>> handler) => _handler = handler;

    public void Start()
    {
        for (var i = 0; i < MaxInstances; i++) _ = Task.Run(() => AcceptLoop(_cts.Token));
    }

    public void Stop() => _cts.Cancel();

    private static PipeSecurity BuildSecurity()
    {
        var me = WindowsIdentity.GetCurrent().User ?? throw new InvalidOperationException("No user SID");
        var ps = new PipeSecurity();
        ps.SetOwner(me);
        ps.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null), PipeAccessRights.FullControl, AccessControlType.Deny));
        ps.AddAccessRule(new PipeAccessRule(me, PipeAccessRights.ReadWrite | PipeAccessRights.CreateNewInstance | PipeAccessRights.Synchronize, AccessControlType.Allow));
        return ps;
    }

    private async Task AcceptLoop(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            NamedPipeServerStream? pipe = null;
            try
            {
                pipe = NamedPipeServerStreamAcl.Create(Name, PipeDirection.InOut, MaxInstances, PipeTransmissionMode.Byte,
                    PipeOptions.Asynchronous, 0, 0, BuildSecurity());
                await pipe.WaitForConnectionAsync(ct);
                await Handle(pipe, ct);
            }
            catch (OperationCanceledException) { break; }
            catch (Exception ex) { Debug.WriteLine("pipe: " + ex.Message); await Task.Delay(200, CancellationToken.None); }
            finally { pipe?.Dispose(); }
        }
    }

    private async Task Handle(NamedPipeServerStream pipe, CancellationToken ct)
    {
        var pid = 0;
        if (GetNamedPipeClientProcessId(pipe.SafePipeHandle, out var raw)) pid = (int)raw;
        var procName = "?";
        try { procName = Process.GetProcessById(pid).ProcessName; } catch { }

        var line = await ReadLineLimited(pipe, Limits.MaxRequestBytes, ct);
        CheckResponse resp;
        if (line is null)
        {
            resp = new CheckResponse { Decision = "deny", Reason = "Memory Passport: malformed or oversized request" };
        }
        else
        {
            CheckRequest? req = null;
            try { req = JsonSerializer.Deserialize<CheckRequest>(line, Json.Options); } catch (JsonException) { }
            resp = req is null
                ? new CheckResponse { Decision = "deny", Reason = "Memory Passport: unreadable request" }
                : await _handler(req, pid, procName);
        }
        var bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(resp, Json.Options) + "\n");
        await pipe.WriteAsync(bytes, ct);
        await pipe.FlushAsync(ct);
        try { pipe.WaitForPipeDrain(); } catch { }
    }

    private static async Task<string?> ReadLineLimited(Stream s, int max, CancellationToken ct)
    {
        var buf = new MemoryStream();
        var one = new byte[4096];
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));
        while (true)
        {
            int n;
            try { n = await s.ReadAsync(one, timeout.Token); }
            catch (OperationCanceledException) { return null; }
            if (n == 0) break;
            var nl = Array.IndexOf(one, (byte)'\n', 0, n);
            buf.Write(one, 0, nl >= 0 ? nl : n);
            if (buf.Length > max) return null;
            if (nl >= 0) break;
        }
        return buf.Length == 0 ? null : Encoding.UTF8.GetString(buf.ToArray());
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out uint clientProcessId);
}
