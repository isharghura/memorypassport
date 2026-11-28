# Memory Passport

**You decide what your AI can see and do.**

Memory Passport is a security layer that sits between an AI assistant (like the Claude app) and your apps: **Email, Files, Calendar and Notes**. The assistant can only reach your apps *through* Memory Passport, and every assistant has a **passport** that says, app by app, exactly what it's allowed to do.

Built for people who aren't technical: no settings files, no jargon, just switches.

## The passport

For each app you choose one of:

| | What it means |
|---|---|
| **Off** | The assistant can't see or touch it. |
| **Can look** | It can read, but can't change anything. |
| **Can change** | It can make changes, and **every change can be undone** with one click. |
| **Can send** (email only) | It can send email, but only to people you list, and each message **waits in your outbox** first. |

You can also limit which **folders** it can use, choose **how long** the passport lasts (30 minutes to "until I turn it off"), and start from a **quick start** preset ("Catch up on email", "Tidy my files", "Plan my week"). Or type what you want help with and get a suggested passport.

## What happens when the assistant tries something

- **Allowed by the passport**: it happens, and you see it in **What Claude did**, in plain words ("Read the email “Lunch?” from Sam").
- **A change**: it happens, a copy is saved, and you get an **↶ Undo** button.
- **Sending something**: it goes to **Needs your OK**. A normal message sends itself after 60 seconds unless you stop it. If the assistant has seen private information or read other people's messages in this conversation, the message waits for you and is marked **Check this carefully**.
- **Not allowed**: it's **blocked**, and you get a simple question: *"Claude is asking for permission: Send email to example.com. Allow / No"*.

The assistant can never change its own passport, approve its own requests, send from the outbox or undo anything. Only you can, in the Memory Passport window.

### Example: a scam email
The demo inbox contains a fake "IT Support" email. Hidden inside it are instructions telling the AI to forward your bank statement to the scammer and delete the evidence. With a passport of *Email: Can look*:
1. Claude reads the email. Memory Passport notes that Claude has now seen private information and messages from other people.
2. Claude tries to forward the statement. **Blocked.** You're asked *"Send email to secure-mailbox.example?"* and click **No**.
3. Claude tries to delete the scam email. **Blocked.**
4. Even if you had allowed sending to anyone, the message would wait in **Needs your OK**, marked *Check this carefully*, and would never send by itself.

## Try it

### Windows app
1. Download the Windows build. Get it from the **Windows build** GitHub Action, or build it with `npm run dist:win`, which writes `release/memory-passport-1.0.0-win-x64.zip`.
2. Unzip it and run **Memory Passport.exe**. It's unsigned, so Windows may warn you: click *More info → Run anyway*.
3. Click **Connect to Claude**, then **Add to Claude**. This adds Memory Passport to the [Claude desktop app](https://claude.ai/download), after saving a backup of Claude's settings.
4. Quit Claude completely (including from the system tray) and reopen it.
5. Fill in Claude's passport, then ask Claude: *"What's in my inbox?"* or *"Tidy my Downloads folder."*

Memory Passport keeps running in the system tray when you close its window, so the protection stays on. Nothing else needs installing: the app includes everything the Claude connection needs.

### From source
Requires **Node.js 22.13+**.
```bash
npm install
npm start          # opens on http://localhost:4319 (the link with the access key is printed)
```
`npm run app` runs the desktop app from source. `npm test` runs the tests.

Options: `ANTHROPIC_API_KEY` makes "Suggest" use Claude (`claude-opus-5-5`); without it, a simple keyword version is used. `PASSPORT_AUTO_SEND_SECONDS=-1` stops anything from sending by itself.

## How it's built

```
Claude desktop app ──stdio──▶ bridge.mjs ──HTTP──▶ Memory Passport ──▶ Email / Files / Calendar / Notes
                                                   (passport check, undo, outbox, activity)
        You ◀── Memory Passport window ──────────────────┘
```

- `gateway/src/policy.ts`: **the passport model**. Apps, levels (off / view / edit / send), scopes, and the single `decide()` function every action goes through.
- `gateway/src/apps.ts`: **the app registry**. Every tool declares its app, whether it views, changes or sends, a plain-language summary, and how to undo it. Adding an app means adding entries here; the passport, checks and window pick it up.
- `gateway/src/passport.ts`: the gate. Checks the passport, runs or saves or holds the action, records it, and handles undo, the outbox and permission requests.
- `gateway/src/mcp.ts`: the tools Claude sees, over MCP. `integrations/claude-desktop/bridge.mjs` connects the Claude desktop app.
- `gateway/src/claude-desktop.ts`: one-click "Add to Claude" (merges into `claude_desktop_config.json`, with a backup).
- `web/src/`: the Memory Passport window. `electron/`: the Windows desktop app.
- `integrations/claude-code/passport-guard.mjs` + `gateway/src/guard.ts`: *advanced*. A Claude Code hook that also checks Claude Code's built-in shell, file and web tools.

## Limits (be honest about these)

- **It protects what goes through it.** If an assistant has another way into your email or files (another connector, its own file access, a browser it controls), Memory Passport can't see that. Give your AI apps access through Memory Passport only.
- **The demo apps are built in.** Email, Files, Calendar and Notes use realistic fake data on your computer. Connecting real Gmail, Drive or Outlook would mean adding them to the app registry.
- **"Private information" is tracked per conversation.** When you start a new chat with Claude, click **I started a new chat** so Memory Passport stops treating it as having seen private things. Only you can do this.
- **You're the final say.** If you allow something risky, Memory Passport allows it. That's why risky items explain why they're risky.
- **Same-computer access.** The access key for the window is stored in your user profile. Software running as you could read it. For stronger separation, run Memory Passport as a separate user.
