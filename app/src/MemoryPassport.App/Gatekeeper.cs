using MemoryPassport.Core;

namespace MemoryPassport.App;

public sealed class PendingApproval
{
    public required string Agent { get; init; }
    public required string Tool { get; init; }
    public required string Summary { get; init; }
    public required string Explain { get; init; }
    public string? UserPrompt { get; init; }
    public string ArgsPreview { get; init; } = "";
    public required IReadOnlyList<string> Capabilities { get; init; }
    public required string ClientProcess { get; init; }
    public DateTimeOffset Asked { get; } = DateTimeOffset.Now;
    public TaskCompletionSource<(bool allow, bool remember)> Answer { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
}

/// <summary>
/// Decides every request: hard protections and policy first, then the user for anything that asks.
/// Fail-closed everywhere: timeouts, full queues and errors all deny.
/// </summary>
public sealed class Gatekeeper
{
    private readonly PolicyStore _store;
    private readonly AuditLog _audit;
    private readonly object _gate = new();
    private readonly LinkedList<PendingApproval> _pending = new();

    public event Action<PendingApproval>? ApprovalQueued;
    public event Action? ApprovalsChanged;

    public Gatekeeper(PolicyStore store, AuditLog audit) { _store = store; _audit = audit; }

    public PendingApproval? Current { get { lock (_gate) return _pending.First?.Value; } }
    public int PendingCount { get { lock (_gate) return _pending.Count; } }

    public async Task<CheckResponse> Handle(CheckRequest req, int pid, string procName)
    {
        var agent = Sanitize(req.Agent);
        var tool = Sanitize(req.Tool);
        var caps = Capabilities.From(tool, req.ToolInput);
        TrackBrowserSite(agent, req.Session, tool, req.ToolInput, caps);
        var summary = Capabilities.Summarize(tool, caps);
        var explain = Capabilities.Explain(tool, caps, req.ToolInput);
        var userPrompt = CleanPrompt(req.UserPrompt);
        var argsPreview = Capabilities.ArgsPreview(req.ToolInput);
        _store.Touch(agent);

        bool allow;
        string reason;
        try
        {
            var decision = _store.Read(d => PolicyEngine.Evaluate(d, agent, caps, Capabilities.AllStrings(req.ToolInput), Paths.Protected));
            switch (decision.Effect)
            {
                case Effect.Allow: allow = true; reason = decision.Reason; break;
                case Effect.Deny: allow = false; reason = decision.Reason; break;
                default: (allow, reason) = await AskUser(agent, tool, summary, explain, caps, procName, userPrompt, argsPreview); break;
            }
        }
        catch (Exception ex)
        {
            allow = false;
            reason = "internal error, blocked to be safe (" + ex.GetType().Name + ")";
        }

        _audit.Append(new AuditEntry
        {
            Agent = agent, Tool = tool, Summary = summary, Explain = explain, UserPrompt = userPrompt, Decision = allow ? "allow" : "deny",
            Reason = reason, ClientPid = pid, ClientProcess = procName,
        });
        return new CheckResponse { Decision = allow ? "allow" : "deny", Reason = "Memory Passport: " + reason };
    }

    // Which site each agent session's browser is on. Clicks and typing carry no URL, so without this an agent
    // could open LinkedIn once (approved) and then type and press Send freely. With it, acting on the page
    // is judged as acting on that site.
    private readonly Dictionary<string, string> _browserSite = new();

    private void TrackBrowserSite(string agent, string? session, string tool, System.Text.Json.JsonElement? input, List<string> caps)
    {
        if (!Capabilities.IsBrowserTool(tool)) return;
        var key = agent + "|" + (session ?? "");
        var host = caps.FirstOrDefault(c => c.StartsWith("net:", StringComparison.Ordinal))?[4..];
        lock (_gate)
        {
            if (host is not null && Capabilities.IsBrowserNavigation(tool)) _browserSite[key] = host;
            else if (host is null && Capabilities.IsBrowserAction(tool, input) && _browserSite.TryGetValue(key, out var site)) caps.Add("net:" + site);
            if (_browserSite.Count > 500) _browserSite.Clear();
        }
    }

    /// <summary>Policy preview for the "test" button. Never asks and never logs.</summary>
    public Decision Preview(string agent, string tool, System.Text.Json.JsonElement? input)
    {
        var caps = Capabilities.From(tool, input);
        return _store.Read(d => PolicyEngine.Evaluate(d, agent, caps, Capabilities.AllStrings(input), Paths.Protected));
    }

    private async Task<(bool, string)> AskUser(string agent, string tool, string summary, string explain, IReadOnlyList<string> caps, string procName, string? userPrompt, string argsPreview)
    {
        var p = new PendingApproval
        {
            Agent = agent, Tool = tool, Summary = summary, Explain = explain, Capabilities = caps, ClientProcess = procName,
            UserPrompt = userPrompt, ArgsPreview = argsPreview,
        };
        lock (_gate)
        {
            if (_pending.Count >= Limits.MaxPendingApprovals) return (false, "too many pending approvals (blocked)");
            _pending.AddLast(p);
        }
        ApprovalQueued?.Invoke(p);
        ApprovalsChanged?.Invoke();

        var done = await Task.WhenAny(p.Answer.Task, Task.Delay(Limits.ApprovalTimeout));
        lock (_gate) _pending.Remove(p);
        ApprovalsChanged?.Invoke();

        if (done != p.Answer.Task) return (false, $"no answer in {Limits.ApprovalTimeout.TotalSeconds:0}s (blocked)");
        var (allow, remember) = p.Answer.Task.Result;
        if (remember)
        {
            // Exact rule: approving "rm *.txt" once must not turn into a wildcard for every rm.
            var pattern = PolicyEngine.MostSpecific(caps);
            _store.Mutate(d => d.Rules.Add(new Rule { Agent = agent, Pattern = pattern, Exact = true, Effect = allow ? Effect.Allow : Effect.Deny, Source = "prompt" }));
            return (allow, $"you chose always {(allow ? "allow" : "block")}");
        }
        return (allow, allow ? "you allowed it once" : "you blocked it");
    }

    /// <summary>Resolve the oldest pending approval. Called only from the UI thread on a user action.</summary>
    public bool Resolve(bool allow, bool remember)
    {
        PendingApproval? p;
        lock (_gate) p = _pending.First?.Value;
        return p is not null && p.Answer.TrySetResult((allow, remember));
    }

    /// <summary>Display-only copy of the user's request: one line, at most 300 characters.</summary>
    private static string? CleanPrompt(string? s)
    {
        if (string.IsNullOrWhiteSpace(s)) return null;
        s = s.Replace((char)13, ' ').Replace((char)10, ' ').Trim();
        return s.Length > 300 ? s[..300] + "..." : s;
    }

    private static string Sanitize(string s)
    {
        s = (s ?? "").Trim();
        if (s.Length > 64) s = s[..64];
        s = new string(s.Where(ch => char.IsLetterOrDigit(ch) || ch is '-' or '_' or '.').ToArray());
        return s.Length == 0 ? "unknown" : s;
    }
}
