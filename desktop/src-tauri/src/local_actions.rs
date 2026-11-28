//! Executes "local" mediated actions the user approved in Memory Passport, on this Mac.
//! Supported: `linkedin.send_message`, performed in the user's signed-in Safari via `/usr/bin/osascript`
//! (`do JavaScript`, which needs Safari's "Allow JavaScript from Apple Events").
//!
//! Safety rules: parameters are re-validated here; user text only reaches JavaScript as a JSON string literal and
//! only reaches osascript as an argv item (never a shell or AppleScript source string); the Send button is clicked at
//! most once and is never retried; results never echo the message text.

use serde::Serialize;
use serde_json::{json, Value};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::sleep;
use std::time::{Duration, Instant};

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct LocalActionResult {
    pub ok: bool,
    pub detail: String,
}

fn fail(detail: impl Into<String>) -> LocalActionResult {
    LocalActionResult { ok: false, detail: detail.into() }
}

static BUSY: AtomicBool = AtomicBool::new(false);

pub fn run(action_type: &str, params: &Value) -> LocalActionResult {
    if action_type != "linkedin.send_message" {
        return fail(format!("unsupported: this Mac can't run \"{}\" actions", action_type.chars().take(60).collect::<String>()));
    }
    let msg = match LinkedInMessage::from_params(params) {
        Ok(m) => m,
        Err(e) => return fail(e),
    };
    if BUSY.swap(true, Ordering::SeqCst) {
        return fail("Another approved action is already running on this Mac; try again in a moment.");
    }
    let result = send_linkedin_message(&msg, &Osascript);
    BUSY.store(false, Ordering::SeqCst);
    result
}

// ---------------------------------------------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
pub struct LinkedInMessage {
    pub profile_url: String,
    pub recipient_name: String,
    pub message: String,
}

impl LinkedInMessage {
    pub fn from_params(params: &Value) -> Result<Self, String> {
        let get = |k: &str| params.get(k).and_then(Value::as_str);
        let profile_url = get("profile_url").ok_or("Missing LinkedIn profile URL.")?;
        if !valid_profile_url(profile_url) {
            return Err("Invalid LinkedIn profile URL (expected https://www.linkedin.com/in/<name>).".into());
        }
        let recipient_name = get("recipient_name").map(str::trim).unwrap_or("");
        let n = recipient_name.chars().count();
        if n == 0 || n > 100 || recipient_name.chars().any(char::is_control) {
            return Err("Invalid recipient name (1–100 characters).".into());
        }
        let message = get("message").unwrap_or("");
        let m = message.chars().count();
        if message.trim().is_empty() || m > 2000 {
            return Err("Invalid message (1–2000 characters).".into());
        }
        Ok(Self { profile_url: profile_url.to_string(), recipient_name: recipient_name.to_string(), message: message.to_string() })
    }

    /// First token of the recipient's name, lowercased, used to check the profile and conversation are theirs.
    fn first_name(&self) -> String {
        self.recipient_name.split_whitespace().next().unwrap_or("").to_lowercase()
    }
}

/// `^https://www\.linkedin\.com/in/[A-Za-z0-9_%-]{1,100}/?$`
pub fn valid_profile_url(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://www.linkedin.com/in/") else { return false };
    let slug = rest.strip_suffix('/').unwrap_or(rest);
    (1..=100).contains(&slug.len()) && slug.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'%' | b'-'))
}

// ---------------------------------------------------------------------------------------------------------------
// JavaScript steps (each returns a short status string)
// ---------------------------------------------------------------------------------------------------------------

