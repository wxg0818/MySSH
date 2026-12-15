//! Host key verification against `known_hosts`, as ssh(1) does it.
//!
//! Keys live in `~/.ssh/known_hosts` on every platform, shared with OpenSSH.
//! Up to 1.1.3 the Windows build kept them in `%USERPROFILE%\ssh\known_hosts`
//! (no dot, russh-keys' own choice there); keys pinned in that file are still
//! honoured, but it is never written again.

pub(crate) mod edit;
pub(crate) mod records;

use std::borrow::Cow;
use std::path::{Path, PathBuf};

use russh::keys::{Algorithm, EcdsaCurve, HashAlg, PublicKey};

use crate::ssh::host_key_change::{HostKeyAction, HostKeyChange};
use crate::ssh::known_hosts::edit::LearnOutcome;
use crate::ssh::known_hosts::records::{
    evaluate_file, is_safe_edit_target, parse_endpoint, parse_for_endpoint, read_known_hosts_file,
    FileEval, FileTargetSnapshot, KnownHostsFileKind, KnownHostsSnapshot, RecordMarker,
};

/// What `known_hosts` says about the key a server offered.
pub(crate) enum Verdict {
    /// A saved key matches.
    Known,
    /// No key is saved for the host.
    Unknown,
    /// Keys are saved for the host and the offered one is not among them.
    Changed {
        #[cfg_attr(not(test), allow(dead_code))]
        file: PathBuf,
        /// The types saved, when none is the offered key's.
        #[cfg_attr(not(test), allow(dead_code))]
        pinned: Vec<Algorithm>,
        /// The file is the legacy Windows host key list.
        #[cfg_attr(not(test), allow(dead_code))]
        legacy: bool,
        /// Structured details captured from the same read.
        detail: Box<HostKeyChange>,
    },
    /// The offered key is explicitly marked `@revoked` for this host.
    Revoked { file: PathBuf },
    /// Only `@cert-authority` records exist for this host.
    CertAuthorityOnly { file: PathBuf },
    /// The file could not be read or parsed, or there is no home to find it in.
    Unreadable(PathBuf, String),
}

/// `~/.ssh/known_hosts`, the file new keys are saved to.
pub(crate) fn path() -> Option<PathBuf> {
    home().map(|home| home.join(".ssh").join("known_hosts"))
}

// `USERPROFILE` first on Windows, as russh-keys resolves its own file.
fn home() -> Option<PathBuf> {
    std::env::home_dir()
}

#[cfg(windows)]
fn legacy_path() -> Option<PathBuf> {
    home().map(|home| home.join("ssh").join("known_hosts"))
}

#[cfg(not(windows))]
fn legacy_path() -> Option<PathBuf> {
    None
}

/// The files to consult, in order.
fn files() -> Vec<PathBuf> {
    path().into_iter().chain(legacy_path()).collect()
}

/// Checks `key`, offered by `host:port`, against the saved keys.
pub(crate) fn check(host: &str, port: u16, key: &PublicKey) -> Verdict {
    let legacy = legacy_path();
    check_in_with_legacy(&files(), legacy.as_deref(), host, port, key)
}

/// The first file holding a key for the host decides. Any matching line is
/// enough, as in ssh(1): a stale line next to the right one refuses nothing. A
/// key of a type nobody saved is refused too, as ssh(1) does: else a server
/// that shows only another type, as a man in the middle can, would pass for a
/// new host. Only a genuinely missing file counts as empty.
#[cfg(test)]
fn check_in(files: &[PathBuf], host: &str, port: u16, key: &PublicKey) -> Verdict {
    let legacy = legacy_path();
    check_in_with_legacy(files, legacy.as_deref(), host, port, key)
}

