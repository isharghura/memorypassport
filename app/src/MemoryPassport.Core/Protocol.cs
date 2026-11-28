using System.Security.Principal;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace MemoryPassport.Core;

/// <summary>
/// The app and its clients (hook, MCP gateway) talk over a Windows named pipe, never a TCP port.
/// The pipe is ACL'd to the current user and denies network logons, so nothing is reachable from outside the PC.
/// The protocol is query-only: clients can ask for a decision, they can never change policy.
/// </summary>
public static class PipeNames
{
    public static string ForCurrentUser() =>
        "MemoryPassport.v1." + (WindowsIdentity.GetCurrent().User?.Value ?? "unknown");
}

public static class Limits
{
    public const int MaxRequestBytes = 256 * 1024;
    public const int MaxPendingApprovals = 20;
    public static readonly TimeSpan ApprovalTimeout = TimeSpan.FromSeconds(120);
    public static readonly TimeSpan ClientConnectTimeout = TimeSpan.FromSeconds(3);
}

public sealed record CheckRequest
{
    public int V { get; init; } = 1;
    /// <summary>Agent id as configured in that agent's hook command (claude-code, gemini-cli, grok-build...).</summary>
    public string Agent { get; init; } = "unknown";
    /// <summary>Hook event name reported by the harness (PreToolUse, BeforeTool...).</summary>
    public string Event { get; init; } = "";
    public string Tool { get; init; } = "";
    /// <summary>Raw tool input as sent by the harness. Capabilities are derived server-side from it.</summary>
    public JsonElement? ToolInput { get; init; }
    public string? Cwd { get; init; }
    public string? Session { get; init; }
    /// <summary>The user's latest request in that agent session, read by the hook from the agent's transcript. Display only.</summary>
    public string? UserPrompt { get; init; }
}

public sealed record CheckResponse
{
    /// <summary>"allow" or "deny". "ask" is resolved by the app before it answers.</summary>
    public string Decision { get; init; } = "deny";
    public string Reason { get; init; } = "";
}

public static class Json
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = false,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) },
    };

    public static readonly JsonSerializerOptions Pretty = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) },
    };
}
