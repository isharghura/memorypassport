//! Browser-handoff sign-in (like Slack/1Password desktop). Embedded WKWebView can't do Google sign-in with
//! passkeys/Touch ID, so the app opens the system browser at `/desktop-link?state=<state>`; once signed in there,
//! the site redirects to `memorypassport://auth?token=<jwt>&state=<state>` and the app loads the dashboard with
//! `?access_token=<jwt>`, which the Base44 SDK stores and strips from the URL.

use std::time::{Duration, Instant};
use tauri::Url;

pub const SCHEME: &str = "memorypassport";
const STATE_TTL: Duration = Duration::from_secs(10 * 60);
const MAX_TOKEN_LEN: usize = 4096;

/// The single sign-in attempt the app is waiting for.
pub struct PendingLogin {
    state: String,
    created: Instant,
}

impl PendingLogin {
    pub fn new() -> Result<Self, String> {
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes).map_err(|e| format!("Could not generate a sign-in code: {e}"))?;
        let state = bytes.iter().map(|b| format!("{b:02x}")).collect();
        Ok(Self { state, created: Instant::now() })
    }

    pub fn state(&self) -> &str {
        &self.state
    }

    fn matches(&self, state: &str, now: Instant) -> bool {
        now.duration_since(self.created) <= STATE_TTL && constant_time_eq(self.state.as_bytes(), state.as_bytes())
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn valid_token(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= MAX_TOKEN_LEN
        && token.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// URL to open in the system browser for `state`.
pub fn browser_login_url(base: &str, state: &str) -> Result<Url, String> {
    let mut url = Url::parse(base).and_then(|u| u.join("/desktop-link")).map_err(|e| e.to_string())?;
    url.query_pairs_mut().append_pair("state", state);
    Ok(url)
}

/// Validates a `memorypassport://auth?token=…&state=…` link against the pending login. On success the pending
/// login is consumed (one use only) and the dashboard URL carrying the token is returned. Any other link is
/// rejected with a reason for logging; the pending login is kept unless it has expired.
pub fn accept_auth_link(pending: &mut Option<PendingLogin>, link: &Url, base: &str, now: Instant) -> Result<Url, &'static str> {
    if link.scheme() != SCHEME {
        return Err("unexpected scheme");
    }
    if link.host_str() != Some("auth") || !matches!(link.path(), "" | "/") {
        return Err("unexpected link target");
    }
    let (mut token, mut state) = (None, None);
    for (k, v) in link.query_pairs() {
        let slot = match k.as_ref() {
            "token" => &mut token,
            "state" => &mut state,
            _ => continue,
        };
        if slot.is_some() {
            return Err("duplicate parameter");
        }
        *slot = Some(v.into_owned());
    }
    let (Some(token), Some(state)) = (token, state) else { return Err("missing token or state") };

    let Some(p) = pending.as_ref() else { return Err("no sign-in in progress") };
    if now.duration_since(p.created) > STATE_TTL {
        *pending = None;
        return Err("sign-in attempt expired");
    }
    if !p.matches(&state, now) {
        return Err("state mismatch");
    }
    if !valid_token(&token) {
        return Err("malformed token");
    }
    *pending = None;
    let mut url = Url::parse(base).and_then(|u| u.join("/app")).map_err(|_| "bad base URL")?;
    url.query_pairs_mut().append_pair("access_token", &token);
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = "https://memory-passport-f1fb5efc.base44.app";
    const JWT: &str = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1In0.sig_-abc";

    fn pending() -> (Option<PendingLogin>, String) {
        let p = PendingLogin::new().unwrap();
        let s = p.state().to_string();
        (Some(p), s)
    }

    fn link(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn state_is_random_hex() {
        let (a, b) = (PendingLogin::new().unwrap(), PendingLogin::new().unwrap());
        assert_eq!(a.state().len(), 64);
        assert!(a.state().bytes().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a.state(), b.state());
        let url = browser_login_url(BASE, a.state()).unwrap();
        assert_eq!(url.as_str(), format!("{BASE}/desktop-link?state={}", a.state()));
    }

    #[test]
    fn accepts_matching_link_once() {
        let (mut p, s) = pending();
        let now = Instant::now();
        let url = accept_auth_link(&mut p, &link(&format!("memorypassport://auth?token={JWT}&state={s}")), BASE, now).unwrap();
        assert_eq!(url.as_str(), format!("{BASE}/app?access_token={JWT}"));
        assert!(p.is_none(), "state is single-use");
        let again = accept_auth_link(&mut p, &link(&format!("memorypassport://auth?token={JWT}&state={s}")), BASE, now);
        assert_eq!(again, Err("no sign-in in progress"));
    }

    #[test]
    fn accepts_url_encoded_token_and_trailing_slash() {
        let (mut p, s) = pending();
        let enc = JWT.replace('.', "%2E");
        assert!(accept_auth_link(&mut p, &link(&format!("memorypassport://auth/?state={s}&token={enc}")), BASE, Instant::now()).is_ok());
    }

    #[test]
    fn rejects_wrong_state_without_consuming() {
        let (mut p, s) = pending();
        let now = Instant::now();
        assert_eq!(
            accept_auth_link(&mut p, &link(&format!("memorypassport://auth?token={JWT}&state=wrong")), BASE, now),
            Err("state mismatch")
        );
        assert!(p.is_some());
        assert!(accept_auth_link(&mut p, &link(&format!("memorypassport://auth?token={JWT}&state={s}")), BASE, now).is_ok());
    }

    #[test]
    fn rejects_expired_state() {
        let (mut p, s) = pending();
        let later = Instant::now() + STATE_TTL + Duration::from_secs(1);
        assert_eq!(
            accept_auth_link(&mut p, &link(&format!("memorypassport://auth?token={JWT}&state={s}")), BASE, later),
            Err("sign-in attempt expired")
        );
        assert!(p.is_none());
    }

    #[test]
    fn rejects_malformed_links_and_tokens() {
        let now = Instant::now();
        let (mut p, s) = pending();
        let cases = [
            (format!("memorypassport://auth?token={JWT}"), "missing token or state"),
            (format!("memorypassport://other?token={JWT}&state={s}"), "unexpected link target"),
            (format!("memorypassport://auth/x?token={JWT}&state={s}"), "unexpected link target"),
            (format!("https://auth?token={JWT}&state={s}"), "unexpected scheme"),
            (format!("memorypassport://auth?token={JWT}&token=x&state={s}"), "duplicate parameter"),
            (format!("memorypassport://auth?token=a%20b&state={s}"), "malformed token"),
            (format!("memorypassport://auth?token=a%26x%3D1&state={s}"), "malformed token"),
            (format!("memorypassport://auth?token=&state={s}"), "malformed token"),
            (format!("memorypassport://auth?token={}&state={s}", "a".repeat(MAX_TOKEN_LEN + 1)), "malformed token"),
        ];
        for (l, want) in cases {
            assert_eq!(accept_auth_link(&mut p, &link(&l), BASE, now), Err(want), "{l}");
        }
        assert!(p.is_some(), "rejected links must not consume the pending login");
        let mut none = None;
        assert_eq!(
            accept_auth_link(&mut none, &link(&format!("memorypassport://auth?token={JWT}&state={s}")), BASE, now),
            Err("no sign-in in progress")
        );
    }
}