pub(crate) fn check_in_with_legacy(
    files: &[PathBuf],
    legacy_file: Option<&Path>,
    host: &str,
    port: u16,
    key: &PublicKey,
) -> Verdict {
    // No home: nothing to check against, and nowhere a key could be pinned.
    if files.is_empty() {
        return Verdict::Unreadable(
            PathBuf::from("~/.ssh/known_hosts"),
            "no home directory".into(),
        );
    }

    let (endpoint, raw_host) = match parse_endpoint(host, port) {
        Ok(pair) => pair,
        Err(e) => return Verdict::Unreadable(files[0].clone(), e.to_string()),
    };

    let primary_path = &files[0];
    let mut primary_snapshot: Option<FileTargetSnapshot> = None;

    for (idx, file) in files.iter().enumerate() {
        let is_legacy = legacy_file == Some(file.as_path()) || (idx > 0 && legacy_file.is_none());
        let source_kind = if is_legacy {
            KnownHostsFileKind::Legacy
        } else {
            KnownHostsFileKind::Primary
        };

        let bytes_opt = match read_known_hosts_file(file) {
            Ok(b) => b,
            Err(e) => return Verdict::Unreadable(file.clone(), e.to_string()),
        };
        let existed = bytes_opt.is_some();
        let bytes = bytes_opt.unwrap_or_default();

        let parsed = match parse_for_endpoint(&bytes, &endpoint, &raw_host) {
            Ok(p) => p,
            Err(e) => return Verdict::Unreadable(file.clone(), e.to_string()),
        };

        let file_snap = parsed.snapshot(&bytes, existed);
        if idx == 0 {
            primary_snapshot = Some(file_snap.clone());
        }

        // For Primary, target is `file` itself; for Legacy (PinPrimary), write target is `primary_path`.
        let write_target = if is_legacy { primary_path } else { file };
        let writable_safe = is_safe_edit_target(write_target);

        match evaluate_file(&parsed, key, source_kind, writable_safe) {
            FileEval::NoRecords => continue,
            FileEval::Known => return Verdict::Known,
            FileEval::Revoked => return Verdict::Revoked { file: file.clone() },
            FileEval::CertAuthorityOnly => {
                return Verdict::CertAuthorityOnly { file: file.clone() }
            }
            FileEval::Changed {
                saved_keys,
                pinned_other_types,
                old_key,
                action,
                reason,
            } => {
                let message =
                    changed_message(host, port, key, file, &pinned_other_types, is_legacy);
                let (new_key_type, _) = key_type(&key.algorithm());
                let snapshot = KnownHostsSnapshot {
                    primary: primary_snapshot.unwrap_or(FileTargetSnapshot {
                        existed: false,
                        records: Vec::new(),
                    }),
                    legacy: if is_legacy { Some(file_snap) } else { None },
                };
                let write_file = match action {
                    HostKeyAction::Replace => Some(file.clone()),
                    HostKeyAction::PinPrimary => Some(primary_path.clone()),
                    HostKeyAction::ReviewOnly => None,
                };
                let detail = HostKeyChange::new(
                    endpoint,
                    raw_host,
                    key.clone(),
                    new_key_type,
                    saved_keys,
                    old_key.map(|k| *k),
                    file.clone(),
                    write_file,
                    if is_legacy { Some(file.clone()) } else { None },
                    is_legacy,
                    action,
                    reason,
                    snapshot,
                    message,
                );
                return Verdict::Changed {
                    file: file.clone(),
                    pinned: pinned_other_types,
                    legacy: is_legacy,
                    detail: Box::new(detail),
                };
            }
        }
    }

    Verdict::Unknown
}

/// Saves a key first seen on this connection (trust on first use), coordinated
/// under `known_hosts.myssh.lock` with a re-check before writing (Section 6.2).
pub(crate) fn learn_coordinated(host: &str, port: u16, key: &PublicKey) -> LearnOutcome {
    let legacy = legacy_path();
    edit::learn_under_lock(&files(), legacy.as_deref(), host, port, key)
}

/// The host key algorithms asked for when nothing is pinned: russh 0.46's list,
/// which the original build shipped with, then P-384, last so that no server that worked
/// shows another key; some devices have no other (Cisco RoomOS set to ECDSA).
/// `ssh-rsa` (SHA-1) only after all of them, for servers before OpenSSH 7.2
/// that have nothing else (RHEL 6).
const KEY_ORDER: &[Algorithm] = &[
    Algorithm::Ed25519,
    Algorithm::Ecdsa {
        curve: EcdsaCurve::NistP256,
    },
    Algorithm::Ecdsa {
        curve: EcdsaCurve::NistP521,
    },
    Algorithm::Rsa {
        hash: Some(HashAlg::Sha256),
    },
    Algorithm::Rsa {
        hash: Some(HashAlg::Sha512),
    },
    Algorithm::Ecdsa {
        curve: EcdsaCurve::NistP384,
    },
    Algorithm::Rsa { hash: None },
];

