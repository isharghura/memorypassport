//! Connection tokens live in the macOS login Keychain as generic passwords (service `memory-passport`,
//! account = client type). The connector reads them with
//! `/usr/bin/security find-generic-password -s memory-passport -a <account> -w`.
//!
//! Items are written through `/usr/bin/security` itself (not the Security framework from this app) because a
//! keychain item's ACL trusts the process that created it: an item created by Memory Passport makes macOS show an
//! "allow access" prompt every time the connector's `security` call reads it, while an item created by `security`
//! is readable by that same tool without a prompt. The token is passed on stdin (`security -i`), never in argv.

use crate::clients::KEYCHAIN_SERVICE;
use std::io::Write;
use std::process::{Command, Stdio};

const SECURITY: &str = "/usr/bin/security";

/// Tokens and accounts are restricted to characters that need no quoting in `security -i` command lines.
fn is_safe(s: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "._~+/=-".contains(c))
}

fn exists(account: &str) -> bool {
    // Attribute lookup only (no -w): never needs keychain access approval.
    Command::new(SECURITY)
        .args(["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

pub fn set_token(account: &str, token: &str) -> Result<(), String> {
    if !is_safe(account) || !is_safe(token) {
        return Err("The connection token contains unexpected characters. Create a new connection and try again.".into());
    }
    // Replace any older item (possibly created with a different ACL) instead of updating it in place.
    delete_token(account)?;
    let mut child = Command::new(SECURITY)
        .arg("-i")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not run the macOS Keychain tool: {e}"))?;
    {
        let mut stdin = child.stdin.take().ok_or("Could not talk to the macOS Keychain tool.")?;
        let line = format!(
            "add-generic-password -U -s {KEYCHAIN_SERVICE} -a {account} -l memory-passport-{account} -D connection-token -w {token}\n"
        );
        stdin
            .write_all(line.as_bytes())
            .map_err(|e| format!("Could not save the token to the macOS Keychain: {e}"))?;
    }
    let out = child.wait_with_output().map_err(|e| format!("Could not save the token to the macOS Keychain: {e}"))?;
    if !exists(account) {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Could not save the token to the macOS Keychain: {}", err.trim()));
    }
    Ok(())
}

pub fn delete_token(account: &str) -> Result<(), String> {
    if !exists(account) {
        return Ok(());
    }
    let out = Command::new(SECURITY)
        .args(["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account])
        .output()
        .map_err(|e| format!("Could not run the macOS Keychain tool: {e}"))?;
    if out.status.success() || !exists(account) {
        Ok(())
    } else {
        Err(format!(
            "Could not remove the token from the macOS Keychain: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ))
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn rejects_unquotable_values() {
        assert!(is_safe("mp_AbC-123.x"));
        assert!(!is_safe("a b"));
        assert!(!is_safe("a\"b"));
        assert!(!is_safe(""));
    }

    /// Writes a token, reads it back with the exact `security` call the connector uses (must not prompt), then
    /// deletes it. Touches the real login keychain, so it only runs on request: `cargo test -- --ignored keychain`.
    #[test]
    #[ignore]
    fn keychain_round_trip_matches_security_cli() {
        let account = "test";
        let token = format!("mp_roundtrip_{}", std::process::id());
        set_token(account, &token).unwrap();
        let t = std::time::Instant::now();
        let out = Command::new(SECURITY)
            .args(["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"])
            .output()
            .unwrap();
        let elapsed = t.elapsed();
        let read = String::from_utf8_lossy(&out.stdout).trim().to_string();
        delete_token(account).unwrap();
        assert!(out.status.success(), "security failed: {}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(read, token);
        // A keychain access prompt would block for seconds; a trusted read returns immediately.
        assert!(elapsed < std::time::Duration::from_secs(2), "read took {elapsed:?} (access prompt?)");
        assert!(!exists(account), "item should be deleted");
    }
}