/// Shared prelude: `MP` carries all user data as one JSON literal; helpers walk open shadow roots.
pub fn js_prelude(msg: &LinkedInMessage, nonce: &str) -> String {
    // JSON is valid JS; additionally escape U+2028/U+2029 so the literal stays inert in any JS engine.
    let data = json!({ "message": msg.message, "first": msg.first_name(), "nonce": nonce })
        .to_string()
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    format!(
        "const MP = {data};\n{}",
        r#"const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
const walk = (root, pred, out) => { for (const el of root.querySelectorAll('*')) { if (pred(el)) out.push(el); if (el.shadowRoot) walk(el.shadowRoot, pred, out); } return out; };
const composers = () => walk(document, el => el.classList && el.classList.contains('msg-form__contenteditable'), []);
const target = () => walk(document, el => el.getAttribute && el.getAttribute('data-mp-target') === MP.nonce, [])[0];
const scopeOf = box => box.closest('.msg-overlay-conversation-bubble') || box.getRootNode();
const ownerLink = () => [...document.querySelectorAll('a[href*="/messaging/compose/"]')].find(e => e.offsetParent !== null && !e.getAttribute('aria-label'));
"#
    )
}

fn wrap(prelude: &str, body: &str) -> String {
    format!("(() => {{\n{prelude}\n{body}\n}})()")
}

/// Waits for the profile, checks it's the recipient's, then clicks their Message link (once).
const JS_OPEN_COMPOSE: &str = r#"
if (!/(^|\.)linkedin\.com$/.test(location.hostname)) return 'loading';
if (/^\/(login|checkpoint|authwall|uas\/)/.test(location.pathname)) return 'login';
if (document.readyState === 'loading') return 'loading';
const link = ownerLink();
if (!link) return 'nolink';
// LinkedIn's profile header has no <h1> in current layouts; the tab title ("(8) Ashwin Srirankan | LinkedIn") names the profile owner.
const titleName = norm(document.title.replace(/^\(\d+\)\s*/, '').split('|')[0]).toLowerCase();
const h1 = norm(document.querySelector('h1') && document.querySelector('h1').innerText).toLowerCase();
if (!MP.first || !(titleName.includes(MP.first) || h1.includes(MP.first))) return 'mismatch';
link.click();
return 'clicked';
"#;

/// Finds the recipient's composer (shadow DOM), marks it, replaces any draft with the message, verifies the text.
const JS_FILL: &str = r#"
const vis = composers().filter(b => b.isConnected && b.getClientRects().length);
let cands = vis.filter(b => norm(scopeOf(b).textContent).toLowerCase().includes(MP.first));
if (!cands.length && vis.length === 1) cands = vis;
if (!cands.length) return 'nocomposer';
if (cands.length > 1) return 'ambiguous';
const box = cands[0];
box.setAttribute('data-mp-target', MP.nonce);
box.focus();
if (norm(box.innerText)) {
  const sel = window.getSelection();
  sel.selectAllChildren(box);
  document.execCommand('delete');
  if (norm(box.innerText)) return 'draft';
}
document.execCommand('insertText', false, MP.message);
return norm(box.innerText) === norm(MP.message) ? 'filled' : 'textmismatch';
"#;

/// Clicks Send once it is enabled, re-checking the composer still holds exactly the approved message.
const JS_SEND: &str = r#"
const box = target();
if (!box) return 'lost';
if (norm(box.innerText) !== norm(MP.message)) return 'changed';
let btn;
for (const s of [box.closest('form'), box.getRootNode()].filter(Boolean)) {
  btn = [...s.querySelectorAll('button')].find(b => /^\s*Send\s*$/i.test(b.innerText || b.textContent || ''));
  if (btn) break;
}
if (!btn) return 'nobutton';
if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return 'disabled';
btn.click();
return 'clicked';
"#;