/// Host key algorithms for `host:port`, those of the keys saved for it first,
/// as ssh(1) orders them: a server with several keys then shows the pinned one
/// rather than one of another type that would be taken as new.
pub(crate) fn preferred(host: &str, port: u16) -> Cow<'static, [Algorithm]> {
    preferred_in(&files(), host, port)
}

fn preferred_in(files: &[PathBuf], host: &str, port: u16) -> Cow<'static, [Algorithm]> {
    let Ok((endpoint, raw_host)) = parse_endpoint(host, port) else {
        return Cow::Borrowed(KEY_ORDER);
    };
    let Some(saved) = files.iter().find_map(|file| {
        let bytes = read_known_hosts_file(file).ok()??;
        let parsed = parse_for_endpoint(&bytes, &endpoint, &raw_host).ok()?;
        let keys: Vec<PublicKey> = parsed
            .matched
            .into_iter()
            .filter(|m| m.marker == RecordMarker::None)
            .map(|m| m.key)
            .collect();
        if keys.is_empty() {
            None
        } else {
            Some(keys)
        }
    }) else {
        return Cow::Borrowed(KEY_ORDER);
    };
    let (mut order, rest): (Vec<Algorithm>, Vec<Algorithm>) = KEY_ORDER
        .iter()
        .cloned()
        // A saved RSA key brings ssh-rsa along, after both SHA-2 forms: an
        // OpenSSH before 7.2 shows that key no other way.
        .partition(|algo| saved.iter().any(|k| signs_with(k, algo)));
    order.extend(rest);
    Cow::Owned(order)
}

/// Types compare by key: an RSA key is one type whatever hash it signs with.
pub(crate) fn same_type(a: &PublicKey, b: &PublicKey) -> bool {
    match (a.algorithm(), b.algorithm()) {
        (Algorithm::Rsa { .. }, Algorithm::Rsa { .. }) => true,
        (left, right) => left == right,
    }
}

fn signs_with(key: &PublicKey, algo: &Algorithm) -> bool {
    match algo {
        Algorithm::Rsa { .. } => key.algorithm().is_rsa(),
        _ => key.algorithm() == *algo,
    }
}

/// The host as a refusal names it.
fn who(host: &str, port: u16) -> String {
    if port == 22 {
        host.to_string()
    } else {
        format!("{host} port {port}")
    }
}

/// The key type as `ssh-keygen -l` names it, with the curve, since a server can
/// change curves, and the name OpenSSH gives the server's file for it.
pub(crate) fn key_type(algorithm: &Algorithm) -> (String, Option<&'static str>) {
    match algorithm {
        Algorithm::Ed25519 => ("ED25519".into(), Some("ed25519")),
        Algorithm::Ecdsa { curve } => {
            let bits = match curve {
                EcdsaCurve::NistP256 => 256,
                EcdsaCurve::NistP384 => 384,
                EcdsaCurve::NistP521 => 521,
            };
            (format!("ECDSA P-{bits}"), Some("ecdsa"))
        }
        Algorithm::Rsa { .. } => ("RSA".into(), Some("rsa")),
        other => (other.to_string(), None),
    }
}

