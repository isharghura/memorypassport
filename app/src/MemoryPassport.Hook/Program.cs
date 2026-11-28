using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using MemoryPassport.Core;

// Hook client that agent harnesses run before every tool call.
//   MemoryPassport.Hook.exe --agent claude-code --format claude
// Reads the harness's hook JSON on stdin, asks the Memory Passport app over its named pipe,
// prints the decision in the harness's format. FAIL-CLOSED: if the app is not running or
// anything goes wrong, the call is denied.

var agent = Arg("--agent") ?? "unknown";
var format = (Arg("--format") ?? "claude").ToLowerInvariant();

string decision = "deny";
string reason = "Memory Passport is not running or did not answer, so the call is blocked (fail-closed). Start Memory Passport and retry.";

try
{
    Console.InputEncoding = Encoding.UTF8;
    var stdin = await ReadLimited(Console.OpenStandardInput(), Limits.MaxRequestBytes);
    using var doc = JsonDocument.Parse(stdin);
    var root = doc.RootElement;

    var req = new CheckRequest
    {
        Agent = agent,
        Event = Str(root, "hook_event_name", "hookEventName") ?? "",
        Tool = Str(root, "tool_name", "toolName") ?? "unknown",
        ToolInput = Elem(root, "tool_input", "toolInput")?.Clone(),
        Cwd = Str(root, "cwd"),
        Session = Str(root, "session_id", "sessionId"),
    };

    using var pipe = new NamedPipeClientStream(".", PipeNames.ForCurrentUser(), PipeDirection.InOut,
        PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly); // CurrentUserOnly: refuse a pipe owned by another user
    using (var cts = new CancellationTokenSource(Limits.ClientConnectTimeout))
        await pipe.ConnectAsync(cts.Token);

    var line = JsonSerializer.Serialize(req, Json.Options) + "\n";
    await pipe.WriteAsync(Encoding.UTF8.GetBytes(line));
    await pipe.FlushAsync();

    using var reader = new StreamReader(pipe, Encoding.UTF8);
    using var wait = new CancellationTokenSource(Limits.ApprovalTimeout + TimeSpan.FromSeconds(15));
    var respLine = await reader.ReadLineAsync(wait.Token);
    var resp = respLine is null ? null : JsonSerializer.Deserialize<CheckResponse>(respLine, Json.Options);
    if (resp is not null && (resp.Decision == "allow" || resp.Decision == "deny"))
    {
        decision = resp.Decision;
        reason = resp.Reason;
    }
}
catch (Exception ex)
{
    var msg = ex.Message.Length > 160 ? ex.Message[..160] : ex.Message;
    reason += $" ({ex.GetType().Name}: {msg})";
}

Console.OutputEncoding = Encoding.UTF8;
if (format == "gemini")
{
    var o = decision == "allow"
        ? (object)new { decision = "allow" }
        : new { decision = "deny", reason };
    Console.WriteLine(JsonSerializer.Serialize(o));
}
else
{
    Console.WriteLine(JsonSerializer.Serialize(new
    {
        hookSpecificOutput = new
        {
            hookEventName = "PreToolUse",
            permissionDecision = decision,
            permissionDecisionReason = reason,
        },
    }));
}
if (decision == "deny") Console.Error.WriteLine(reason);
return 0;

string? Arg(string name)
{
    var i = Array.IndexOf(args, name);
    return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
}

static string? Str(JsonElement o, params string[] keys)
{
    foreach (var k in keys)
        if (o.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String) return v.GetString();
    return null;
}

static JsonElement? Elem(JsonElement o, params string[] keys)
{
    foreach (var k in keys)
        if (o.TryGetProperty(k, out var v)) return v;
    return null;
}

static async Task<string> ReadLimited(Stream s, int max)
{
    var ms = new MemoryStream();
    var buf = new byte[8192];
    int n;
    while ((n = await s.ReadAsync(buf)) > 0)
    {
        ms.Write(buf, 0, n);
        if (ms.Length > max) throw new InvalidDataException("hook input too large");
    }
    return Encoding.UTF8.GetString(ms.ToArray()).TrimStart('﻿'); // some shells prepend a BOM
}