/// Delivered when the composer is empty and the message shows up in the conversation. LinkedIn sometimes moves the
/// overlay to a full messaging page (/messaging/thread/… or /messaging/compose/…) right after sending; then the sent
/// message must appear there and no composer may still hold it as a draft.
const JS_VERIFY: &str = r#"
const first = norm(MP.message.split('\n').find(l => l.trim()) || MP.message).slice(0, 40);
const box = target();
if (box) return !norm(box.innerText) && norm(scopeOf(box).textContent).includes(first) ? 'sent' : 'pending';
if (!/^\/messaging\//.test(location.pathname) || document.readyState === 'loading') return 'pending';
if (composers().some(b => norm(b.innerText).includes(first))) return 'pending'; // still an unsent draft, not a sent message
const page = norm([document.body.innerText, ...walk(document, el => !!el.shadowRoot, []).map(h => h.shadowRoot.textContent)].join(' '));
return page.includes(first) && page.toLowerCase().includes(MP.first) ? 'sent' : 'pending';
"#;

// ---------------------------------------------------------------------------------------------------------------
// Safari driver
// ---------------------------------------------------------------------------------------------------------------

/// A Safari tab addressed by window id + tab index.
#[derive(Debug, Clone)]
pub struct Tab {
    window_id: String,
    index: String,
}

pub trait Browser {
    fn open_tab(&self, url: &str) -> Result<Tab, String>;
    fn eval(&self, tab: &Tab, js: &str) -> Result<String, String>;
}

struct Osascript;

const OPEN_TAB_SCRIPT: &str = r#"on run argv
  set u to item 1 of argv
  tell application "Safari"
    if (count of windows) = 0 then
      make new document with properties {URL:u}
      set w to front window
      set t to current tab of w
    else
      set w to front window
      set t to make new tab at end of tabs of w with properties {URL:u}
      set current tab of w to t
    end if
    return (id of w as text) & " " & (index of t as text)
  end tell
end run"#;

const EVAL_SCRIPT: &str = r#"on run argv
  tell application "Safari"
    set w to window id ((item 1 of argv) as integer)
    set r to do JavaScript (item 3 of argv) in tab ((item 2 of argv) as integer) of w
  end tell
  if r is missing value then return ""
  return r as text
end run"#;

fn run_osascript(script: &str, args: &[&str], timeout: Duration) -> Result<String, String> {
    use std::io::Write;
    let mut child = Command::new("/usr/bin/osascript")
        .arg("-")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not run osascript: {e}"))?;
    child.stdin.take().ok_or("osascript stdin unavailable")?.write_all(script.as_bytes()).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => sleep(Duration::from_millis(50)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("Safari did not respond in time.".into());
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(explain_osascript_error(&String::from_utf8_lossy(&out.stderr)))
    }
}

fn explain_osascript_error(stderr: &str) -> String {
    if stderr.contains("-1743") || stderr.contains("Not authorized to send Apple events") {
        "Memory Passport isn't allowed to control Safari. Allow it in System Settings → Privacy & Security → Automation → Memory Passport → Safari.".into()
    } else if stderr.contains("Allow JavaScript from Apple Events") || stderr.contains("-1708") && stderr.contains("JavaScript") {
        "Safari blocks JavaScript from Apple Events. Enable Safari → Settings → Developer → \"Allow JavaScript from Apple Events\".".into()
    } else if stderr.contains("-1728") || stderr.contains("-1719") {
        "The Safari tab used for this action was closed.".into()
    } else {
        format!("Safari automation failed: {}", stderr.trim().chars().take(200).collect::<String>())
    }
}

impl Browser for Osascript {
    fn open_tab(&self, url: &str) -> Result<Tab, String> {
        // Generous timeout: the first run shows macOS's "wants to control Safari" prompt.
        let out = run_osascript(OPEN_TAB_SCRIPT, &[url], Duration::from_secs(90))?;
        let mut parts = out.split_whitespace();
        match (parts.next(), parts.next()) {
            (Some(w), Some(i)) if w.bytes().all(|b| b.is_ascii_digit()) && i.bytes().all(|b| b.is_ascii_digit()) => {
                Ok(Tab { window_id: w.into(), index: i.into() })
            }
            _ => Err("Could not open a Safari tab.".into()),
        }
    }

    fn eval(&self, tab: &Tab, js: &str) -> Result<String, String> {
        run_osascript(EVAL_SCRIPT, &[&tab.window_id, &tab.index, js], Duration::from_secs(15))
    }
}

/// Repeats `js` until it returns something other than one of `waiting`, or the deadline passes.
fn poll(b: &dyn Browser, tab: &Tab, js: &str, waiting: &[&str], limit: Duration) -> Result<String, String> {
    let deadline = Instant::now() + limit;
    loop {
        let status = b.eval(tab, js)?;
        if !waiting.contains(&status.as_str()) || Instant::now() >= deadline {
            return Ok(status);
        }
        sleep(Duration::from_millis(400));
    }
}

fn nonce() -> String {
    let mut b = [0u8; 8];
    let _ = getrandom::fill(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub fn send_linkedin_message(msg: &LinkedInMessage, b: &dyn Browser) -> LocalActionResult {
    let prelude = js_prelude(msg, &nonce());
    let tab = match b.open_tab(&msg.profile_url) {
        Ok(t) => t,
        Err(e) => return fail(e),
    };
    let step = |body: &str| wrap(&prelude, body);
    let not_sent = |d: &str| fail(format!("{d} Nothing was sent."));

    match poll(b, &tab, &step(JS_OPEN_COMPOSE), &["loading", "nolink", "mismatch", ""], Duration::from_secs(15)) {
        Ok(s) if s == "clicked" => {}
        Ok(s) if s == "login" => return not_sent("Safari isn't signed in to LinkedIn."),
        Ok(s) if s == "mismatch" => return not_sent("profile name mismatch: the LinkedIn profile doesn't match the approved recipient."),
        Ok(s) if s == "nolink" => return not_sent("No Message button on this LinkedIn profile (you may need to be connected)."),
        Ok(_) => return not_sent("The LinkedIn profile didn't load in time."),
        Err(e) => return not_sent(&e),
    }

    match poll(b, &tab, &step(JS_FILL), &["nocomposer", "ambiguous", ""], Duration::from_secs(10)) {
        Ok(s) if s == "filled" => {}
        Ok(s) if s == "ambiguous" => return not_sent("Several LinkedIn chats are open; close the others and try again."),
        Ok(s) if s == "draft" => return not_sent("The LinkedIn chat has an unsent draft that couldn't be cleared."),
        Ok(s) if s == "textmismatch" => return not_sent("The message couldn't be entered exactly as approved."),
        Ok(_) => return not_sent("The LinkedIn message box didn't open in time."),
        Err(e) => return not_sent(&e),
    }

    match poll(b, &tab, &step(JS_SEND), &["disabled", "nobutton", ""], Duration::from_secs(5)) {
        Ok(s) if s == "clicked" => {}
        Ok(s) if s == "changed" => return not_sent("The message box changed before sending."),
        Ok(s) if s == "lost" => return not_sent("The LinkedIn chat closed before sending."),
        Ok(_) => return not_sent("LinkedIn's Send button wasn't available."),
        // Send may or may not have been clicked: never retry, say so.
        Err(e) => return fail(format!("{e} Check LinkedIn to see whether the message was sent.")),
    }

    match poll(b, &tab, &step(JS_VERIFY), &["pending", ""], Duration::from_secs(8)) {
        Ok(s) if s == "sent" => LocalActionResult { ok: true, detail: format!("Sent to {} via LinkedIn (Safari)", msg.recipient_name) },
        _ => fail("Send clicked but delivery could not be confirmed — check LinkedIn"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn params(url: &str, name: &str, message: &str) -> Value {
        json!({ "profile_url": url, "recipient_name": name, "message": message })
    }

    #[test]
    fn profile_url_validation() {
        for ok in ["https://www.linkedin.com/in/jane-doe", "https://www.linkedin.com/in/jane_doe-123/", "https://www.linkedin.com/in/j%C3%A9r%C3%B4me"] {
            assert!(valid_profile_url(ok), "{ok}");
        }
        let long = format!("https://www.linkedin.com/in/{}", "a".repeat(101));
        for bad in [
            "http://www.linkedin.com/in/jane",
            "https://linkedin.com/in/jane",
            "https://www.linkedin.com/in/",
            "https://www.linkedin.com/in//",
            "https://www.linkedin.com/in/jane/details",
            "https://www.linkedin.com/in/jane?x=1",
            "https://www.linkedin.com/in/jane#x",
            "https://www.linkedin.com/in/ja ne",
            "https://www.linkedin.com/in/jane\"",
            "https://www.linkedin.com.evil.com/in/jane",
            "https://www.linkedin.com/company/acme",
            long.as_str(),
        ] {
            assert!(!valid_profile_url(bad), "{bad}");
        }
    }

    #[test]
    fn params_validation() {
        let url = "https://www.linkedin.com/in/jane-doe";
        assert!(LinkedInMessage::from_params(&params(url, "Jane Doe", "Hi Jane")).is_ok());
        assert!(LinkedInMessage::from_params(&params(url, "", "Hi")).is_err());
        assert!(LinkedInMessage::from_params(&params(url, &"x".repeat(101), "Hi")).is_err());
        assert!(LinkedInMessage::from_params(&params(url, "Jane\nDoe", "Hi")).is_err());
        assert!(LinkedInMessage::from_params(&params(url, "Jane", "")).is_err());
        assert!(LinkedInMessage::from_params(&params(url, "Jane", "   ")).is_err());
        assert!(LinkedInMessage::from_params(&params(url, "Jane", &"é".repeat(2000))).is_ok());
        assert!(LinkedInMessage::from_params(&params(url, "Jane", &"é".repeat(2001))).is_err());
        assert!(LinkedInMessage::from_params(&params("https://evil.com/in/x", "Jane", "Hi")).is_err());
        assert!(LinkedInMessage::from_params(&json!({ "profile_url": url, "recipient_name": 5, "message": "Hi" })).is_err());
        assert_eq!(run("gmail.send", &json!({})), fail("unsupported: this Mac can't run \"gmail.send\" actions"));
        assert!(!run("linkedin.send_message", &json!({})).ok);
    }

    const NASTY: &str = "Hi \"Jane\" — it's me\\n'; alert(1); //\n</script>${x}`\u{2028}line\u{0000}end 🎉";

    #[test]
    fn message_is_embedded_as_inert_json_literal() {
        let m = LinkedInMessage::from_params(&params("https://www.linkedin.com/in/jane", "Jane O'Brien", NASTY)).unwrap();
        let prelude = js_prelude(&m, "abc123");
        let first_line = prelude.lines().next().unwrap();
        assert!(first_line.starts_with("const MP = {") && first_line.ends_with("};"), "{first_line}");
        // The literal is one line with no raw newlines or line separators, and parses back exactly.
        assert!(!first_line.contains('\u{2028}') && !first_line.contains('\u{0000}'));
        let literal = first_line.trim_start_matches("const MP = ").trim_end_matches(';');
        let v: Value = serde_json::from_str(literal).unwrap();
        assert_eq!(v["message"], NASTY);
        assert_eq!(v["first"], "jane");
        assert_eq!(v["nonce"], "abc123");
    }

    /// Evaluates the generated prelude with Node (if installed) to prove JS sees the exact approved text.
    #[test]
    fn message_round_trips_through_javascript() {
        let Some(node) = ["/opt/homebrew/bin/node", "/usr/local/bin/node"].into_iter().find(|p| std::path::Path::new(p).exists()) else {
            return;
        };
        let m = LinkedInMessage::from_params(&params("https://www.linkedin.com/in/jane", "Jane", NASTY)).unwrap();
        let js = format!("{}\nprocess.stdout.write(JSON.stringify(MP.message));", js_prelude(&m, "n"));
        let out = Command::new(node).arg("-e").arg(&js).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let back: String = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(back, NASTY);
    }

    /// Scripted browser: returns queued statuses per step, records evaluated scripts.
    struct Fake {
        replies: RefCell<Vec<&'static str>>,
        evals: RefCell<Vec<String>>,
    }
    impl Browser for Fake {
        fn open_tab(&self, _url: &str) -> Result<Tab, String> {
            Ok(Tab { window_id: "1".into(), index: "1".into() })
        }
        fn eval(&self, _tab: &Tab, js: &str) -> Result<String, String> {
            self.evals.borrow_mut().push(js.to_string());
            Ok(self.replies.borrow_mut().remove(0).to_string())
        }
    }
    fn fake(replies: &[&'static str]) -> Fake {
        Fake { replies: RefCell::new(replies.to_vec()), evals: RefCell::new(vec![]) }
    }
    fn msg() -> LinkedInMessage {
        LinkedInMessage::from_params(&params("https://www.linkedin.com/in/jane", "Jane Doe", "Hello")).unwrap()
    }

    #[test]
    fn happy_path_clicks_send_once() {
        let f = fake(&["loading", "clicked", "nocomposer", "filled", "disabled", "clicked", "pending", "sent"]);
        let r = send_linkedin_message(&msg(), &f);
        assert_eq!(r, LocalActionResult { ok: true, detail: "Sent to Jane Doe via LinkedIn (Safari)".into() });
        let sends = f.evals.borrow().iter().filter(|s| s.contains("btn.click()")).count();
        assert_eq!(sends, 2, "polled while disabled, clicked once");
        assert!(f.replies.borrow().is_empty());
    }

    #[test]
    fn failures_before_send_say_nothing_was_sent() {
        let r = send_linkedin_message(&msg(), &fake(&["login"]));
        assert!(!r.ok && r.detail.contains("signed in") && r.detail.ends_with("Nothing was sent."));
        let r = send_linkedin_message(&msg(), &fake(&["clicked", "textmismatch"]));
        assert!(!r.ok && r.detail.ends_with("Nothing was sent."));
    }

    #[test]
    fn unconfirmed_delivery_is_reported_without_retry() {
        let mut replies = vec!["clicked", "filled", "clicked"];
        replies.extend(std::iter::repeat("pending").take(200));
        let f = fake(&replies);
        let r = send_linkedin_message(&msg(), &f);
        assert_eq!(r, fail("Send clicked but delivery could not be confirmed — check LinkedIn"));
        assert_eq!(f.evals.borrow().iter().filter(|s| s.contains("btn.click()")).count(), 1);
    }

    /// Drives the real Safari (osascript) through the composer/send/verify steps on a local mock page with a
    /// shadow-DOM composer — no LinkedIn. Needs /tmp/mp-mock/index.html, Automation permission for the calling
    /// process and Safari's "Allow JavaScript from Apple Events". Run: `cargo test -- --ignored safari_mock`.
    #[test]
    #[ignore]
    fn safari_mock_page_flow() {
        let b = Osascript;
        let tab = b.open_tab("file:///tmp/mp-mock/index.html").unwrap();
        sleep(Duration::from_secs(2));
        let m = LinkedInMessage {
            profile_url: String::new(),
            recipient_name: "Jane Doe".into(),
            message: "Hi \"Jane\" — it's me\n'; alert(1); //\nsecond line 🎉".into(),
        };
        let prelude = js_prelude(&m, &nonce());
        let step = |body: &str| wrap(&prelude, body);
        assert_eq!(poll(&b, &tab, &step(JS_FILL), &["nocomposer", "ambiguous", ""], Duration::from_secs(5)).unwrap(), "filled");
        assert_eq!(poll(&b, &tab, &step(JS_SEND), &["disabled", "nobutton", ""], Duration::from_secs(5)).unwrap(), "clicked");
        assert_eq!(poll(&b, &tab, &step(JS_VERIFY), &["pending", ""], Duration::from_secs(8)).unwrap(), "sent");
        // The open-compose step refuses non-LinkedIn pages.
        assert_eq!(b.eval(&tab, &step(JS_OPEN_COMPOSE)).unwrap(), "loading");
        let _ = run_osascript(
            "on run argv\ntell application \"Safari\" to close tab ((item 2 of argv) as integer) of window id ((item 1 of argv) as integer)\nend run",
            &[&tab.window_id, &tab.index],
            Duration::from_secs(10),
        );
    }
}