/// Shown when a saved key no longer matches. The first ':' closes the headline,
/// so a frontend that cuts there (the TUI status bar) keeps just that.
pub(crate) fn changed_message(
    host: &str,
    port: u16,
    key: &PublicKey,
    file: &Path,
    pinned: &[Algorithm],
    legacy: bool,
) -> String {
    // `ssh-keygen -R` wants `[host]:port` off port 22; quoted, or zsh takes it
    // for a glob.
    let target = if port == 22 {
        host.to_string()
    } else {
        format!("[{host}]:{port}")
    };
    let (kind, server_file) = key_type(&key.algorithm());
    let saved = if pinned.is_empty() {
        "the one".to_string()
    } else {
        let types: Vec<String> = pinned.iter().map(|a| key_type(a).0).collect();
        format!("the {} key", types.join(" or "))
    };
    let whose = if legacy {
        ", the legacy Windows list, which PuTTY and OpenSSH never read"
    } else {
        ""
    };
    let how = server_file
        .map(|name| format!(", e.g. with ssh-keygen -lf /etc/ssh/ssh_host_{name}_key.pub"))
        .unwrap_or_default();
    format!(
        "Host key of {who} has changed: its {kind} key {fingerprint} does not match \
         {saved} saved in {file}{whose}. If the server was reinstalled or replaced, \
         check that key on the server{how}, then remove the old one with \
         ssh-keygen -R \"{target}\" -f \"{file}\". \
         Otherwise someone may be intercepting the connection.",
        who = who(host, port),
        fingerprint = key.fingerprint(HashAlg::Sha256),
        file = file.display(),
    )
}

/// Shown when a host key is explicitly revoked via `@revoked`.
pub(crate) fn revoked_message(host: &str, port: u16, key: &PublicKey, file: &Path) -> String {
    format!(
        "Host key of {} is revoked: {} is marked @revoked in {}",
        who(host, port),
        key.fingerprint(HashAlg::Sha256),
        file.display()
    )
}

/// Shown when only `@cert-authority` entries exist for the host.
pub(crate) fn cert_authority_message(host: &str, port: u16, file: &Path) -> String {
    format!(
        "Host key of {} could not be verified: only @cert-authority entries exist in {}",
        who(host, port),
        file.display()
    )
}

