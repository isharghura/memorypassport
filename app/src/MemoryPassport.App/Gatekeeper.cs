using MemoryPassport.Core;

namespace MemoryPassport.App;

public sealed class PendingApproval
{
    public required string Agent { get; init; }
    public required string Tool { get; init; }
    public required string Summary { get; init; }
    public required IReadOnlyList<string> Capabilities { get; init; }
    public required string ClientProcess { get; init; }
    public DateTimeOffset Asked { get; } = DateTimeOffset.Now;
    public TaskCompletionSource<(bool allow, bool remember)> Answer { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
}

/// <summary>
/// Decides every request: policy first, then the user for anything that asks.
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
    public event Action<AuditEntry>? Decided;

    public Gatekeeper(PolicyStore store, AuditLog audit) { _store = store; _audit = audit; }

    public PendingApproval? Current { get { lock (_gate) return _pending.First?.Value; } }
    public int PendingCount { get { lock (_gate) return _pending.Count; } }

    public async Task<CheckResponse> Handle(CheckRequest req, int pid, string procName)
    {
        var agent = Sanitize(req.Agent);
        var tool = Sanitize(req.Tool);
        var caps = Capabilities.From(tool, req.ToolInput);
        var summary = Capabilities.Summarize(tool, caps);

        _store.Mutate(d =>
        {
            var a = d.Agents.FirstOrDefault(x => x.Id == agent);
            if (a is null) { a = new AgentInfo { Id = agent }; d.Agents.Add(a); }
            a.LastSeen = DateTimeOffset.Now;
            a.Requests++;
        });

        var decision = _store.Read(d => PolicyEngine.Evaluate(d, agent, caps, Capabilities.AllStrings(req.ToolInput), Paths.Protected));
        bool allow;
        string reason;
        switch (decision.Effect)
        {
            case Effect.Allow: allow = true; reason = decision.Reason; break;
            case Effect.Deny: allow = false; reason = decision.Reason; break;
            default:
                (allow, reason) = await AskUser(agent, tool, summary, caps, procName);
                break;
        }

        var entry = _audit.Append(new AuditEntry
        {
            Agent = agent, Tool = tool, Summary = summary, Decision = allow ? "allow" : "deny",
            Reason = reason, ClientPid = pid, ClientProcess = procName,
        });
        Decided?.Invoke(entry);
        return new CheckResponse { Decision = allow ? "allow" : "deny", Reason = "Memory Passport: " + reason };
    }

    private async Task<(bool, string)> AskUser(string agent, string tool, string summary, IReadOnlyList<string> caps, string procName)
    {
        var p = new PendingApproval { Agent = agent, Tool = tool, Summary = summary, Capabilities = caps, ClientProcess = procName };
        lock (_gate)
        {
            if (_pending.Count >= Limits.MaxPendingApprovals) return (false, "too many pending approvals (denied)");
            _pending.AddLast(p);
        }
        ApprovalQueued?.Invoke(p);
        ApprovalsChanged?.Invoke();

        var done = await Task.WhenAny(p.Answer.Task, Task.Delay(Limits.ApprovalTimeout));
        lock (_gate) _pending.Remove(p);
        ApprovalsChanged?.Invoke();

        if (done != p.Answer.Task) return (false, $"no answer in {Limits.ApprovalTimeout.TotalSeconds:0}s (denied)");
        var (allow, remember) = p.Answer.Task.Result;
        if (remember)
        {
            var pattern = PolicyEngine.MostSpecific(caps);
            _store.Mutate(d => d.Rules.Add(new Rule { Agent = agent, Pattern = pattern, Effect = allow ? Effect.Allow : Effect.Deny, Source = "prompt" }));
            return (allow, $"you chose always {(allow ? "allow" : "deny")} ({pattern})");
        }
        return (allow, allow ? "you allowed once" : "you denied once");
    }

    /// <summary>Resolve the oldest pending approval. Called only from the UI thread on a real key press.</summary>
    public bool Resolve(bool allow, bool remember)
    {
        PendingApproval? p;
        lock (_gate) p = _pending.First?.Value;
        if (p is null) return false;
        return p.Answer.TrySetResult((allow, remember));
    }

    private static string Sanitize(string s)
    {
        s = (s ?? "").Trim();
        if (s.Length == 0) return "unknown";
        if (s.Length > 64) s = s[..64];
        return new string(s.Where(ch => char.IsLetterOrDigit(ch) || ch is '-' or '_' or '.').ToArray());
    }
}