/// Shown when a `known_hosts` file cannot be used: the connection is refused
/// rather than let an unchecked key in.
pub(crate) fn unreadable_message(host: &str, port: u16, file: &Path, error: &str) -> String {
    format!(
        "Host key of {} could not be checked: {} is unreadable ({error})",
        who(host, port),
        file.display()
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh::host_key_change::HostKeyReason;
    use russh::keys::ssh_key::private::RsaKeypair;
    use russh::keys::PrivateKey;
    use std::io::Write;

    fn ed25519() -> PublicKey {
        let mut rng = russh::keys::key::safe_rng();
        PrivateKey::random(&mut rng, Algorithm::Ed25519)
            .expect("ed25519 key")
            .public_key()
            .clone()
    }

    fn rsa() -> PublicKey {
        let mut rng = russh::keys::key::safe_rng();
        let pair = RsaKeypair::random(&mut rng, 2048).expect("rsa key");
        PrivateKey::from(pair).public_key().clone()
    }

    fn write(file: &Path, lines: &[String]) {
        let mut f = std::fs::File::create(file).expect("create");
        for line in lines {
            writeln!(f, "{line}").expect("write");
        }
    }

    fn line(host: &str, key: &PublicKey) -> String {
        format!("{host} {}", key.to_openssh().expect("openssh line"))
    }

    #[test]
    fn a_saved_key_is_known_and_a_different_one_changed() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("known_hosts");
        let (server, other) = (ed25519(), ed25519());
        write(&file, &[line("10.0.0.5", &server)]);
        let files = [file.clone()];

        assert!(matches!(
            check_in(&files, "10.0.0.5", 22, &server),
            Verdict::Known
        ));
        match check_in(&files, "10.0.0.5", 22, &other) {
            Verdict::Changed {
                file: path,
                pinned,
                legacy,
                detail,
            } => {
                assert_eq!(path, file);
                assert!(pinned.is_empty());
                assert!(!legacy);
                assert_eq!(detail.action(), HostKeyAction::Replace);
                assert_eq!(
                    detail.old_fingerprint(),
                    Some(server.fingerprint(HashAlg::Sha256).to_string().as_str())
                );
                assert_eq!(
                    detail.new_fingerprint(),
                    other.fingerprint(HashAlg::Sha256).to_string()
                );
            }
            _ => panic!("expected a changed key"),
        }
        assert!(matches!(
            check_in(&files, "10.0.0.6", 22, &other),
            Verdict::Unknown
        ));
    }

    #[test]
    fn a_stale_line_next_to_the_right_one_is_no_refusal() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("known_hosts");
        let (old, new) = (ed25519(), ed25519());
        write(&file, &[line("vm", &old), line("vm", &new)]);
        assert!(matches!(check_in(&[file], "vm", 22, &new), Verdict::Known));
    }

    #[test]
    fn multiple_different_same_type_keys_are_review_only() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("known_hosts");
        let (a, d, b) = (ed25519(), ed25519(), ed25519());
        write(&file, &[line("vm", &a), line("vm", &d)]);
        match check_in(&[file], "vm", 22, &b) {
            Verdict::Changed { detail, .. } => {
                assert_eq!(detail.action(), HostKeyAction::ReviewOnly);
                assert_eq!(detail.reason(), Some(HostKeyReason::MultipleKeys));
                assert_eq!(detail.saved_keys().len(), 2);
            }
            _ => panic!("expected Changed"),
        }
    }

    #[test]
    fn the_first_file_with_a_key_for_the_host_decides() {
        let dir = tempfile::tempdir().unwrap();
        let (primary, legacy) = (dir.path().join("a"), dir.path().join("b"));
        let (server, stale) = (ed25519(), ed25519());
        let files = [primary.clone(), legacy.clone()];

        // The legacy pin still refuses a key nobody saved elsewhere...
        write(&legacy, &[line("vm", &stale)]);
        match check_in_with_legacy(&files, Some(&legacy), "vm", 22, &server) {
            Verdict::Changed {
                file,
                legacy: is_leg,
                detail,
                ..
            } => {
                assert_eq!(file, legacy);
                assert!(is_leg);
                assert_eq!(detail.action(), HostKeyAction::PinPrimary);
                assert_eq!(detail.write_file(), Some(primary.as_path()));
            }
            _ => panic!("expected the legacy pin to refuse"),
        }
        // Legacy with multiple key types -> LegacyMultiple (review only).
        write(&legacy, &[line("vm", &stale), line("vm", &rsa())]);
        match check_in_with_legacy(&files, Some(&legacy), "vm", 22, &server) {
            Verdict::Changed { detail, .. } => {
                assert_eq!(detail.action(), HostKeyAction::ReviewOnly);
                assert_eq!(detail.reason(), Some(HostKeyReason::LegacyMultiple));
            }
            _ => panic!("expected LegacyMultiple"),
        }
        // ...until the key is saved in the primary file, which is read first.
        write(&primary, &[line("vm", &server)]);
        assert!(matches!(
            check_in_with_legacy(&files, Some(&legacy), "vm", 22, &server),
            Verdict::Known
        ));
        // A stale primary pin is never overruled by the legacy file.
        write(&primary, &[line("vm", &stale)]);
        write(&legacy, &[line("vm", &server)]);
        match check_in_with_legacy(&files, Some(&legacy), "vm", 22, &server) {
            Verdict::Changed {
                file,
                legacy: is_leg,
                detail,
                ..
            } => {
                assert_eq!(file, primary);
                assert!(!is_leg);
                assert_eq!(detail.action(), HostKeyAction::Replace);
            }
            _ => panic!("expected the primary pin to refuse"),
        }
    }

    #[test]
    fn a_key_of_a_type_nobody_saved_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("known_hosts");
        write(&file, &[line("vm", &ed25519())]);
        let p384 = russh::keys::parse_public_key_base64(
            "AAAAE2VjZHNhLXNoYTItbmlzdHAzODQAAAAIbmlzdHAzODQAAABhBPsWebQPfTKmztyvWSqgE1HXWtAJwl6Y\
             YUx43JswHMefMvUBiOAnCS20o697vnbFr6WtNWGsTt48NyDfBtwezmZ4wyhOqDnd7kJL8MUsWd3S7E4xe5RBd\
             U39kfoUDZ2WOQ==",
        )
        .expect("p384 key");
        match check_in(std::slice::from_ref(&file), "vm", 22, &p384) {
            Verdict::Changed {
                file: path,
                pinned,
                detail,
                ..
            } => {
                assert_eq!(path, file);
                assert_eq!(pinned, [Algorithm::Ed25519]);
                assert_eq!(detail.action(), HostKeyAction::ReviewOnly);
                assert_eq!(detail.reason(), Some(HostKeyReason::DifferentType));
            }
            _ => panic!("a key of another type passed for a new host"),
        }
        assert!(matches!(
            check_in(&[file], "other", 22, &p384),
            Verdict::Unknown
        ));
    }

    #[test]
    fn no_home_refuses_rather_than_trust_anything() {
        assert!(matches!(
            check_in(&[], "vm", 22, &ed25519()),
            Verdict::Unreadable(..)
        ));
    }

    #[test]
    fn directory_and_broken_symlink_are_unreadable_not_unknown() {
        let dir = tempfile::tempdir().unwrap();
        let as_dir = dir.path().join("known_hosts_dir");
        std::fs::create_dir(&as_dir).unwrap();
        assert!(matches!(
            check_in(&[as_dir], "vm", 22, &ed25519()),
            Verdict::Unreadable(..)
        ));

        #[cfg(unix)]
        {
            let broken = dir.path().join("broken_known_hosts");
            std::os::unix::fs::symlink(dir.path().join("missing_target"), &broken).unwrap();
            assert!(matches!(
                check_in(&[broken], "vm", 22, &ed25519()),
                Verdict::Unreadable(..)
            ));
        }
    }

    #[test]
    fn a_mixed_case_name_finds_the_pin_ssh_wrote_in_lower_case() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("known_hosts");
        let (server, other) = (ed25519(), ed25519());
        write(&file, &[line("build.corp.lan", &server)]);
        let files = [file.clone()];
        assert!(matches!(
            check_in(&files, "Build.Corp.lan", 22, &server),
            Verdict::Known
        ));
        assert!(matches!(
            check_in(&files, "Build.Corp.lan", 22, &other),
            Verdict::Changed { .. }
        ));
    }

    #[test]
    fn saved_types_are_preferred() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("known_hosts");
        write(&file, &[]);
        let files = [file.clone()];
        assert_eq!(preferred_in(&files, "vm", 22), KEY_ORDER);

        let ecdsa = russh::keys::parse_public_key_base64(
            "AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBAdX7uLfmKNNWdDCmvSEIf+RcVQX7pM+\
             X+JsRGPG88ZBnYMJCOypWfiNliHIPyo8fNivzpE4a6ZynYc8KHiEz+4=",
        )
        .expect("ecdsa key");
        write(&file, &[line("vm", &ecdsa)]);
        let order = preferred_in(&files, "vm", 22);
        let p256 = Algorithm::Ecdsa {
            curve: EcdsaCurve::NistP256,
        };
        assert_eq!(order.first(), Some(&p256));
        assert_eq!(order.len(), KEY_ORDER.len());
    }

    #[test]
    fn a_p384_pin_is_asked_for() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("known_hosts");
        let p384 = russh::keys::parse_public_key_base64(
            "AAAAE2VjZHNhLXNoYTItbmlzdHAzODQAAAAIbmlzdHAzODQAAABhBPsWebQPfTKmztyvWSqgE1HXWtAJwl6Y\
             YUx43JswHMefMvUBiOAnCS20o697vnbFr6WtNWGsTt48NyDfBtwezmZ4wyhOqDnd7kJL8MUsWd3S7E4xe5RBd\
             U39kfoUDZ2WOQ==",
        )
        .expect("p384 key");
        write(&file, &[line("vm", &p384)]);
        let order = preferred_in(&[file], "vm", 22);
        let p384 = Algorithm::Ecdsa {
            curve: EcdsaCurve::NistP384,
        };
        assert_eq!(order.first(), Some(&p384));
        assert_eq!(order.len(), KEY_ORDER.len());
    }

    #[test]
    fn nothing_pinned_asks_for_p384_then_sha1_last() {
        let p384 = Algorithm::Ecdsa {
            curve: EcdsaCurve::NistP384,
        };
        assert_eq!(
            KEY_ORDER[KEY_ORDER.len() - 2..],
            [p384, Algorithm::Rsa { hash: None }]
        );
    }

    #[test]
    fn an_rsa_pin_asks_for_sha2_then_sha1() {
        let pinned = rsa();
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("known_hosts");
        write(&file, &[line("vm", &pinned)]);
        let order = preferred_in(&[file], "vm", 22);
        assert_eq!(
            order[..3],
            [
                Algorithm::Rsa {
                    hash: Some(HashAlg::Sha256)
                },
                Algorithm::Rsa {
                    hash: Some(HashAlg::Sha512)
                },
                Algorithm::Rsa { hash: None },
            ]
        );
        assert_eq!(order[3], Algorithm::Ed25519);
    }

    #[test]
    fn an_rsa_pin_holds_whatever_hash_was_negotiated() {
        let pinned = rsa();
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("known_hosts");
        write(&file, &[line("vm", &pinned)]);
        let files = [file.clone()];
        assert!(matches!(
            check_in(&files, "vm", 22, &pinned),
            Verdict::Known
        ));
        match check_in(&files, "vm", 22, &rsa()) {
            Verdict::Changed {
                file: path,
                pinned: p,
                detail,
                ..
            } => {
                assert_eq!((path, p), (file, vec![]));
                assert_eq!(detail.action(), HostKeyAction::Replace);
            }
            _ => panic!("an RSA key under another hash name slipped past the pin"),
        }
    }

    #[test]
    fn the_refusal_names_the_key_the_file_and_the_remedy() {
        let file = Path::new("/home/me/.ssh/known_hosts");
        let key = ed25519();
        let message = changed_message("10.0.0.5", 2222, &key, file, &[], false);
        assert_eq!(
            message.split(':').next(),
            Some("Host key of 10.0.0.5 port 2222 has changed")
        );
        let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
        assert!(message.contains(&format!(
            "its ED25519 key {fingerprint} does not match the one saved in /home/me/.ssh/known_hosts."
        )));
        assert!(message.contains("ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub"));
        assert!(
            message.contains("ssh-keygen -R \"[10.0.0.5]:2222\" -f \"/home/me/.ssh/known_hosts\"")
        );
        assert!(!message.contains("PuTTY"));
    }

    #[test]
    fn a_refusal_names_the_saved_type_when_another_is_offered() {
        let file = Path::new("/home/me/.ssh/known_hosts");
        let p256 = Algorithm::Ecdsa {
            curve: EcdsaCurve::NistP256,
        };
        let message = changed_message(
            "vm",
            22,
            &ed25519(),
            file,
            std::slice::from_ref(&p256),
            false,
        );
        assert!(message
            .contains("does not match the ECDSA P-256 key saved in /home/me/.ssh/known_hosts."));
        let rsa_algo = Algorithm::Rsa { hash: None };
        let message = changed_message("vm", 22, &ed25519(), file, &[p256, rsa_algo], false);
        assert!(message.contains("does not match the ECDSA P-256 or RSA key saved in"));
    }

    #[test]
    fn a_legacy_refusal_identifies_the_older_windows_list() {
        let file = Path::new(r"C:\Users\me\ssh\known_hosts");
        let message = changed_message("192.168.1.25", 22, &ed25519(), file, &[], true);
        assert_eq!(
            message.split(':').next(),
            Some("Host key of 192.168.1.25 has changed")
        );
        assert!(message.contains(
            r"saved in C:\Users\me\ssh\known_hosts, the legacy Windows list, which PuTTY and OpenSSH never read."
        ));
        assert!(
            message.contains(r#"ssh-keygen -R "192.168.1.25" -f "C:\Users\me\ssh\known_hosts""#)
        );
    }

    #[cfg(windows)]
    #[test]
    fn the_legacy_file_is_still_read() {
        let home = tempfile::tempdir().unwrap();
        std::env::set_var("USERPROFILE", home.path());
        let key = ed25519();
        let legacy = legacy_path().expect("legacy path");
        assert_eq!(legacy, home.path().join("ssh").join("known_hosts"));
        std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        write(&legacy, &[line("vm", &key)]);
        assert_eq!(path(), Some(home.path().join(".ssh").join("known_hosts")));
        assert!(matches!(check("vm", 22, &key), Verdict::Known));
        assert!(matches!(
            check("vm", 22, &ed25519()),
            Verdict::Changed { legacy: true, .. }
        ));
    }
}
