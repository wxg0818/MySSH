//! Byte-preserving OpenSSH `known_hosts` parser, host matcher, and edit planner.
//!
//! Operates directly on raw file bytes so comments, blank lines, whitespace
//! separators, CRLF line endings, missing trailing newlines, and non-UTF-8
//! trailing comments on unrelated lines are preserved byte-for-byte.

use std::collections::HashSet;
use std::io;
use std::net::Ipv6Addr;
use std::ops::Range;
use std::path::Path;

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine as _;
use hmac::{Hmac, KeyInit, Mac};
use russh::keys::{Algorithm, HashAlg, PublicKey};
use sha1::Sha1;

use crate::ssh::host_key_change::{Endpoint, HostKeyAction, HostKeyReason, SavedHostKey};
use crate::ssh::known_hosts::{key_type, same_type};

type HmacSha1 = Hmac<Sha1>;

/// Whether a `known_hosts` record came from the standard `~/.ssh/known_hosts`
/// file or the read-only legacy Windows `%USERPROFILE%\ssh\known_hosts` file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum KnownHostsFileKind {
    Primary,
    Legacy,
}

/// Optional `@marker` prefix on a `known_hosts` line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RecordMarker {
    None,
    Revoked,
    CertAuthority,
}

/// Error returned while reading, parsing, or planning edits for `known_hosts`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RecordsError {
    InvalidEndpoint(String),
    Io { message: String },
    Format { line: usize, message: String },
    PlanFailed(String),
}

impl std::fmt::Display for RecordsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidEndpoint(msg) => write!(f, "invalid host endpoint: {msg}"),
            Self::Io { message } => f.write_str(message),
            Self::Format { line, message } => {
                write!(f, "malformed known_hosts entry at line {line}: {message}")
            }
            Self::PlanFailed(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for RecordsError {}

/// Validates and normalizes `(host, port)` into an [`Endpoint`] and its
/// canonical raw (unbracketed) display form.
pub(crate) fn parse_endpoint(host: &str, port: u16) -> Result<(Endpoint, String), RecordsError> {
    if port == 0 {
        return Err(RecordsError::InvalidEndpoint("port cannot be 0".into()));
    }
    let trimmed = host;
    if trimmed.is_empty() {
        return Err(RecordsError::InvalidEndpoint("host cannot be empty".into()));
    }

    let inner = if let Some(stripped) = trimmed.strip_prefix('[').and_then(|s| s.strip_suffix(']'))
    {
        if !is_valid_ipv6_literal(stripped) {
            return Err(RecordsError::InvalidEndpoint(
                "brackets are only valid around a single IPv6 literal".into(),
            ));
        }
        stripped
    } else {
        if trimmed.contains('[') || trimmed.contains(']') {
            return Err(RecordsError::InvalidEndpoint(
                "unexpected bracket in host".into(),
            ));
        }
        trimmed
    };

    if inner.is_empty() {
        return Err(RecordsError::InvalidEndpoint("host cannot be empty".into()));
    }
    if inner.starts_with('@') || inner.starts_with('#') || inner.starts_with('|') {
        return Err(RecordsError::InvalidEndpoint(
            "host cannot start with a known_hosts marker or hash prefix".into(),
        ));
    }
    for ch in inner.chars() {
        if ch.is_control()
            || ch.is_whitespace()
            || matches!(ch, ',' | '*' | '?' | '!' | '[' | ']' | '|')
        {
            return Err(RecordsError::InvalidEndpoint(
                "host contains forbidden known_hosts characters".into(),
            ));
        }
    }

    let normalized = inner.to_ascii_lowercase();
    Ok((
        Endpoint::from_normalized(normalized, port),
        inner.to_string(),
    ))
}

fn is_valid_ipv6_literal(value: &str) -> bool {
    if value.is_empty() || value.contains('[') || value.contains(']') {
        return false;
    }
    let addr_part = value.split('%').next().unwrap_or(value);
    addr_part.parse::<Ipv6Addr>().is_ok()
}

/// Formats an endpoint into the canonical OpenSSH `known_hosts` host field.
pub(crate) fn format_host_field(endpoint: &Endpoint) -> String {
    if endpoint.port() == 22 {
        endpoint.host().to_string()
    } else {
        format!("[{}]:{}", endpoint.host(), endpoint.port())
    }
}

/// Reads a `known_hosts` file, distinguishing a genuinely missing file
/// (`Ok(None)`) from broken symlinks, directories, permission errors, and I/O
/// failures (`Err`).
pub(crate) fn read_known_hosts_file(path: &Path) -> Result<Option<Vec<u8>>, RecordsError> {
    match std::fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => {
            return Err(RecordsError::Io {
                message: format!("cannot inspect {}: {e}", path.display()),
            });
        }
        Ok(meta) => {
            if meta.is_dir() {
                return Err(RecordsError::Io {
                    message: format!("{} is a directory", path.display()),
                });
            }
            if meta.file_type().is_symlink() {
                // Verify target exists and is not a directory.
                match std::fs::metadata(path) {
                    Ok(target_meta) if target_meta.is_dir() => {
                        return Err(RecordsError::Io {
                            message: format!("{} links to a directory", path.display()),
                        });
                    }
                    Err(e) => {
                        return Err(RecordsError::Io {
                            message: format!(
                                "{} is a broken or unreadable symlink: {e}",
                                path.display()
                            ),
                        });
                    }
                    Ok(_) => {}
                }
            }
        }
    }

    std::fs::read(path).map(Some).map_err(|e| RecordsError::Io {
        message: format!("cannot read {}: {e}", path.display()),
    })
}

/// Checks whether an existing path is safe for atomic replacement (regular file,
/// not a symlink, single hard link on Unix, not read-only on Windows).
pub(crate) fn is_safe_edit_target(path: &Path) -> bool {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return true,
        Err(_) => return false,
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() > 1 {
            return false;
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if meta.permissions().readonly()
            || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
        {
            return false;
        }
    }
    true
}

/// Byte layout of a single physical line in a `known_hosts` file.
#[derive(Debug, Clone)]
pub(crate) struct RawLine {
    /// 1-based physical line number.
    pub(crate) line_no: usize,
    /// Byte range of line content excluding `\r\n` or `\n`.
    pub(crate) content: Range<usize>,
    /// Byte range of line ending (`\r\n`, `\n`, or empty at EOF).
    pub(crate) eol: Range<usize>,
}

/// Parsed fields of a line that matched the target endpoint.
#[derive(Debug, Clone)]
pub(crate) struct MatchedRecord {
    pub(crate) line_index: usize,
    pub(crate) marker: RecordMarker,
    pub(crate) is_pattern: bool,
    pub(crate) hosts_range: Range<usize>,
    pub(crate) algo_range: Range<usize>,
    pub(crate) blob_range: Range<usize>,
    /// Matched host entries (original bytes, in file order).
    pub(crate) matched_hosts: Vec<Vec<u8>>,
    /// Unmatched host entries on a comma-separated line (original bytes, in file order).
    pub(crate) remaining_hosts: Vec<Vec<u8>>,
    pub(crate) key: PublicKey,
}

/// Result of parsing a `known_hosts` byte buffer for one endpoint.
#[derive(Debug, Clone)]
pub(crate) struct ParsedFile {
    pub(crate) lines: Vec<RawLine>,
    pub(crate) matched: Vec<MatchedRecord>,
}

/// Snapshot of all target-matching records in one file, used to detect external
/// modifications to the target endpoint while allowing edits to other hosts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TargetRecordSnapshot {
    pub(crate) raw_line: Vec<u8>,
    pub(crate) marker: RecordMarker,
    pub(crate) matched_host_fields: Vec<Vec<u8>>,
    pub(crate) key_openssh: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FileTargetSnapshot {
    pub(crate) existed: bool,
    pub(crate) records: Vec<TargetRecordSnapshot>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct KnownHostsSnapshot {
    pub(crate) primary: FileTargetSnapshot,
    pub(crate) legacy: Option<FileTargetSnapshot>,
}

impl ParsedFile {
    pub(crate) fn snapshot(&self, raw: &[u8], existed: bool) -> FileTargetSnapshot {
        let records = self
            .matched
            .iter()
            .map(|m| {
                let line = &self.lines[m.line_index];
                TargetRecordSnapshot {
                    raw_line: raw[line.content.clone()].to_vec(),
                    marker: m.marker,
                    matched_host_fields: m.matched_hosts.clone(),
                    key_openssh: m.key.to_openssh().unwrap_or_default(),
                }
            })
            .collect();
        FileTargetSnapshot { existed, records }
    }
}

/// Splits `raw` into physical lines preserving exact byte ranges and EOLs.
pub(crate) fn split_lines(raw: &[u8]) -> Vec<RawLine> {
    let mut lines = Vec::new();
    let mut start = 0usize;
    let mut line_no = 1usize;

    while start < raw.len() {
        let rel_nl = raw[start..].iter().position(|&b| b == b'\n');
        match rel_nl {
            Some(pos) => {
                let nl_idx = start + pos;
                let content_end = if nl_idx > start && raw[nl_idx - 1] == b'\r' {
                    nl_idx - 1
                } else {
                    nl_idx
                };
                lines.push(RawLine {
                    line_no,
                    content: start..content_end,
                    eol: content_end..(nl_idx + 1),
                });
                start = nl_idx + 1;
            }
            None => {
                lines.push(RawLine {
                    line_no,
                    content: start..raw.len(),
                    eol: raw.len()..raw.len(),
                });
                start = raw.len();
            }
        }
        line_no += 1;
    }

    lines
}

/// Extracts the next ASCII whitespace-delimited token range within `raw[pos..end]`.
fn next_token(raw: &[u8], mut pos: usize, end: usize) -> Option<(Range<usize>, usize)> {
    while pos < end && (raw[pos] == b' ' || raw[pos] == b'\t') {
        pos += 1;
    }
    if pos >= end {
        return None;
    }
    let start = pos;
    while pos < end && raw[pos] != b' ' && raw[pos] != b'\t' {
        pos += 1;
    }
    Some((start..pos, pos))
}

enum HostMatchOutcome {
    NoMatch,
    Matched {
        is_pattern: bool,
        matched_hosts: Vec<Vec<u8>>,
        remaining_hosts: Vec<Vec<u8>>,
    },
}

/// Parses `raw` for `endpoint` (`raw_host` is the unbracketed original hostname).
pub(crate) fn parse_for_endpoint(
    raw: &[u8],
    endpoint: &Endpoint,
    raw_host: &str,
) -> Result<ParsedFile, RecordsError> {
    let lines = split_lines(raw);
    let mut matched = Vec::new();

    for (line_index, line) in lines.iter().enumerate() {
        let end = line.content.end;
        let Some((first_range, after_first)) = next_token(raw, line.content.start, end) else {
            continue; // blank line
        };
        if raw[first_range.start] == b'#' {
            continue; // comment line
        }

        let (marker, hosts_range, after_hosts) = if raw[first_range.start] == b'@' {
            let marker_bytes = &raw[first_range.clone()];
            let marker = if marker_bytes == b"@revoked" {
                RecordMarker::Revoked
            } else if marker_bytes == b"@cert-authority" {
                RecordMarker::CertAuthority
            } else {
                return Err(RecordsError::Format {
                    line: line.line_no,
                    message: "unknown @marker cannot be safely evaluated".into(),
                });
            };
            let Some((h_range, after_h)) = next_token(raw, after_first, end) else {
                return Err(RecordsError::Format {
                    line: line.line_no,
                    message: "marker line missing host field".into(),
                });
            };
            (marker, h_range, after_h)
        } else {
            (RecordMarker::None, first_range, after_first)
        };

        let hosts_bytes = &raw[hosts_range.clone()];
        let outcome = match_hosts_field(hosts_bytes, endpoint, raw_host, line.line_no)?;

        let HostMatchOutcome::Matched {
            is_pattern,
            matched_hosts,
            remaining_hosts,
        } = outcome
        else {
            continue;
        };

        // Line matched our endpoint: algorithm and key blob MUST be valid.
        let Some((algo_range, after_algo)) = next_token(raw, after_hosts, end) else {
            return Err(RecordsError::Format {
                line: line.line_no,
                message: "matching host entry missing key algorithm".into(),
            });
        };
        let Some((blob_range, _after_blob)) = next_token(raw, after_algo, end) else {
            return Err(RecordsError::Format {
                line: line.line_no,
                message: "matching host entry missing key data".into(),
            });
        };

        let algo_str =
            std::str::from_utf8(&raw[algo_range.clone()]).map_err(|_| RecordsError::Format {
                line: line.line_no,
                message: "matching host entry has non-UTF-8 key algorithm".into(),
            })?;
        let blob_str =
            std::str::from_utf8(&raw[blob_range.clone()]).map_err(|_| RecordsError::Format {
                line: line.line_no,
                message: "matching host entry has non-UTF-8 key data".into(),
            })?;

        let key =
            russh::keys::parse_public_key_base64(blob_str).map_err(|e| RecordsError::Format {
                line: line.line_no,
                message: format!("invalid public key for matching host: {e}"),
            })?;

        if key.algorithm().as_str() != algo_str {
            return Err(RecordsError::Format {
                line: line.line_no,
                message: format!(
                    "declared key type '{algo_str}' does not match decoded key '{}'",
                    key.algorithm().as_str()
                ),
            });
        }

        matched.push(MatchedRecord {
            line_index,
            marker,
            is_pattern,
            hosts_range,
            algo_range,
            blob_range,
            matched_hosts,
            remaining_hosts,
            key,
        });
    }

    Ok(ParsedFile { lines, matched })
}

fn match_hosts_field(
    hosts_bytes: &[u8],
    endpoint: &Endpoint,
    raw_host: &str,
    line_no: usize,
) -> Result<HostMatchOutcome, RecordsError> {
    // Reject mixed hash lists or malformed hash fields anywhere in the file,
    // because we cannot exclude that a corrupt hash was meant for our target.
    if hosts_bytes.starts_with(b"|")
        || hosts_bytes
            .split(|&b| b == b',')
            .any(|p| p.starts_with(b"|"))
    {
        if hosts_bytes.contains(&b',') {
            return Err(RecordsError::Format {
                line: line_no,
                message: "hashed host entry cannot be combined in a comma-separated list".into(),
            });
        }
        let is_match = match_hashed_host(hosts_bytes, endpoint, raw_host, line_no)?;
        return if is_match {
            Ok(HostMatchOutcome::Matched {
                is_pattern: false,
                matched_hosts: vec![hosts_bytes.to_vec()],
                remaining_hosts: Vec::new(),
            })
        } else {
            Ok(HostMatchOutcome::NoMatch)
        };
    }

    let mut has_negation_match = false;
    let mut line_has_pattern = false;
    let mut matched_hosts = Vec::new();
    let mut remaining_hosts = Vec::new();

    for item in hosts_bytes.split(|&b| b == b',') {
        if item.is_empty() {
            return Err(RecordsError::Format {
                line: line_no,
                message: "empty entry in host list".into(),
            });
        }
        let item_str = std::str::from_utf8(item).map_err(|_| RecordsError::Format {
            line: line_no,
            message: "non-UTF-8 host pattern".into(),
        })?;

        if let Some(neg_pat) = item_str.strip_prefix('!') {
            line_has_pattern = true;
            if neg_pat.is_empty() {
                return Err(RecordsError::Format {
                    line: line_no,
                    message: "empty negation pattern".into(),
                });
            }
            if pattern_matches_endpoint(neg_pat, endpoint) {
                has_negation_match = true;
            }
            remaining_hosts.push(item.to_vec());
            continue;
        }

        let item_is_pattern = item_str.contains('*') || item_str.contains('?');
        if item_is_pattern {
            line_has_pattern = true;
        }

        if pattern_matches_endpoint(item_str, endpoint) {
            matched_hosts.push(item.to_vec());
        } else {
            remaining_hosts.push(item.to_vec());
        }
    }

    if has_negation_match || matched_hosts.is_empty() {
        Ok(HostMatchOutcome::NoMatch)
    } else {
        Ok(HostMatchOutcome::Matched {
            is_pattern: line_has_pattern,
            matched_hosts,
            remaining_hosts,
        })
    }
}

/// Matches a `|1|salt|digest` OpenSSH HMAC-SHA1 hashed hostname entry.
fn match_hashed_host(
    field: &[u8],
    endpoint: &Endpoint,
    raw_host: &str,
    line_no: usize,
) -> Result<bool, RecordsError> {
    let field_str = std::str::from_utf8(field).map_err(|_| RecordsError::Format {
        line: line_no,
        message: "non-UTF-8 hashed host entry".into(),
    })?;
    let parts: Vec<&str> = field_str.split('|').collect();
    if parts.len() != 4 || !parts[0].is_empty() || parts[1] != "1" {
        return Err(RecordsError::Format {
            line: line_no,
            message: "unsupported or malformed hashed host format".into(),
        });
    }
    let salt = BASE64_STANDARD
        .decode(parts[2])
        .map_err(|_| RecordsError::Format {
            line: line_no,
            message: "invalid base64 salt in hashed host entry".into(),
        })?;
    let digest = BASE64_STANDARD
        .decode(parts[3])
        .map_err(|_| RecordsError::Format {
            line: line_no,
            message: "invalid base64 digest in hashed host entry".into(),
        })?;
    if salt.is_empty() || digest.len() != 20 {
        return Err(RecordsError::Format {
            line: line_no,
            message: "invalid salt or digest length in hashed host entry".into(),
        });
    }

    let mut candidates = Vec::with_capacity(4);
    let lower = endpoint.host();
    let port = endpoint.port();
    if port == 22 {
        candidates.push(lower.to_string());
        if raw_host != lower {
            candidates.push(raw_host.to_string());
        }
        candidates.push(format!("[{lower}]:22"));
        if raw_host != lower {
            candidates.push(format!("[{raw_host}]:22"));
        }
    } else {
        candidates.push(format!("[{lower}]:{port}"));
        if raw_host != lower {
            candidates.push(format!("[{raw_host}]:{port}"));
        }
    }

    for candidate in candidates {
        let mut mac = HmacSha1::new_from_slice(&salt).map_err(|_| RecordsError::Format {
            line: line_no,
            message: "could not initialize HMAC-SHA1 for hashed host".into(),
        })?;
        mac.update(candidate.as_bytes());
        if mac.verify_slice(&digest).is_ok() {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Matches a single OpenSSH host pattern (literal or `*`/`?` wildcard) against
/// `endpoint`. Bracketed `[host]:port` framing is matched literally.
fn pattern_matches_endpoint(pattern: &str, endpoint: &Endpoint) -> bool {
    let lower_host = endpoint.host();
    let port = endpoint.port();

    if let Some(rest) = pattern.strip_prefix('[') {
        let Some((host_pat, port_pat)) = rest.rsplit_once("]:") else {
            return false;
        };
        if port_pat.is_empty() {
            return false;
        }
        let port_matches = if port_pat.contains('*') || port_pat.contains('?') {
            wildcard_match_ascii_ci(port_pat, &port.to_string())
        } else {
            port_pat.parse::<u16>().ok() == Some(port)
        };
        port_matches && wildcard_match_ascii_ci(host_pat, lower_host)
    } else {
        // Bare host pattern only applies to default SSH port 22.
        if port != 22 {
            return false;
        }
        wildcard_match_ascii_ci(pattern, lower_host)
    }
}

/// Iterative ASCII case-insensitive wildcard match supporting `*` and `?`.
fn wildcard_match_ascii_ci(pattern: &str, text: &str) -> bool {
    let p = pattern.as_bytes();
    let t = text.as_bytes();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_ti = 0usize;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == b'?' || p[pi].eq_ignore_ascii_case(&t[ti])) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            star_pi = Some(pi);
            pi += 1;
            star_ti = ti;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }

    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

/// Evaluates `offered_key` against one parsed file.
pub(crate) enum FileEval {
    NoRecords,
    Known,
    Revoked,
    CertAuthorityOnly,
    Changed {
        saved_keys: Vec<SavedHostKey>,
        pinned_other_types: Vec<Algorithm>,
        old_key: Option<Box<PublicKey>>,
        action: HostKeyAction,
        reason: Option<HostKeyReason>,
    },
}

pub(crate) fn evaluate_file(
    parsed: &ParsedFile,
    offered_key: &PublicKey,
    source: KnownHostsFileKind,
    target_writable_safe: bool,
) -> FileEval {
    // Revocation always takes priority over any normal key record.
    let is_revoked = parsed
        .matched
        .iter()
        .any(|m| m.marker == RecordMarker::Revoked && m.key.key_data() == offered_key.key_data());
    if is_revoked {
        return FileEval::Revoked;
    }

    let normal: Vec<&MatchedRecord> = parsed
        .matched
        .iter()
        .filter(|m| m.marker == RecordMarker::None)
        .collect();

    if normal.is_empty() {
        let has_ca = parsed
            .matched
            .iter()
            .any(|m| m.marker == RecordMarker::CertAuthority);
        return if has_ca {
            FileEval::CertAuthorityOnly
        } else {
            FileEval::NoRecords
        };
    }

    if normal
        .iter()
        .any(|m| m.key.key_data() == offered_key.key_data())
    {
        return FileEval::Known;
    }

    // Build deduplicated SavedHostKey list in first-seen order.
    let mut saved_keys: Vec<SavedHostKey> = Vec::new();
    for rec in &normal {
        let matched_fields: Vec<String> = rec
            .matched_hosts
            .iter()
            .map(|b| String::from_utf8_lossy(b).into_owned())
            .collect();
        if let Some(existing) = saved_keys
            .iter_mut()
            .find(|k| k.public_key().key_data() == rec.key.key_data())
        {
            existing.extend_matched_fields(matched_fields);
        } else {
            let (kind, _) = key_type(&rec.key.algorithm());
            let fp = rec.key.fingerprint(HashAlg::Sha256).to_string();
            saved_keys.push(SavedHostKey::new(
                kind,
                fp,
                rec.key.clone(),
                source,
                matched_fields,
            ));
        }
    }

    let same_type_keys: Vec<&SavedHostKey> = saved_keys
        .iter()
        .filter(|k| same_type(k.public_key(), offered_key))
        .collect();

    let mut pinned_other_types = Vec::new();
    if same_type_keys.is_empty() {
        for key in &saved_keys {
            let algo = key.public_key().algorithm();
            if !pinned_other_types.contains(&algo) {
                pinned_other_types.push(algo);
            }
        }
    }

    let has_pattern = normal.iter().any(|m| m.is_pattern);
    let (action, reason, old_key) = if has_pattern || !target_writable_safe {
        (
            HostKeyAction::ReviewOnly,
            Some(HostKeyReason::Protected),
            None,
        )
    } else if same_type_keys.is_empty() {
        (
            HostKeyAction::ReviewOnly,
            Some(HostKeyReason::DifferentType),
            None,
        )
    } else if same_type_keys.len() > 1 {
        (
            HostKeyAction::ReviewOnly,
            Some(HostKeyReason::MultipleKeys),
            None,
        )
    } else {
        let unique_old = Box::new(same_type_keys[0].public_key().clone());
        match source {
            KnownHostsFileKind::Primary => (HostKeyAction::Replace, None, Some(unique_old)),
            KnownHostsFileKind::Legacy => {
                if saved_keys.len() > 1 {
                    (
                        HostKeyAction::ReviewOnly,
                        Some(HostKeyReason::LegacyMultiple),
                        None,
                    )
                } else {
                    (HostKeyAction::PinPrimary, None, Some(unique_old))
                }
            }
        }
    };

    FileEval::Changed {
        saved_keys,
        pinned_other_types,
        old_key,
        action,
        reason,
    }
}

/// Detects the dominant line ending in `raw` (`\r\n` if present, otherwise `\n`).
fn detect_eol(raw: &[u8]) -> &'static [u8] {
    if raw.windows(2).any(|w| w == b"\r\n") {
        b"\r\n"
    } else {
        b"\n"
    }
}

/// Formats `key` into `(algorithm_bytes, base64_blob_bytes)` using OpenSSH format.
fn openssh_algo_and_blob(key: &PublicKey) -> Result<(Vec<u8>, Vec<u8>), RecordsError> {
    let text = key
        .to_openssh()
        .map_err(|e| RecordsError::PlanFailed(format!("could not format public key: {e}")))?;
    let mut parts = text.split_ascii_whitespace();
    let algo = parts
        .next()
        .ok_or_else(|| RecordsError::PlanFailed("formatted key missing algorithm".into()))?;
    let blob = parts
        .next()
        .ok_or_else(|| RecordsError::PlanFailed("formatted key missing base64 blob".into()))?;
    Ok((algo.as_bytes().to_vec(), blob.as_bytes().to_vec()))
}

/// Builds the replacement byte buffer for `HostKeyAction::Replace` and
/// re-validates the output with the same parser.
pub(crate) fn plan_replace(
    raw: &[u8],
    endpoint: &Endpoint,
    raw_host: &str,
    old_key: &PublicKey,
    new_key: &PublicKey,
) -> Result<Vec<u8>, RecordsError> {
    let parsed = parse_for_endpoint(raw, endpoint, raw_host)?;
    let (new_algo, new_blob) = openssh_algo_and_blob(new_key)?;
    let default_eol = detect_eol(raw);

    // Collect indices of normal records matching endpoint and old_key.
    let mut target_by_line: std::collections::HashMap<usize, &MatchedRecord> =
        std::collections::HashMap::new();
    let mut other_saved_keys: Vec<PublicKey> = Vec::new();
    let mut split_peer_hosts: Vec<Vec<u8>> = Vec::new();

    for rec in &parsed.matched {
        if rec.marker != RecordMarker::None {
            continue;
        }
        if rec.key.key_data() == old_key.key_data() {
            if rec.is_pattern {
                return Err(RecordsError::PlanFailed(
                    "refusing to edit wildcard or negated known_hosts entry".into(),
                ));
            }
            if !same_type(&rec.key, new_key) {
                return Err(RecordsError::PlanFailed(
                    "refusing to replace key with a different algorithm".into(),
                ));
            }
            target_by_line.insert(rec.line_index, rec);
            for peer in &rec.remaining_hosts {
                split_peer_hosts.push(peer.clone());
            }
        } else if !other_saved_keys
            .iter()
            .any(|k| k.key_data() == rec.key.key_data())
        {
            other_saved_keys.push(rec.key.clone());
        }
    }

    if target_by_line.is_empty() {
        return Err(RecordsError::PlanFailed(
            "no matching old key records found to replace".into(),
        ));
    }

    let mut out = Vec::with_capacity(raw.len() + 256);

    for (idx, line) in parsed.lines.iter().enumerate() {
        let Some(rec) = target_by_line.get(&idx) else {
            out.extend_from_slice(&raw[line.content.start..line.eol.end]);
            continue;
        };

        let leading = &raw[line.content.start..rec.hosts_range.start];
        let sep_hosts_algo = &raw[rec.hosts_range.end..rec.algo_range.start];
        let sep_algo_blob = &raw[rec.algo_range.end..rec.blob_range.start];
        let trailing_comment = &raw[rec.blob_range.end..line.content.end];
        let eol = &raw[line.eol.clone()];

        if rec.remaining_hosts.is_empty() {
            // Single-host or hashed line: replace only algorithm + blob in place.
            out.extend_from_slice(leading);
            out.extend_from_slice(&raw[rec.hosts_range.clone()]);
            out.extend_from_slice(sep_hosts_algo);
            out.extend_from_slice(&new_algo);
            out.extend_from_slice(sep_algo_blob);
            out.extend_from_slice(&new_blob);
            out.extend_from_slice(trailing_comment);
            out.extend_from_slice(eol);
        } else {
            // Multi-host line: keep remaining hosts with old key, append new line
            // for matched host(s) with new key.
            let between_eol = if eol.is_empty() { default_eol } else { eol };

            out.extend_from_slice(leading);
            for (i, h) in rec.remaining_hosts.iter().enumerate() {
                if i > 0 {
                    out.push(b',');
                }
                out.extend_from_slice(h);
            }
            out.extend_from_slice(sep_hosts_algo);
            out.extend_from_slice(&raw[rec.algo_range.clone()]);
            out.extend_from_slice(sep_algo_blob);
            out.extend_from_slice(&raw[rec.blob_range.clone()]);
            out.extend_from_slice(trailing_comment);
            out.extend_from_slice(between_eol);

            out.extend_from_slice(leading);
            for (i, h) in rec.matched_hosts.iter().enumerate() {
                if i > 0 {
                    out.push(b',');
                }
                out.extend_from_slice(h);
            }
            out.extend_from_slice(sep_hosts_algo);
            out.extend_from_slice(&new_algo);
            out.extend_from_slice(sep_algo_blob);
            out.extend_from_slice(&new_blob);
            out.extend_from_slice(trailing_comment);
            out.extend_from_slice(eol);
        }
    }

    verify_planned_output(
        &out,
        endpoint,
        raw_host,
        old_key,
        new_key,
        &other_saved_keys,
        &split_peer_hosts,
    )?;

    Ok(out)
}

/// Builds the output byte buffer for `HostKeyAction::PinPrimary` (appending
/// one record to the primary `~/.ssh/known_hosts` while leaving the legacy
/// Windows file untouched).
pub(crate) fn plan_pin_primary(
    primary_raw: &[u8],
    legacy_raw: &[u8],
    endpoint: &Endpoint,
    raw_host: &str,
    new_key: &PublicKey,
) -> Result<Vec<u8>, RecordsError> {
    let primary_parsed = parse_for_endpoint(primary_raw, endpoint, raw_host)?;
    if !primary_parsed.matched.is_empty() {
        return Err(RecordsError::PlanFailed(
            "primary known_hosts already contains records for this endpoint".into(),
        ));
    }

    let legacy_parsed = parse_for_endpoint(legacy_raw, endpoint, raw_host)?;
    let host_field = legacy_parsed
        .matched
        .iter()
        .find(|m| m.marker == RecordMarker::None && !m.matched_hosts.is_empty())
        .map(|m| m.matched_hosts[0].clone())
        .unwrap_or_else(|| format_host_field(endpoint).into_bytes());

    let (new_algo, new_blob) = openssh_algo_and_blob(new_key)?;
    let eol = if primary_raw.is_empty() {
        b"\n".as_slice()
    } else {
        detect_eol(primary_raw)
    };

    let mut out = Vec::with_capacity(primary_raw.len() + host_field.len() + new_blob.len() + 64);
    out.extend_from_slice(primary_raw);
    if !out.is_empty() && !out.ends_with(b"\n") {
        out.extend_from_slice(eol);
    }
    out.extend_from_slice(&host_field);
    out.push(b' ');
    out.extend_from_slice(&new_algo);
    out.push(b' ');
    out.extend_from_slice(&new_blob);
    out.extend_from_slice(eol);

    // Re-parse primary output and assert new_key is Known.
    let reparsed = parse_for_endpoint(&out, endpoint, raw_host)?;
    let new_known = reparsed
        .matched
        .iter()
        .any(|m| m.marker == RecordMarker::None && m.key.key_data() == new_key.key_data());
    if !new_known {
        return Err(RecordsError::PlanFailed(
            "post-plan verification failed: new key is not recognized in primary file".into(),
        ));
    }

    Ok(out)
}

/// Re-parses the planned bytes and verifies all invariants from Section 4.4:
/// - `new_key` is `Known` for `endpoint`
/// - `old_key` is no longer `Known` for `endpoint`
/// - all other saved keys (different algorithms) for `endpoint` remain `Known`
/// - peer hosts split from multi-host lines still trust `old_key`
fn verify_planned_output(
    out: &[u8],
    endpoint: &Endpoint,
    raw_host: &str,
    old_key: &PublicKey,
    new_key: &PublicKey,
    other_saved_keys: &[PublicKey],
    split_peer_hosts: &[Vec<u8>],
) -> Result<(), RecordsError> {
    let reparsed = parse_for_endpoint(out, endpoint, raw_host)?;
    let normal: Vec<&MatchedRecord> = reparsed
        .matched
        .iter()
        .filter(|m| m.marker == RecordMarker::None)
        .collect();

    if !normal
        .iter()
        .any(|m| m.key.key_data() == new_key.key_data())
    {
        return Err(RecordsError::PlanFailed(
            "post-plan verification failed: new key not found".into(),
        ));
    }
    if normal
        .iter()
        .any(|m| m.key.key_data() == old_key.key_data())
    {
        return Err(RecordsError::PlanFailed(
            "post-plan verification failed: old key still trusted".into(),
        ));
    }
    for other in other_saved_keys {
        if !normal.iter().any(|m| m.key.key_data() == other.key_data()) {
            return Err(RecordsError::PlanFailed(
                "post-plan verification failed: another saved key type was lost".into(),
            ));
        }
    }

    // Verify every literal peer host split off a multi-host line still trusts old_key.
    let mut checked_peers = HashSet::new();
    for peer_bytes in split_peer_hosts {
        let Ok(peer_str) = std::str::from_utf8(peer_bytes) else {
            continue;
        };
        if !checked_peers.insert(peer_str.to_ascii_lowercase()) {
            continue;
        }
        let (peer_host, peer_port) = if let Some(rest) = peer_str.strip_prefix('[') {
            let Some((h, p)) = rest.rsplit_once("]:") else {
                continue;
            };
            let Ok(port) = p.parse::<u16>() else {
                continue;
            };
            (h, port)
        } else {
            (peer_str, 22)
        };
        if let Ok((peer_ep, peer_raw)) = parse_endpoint(peer_host, peer_port) {
            let peer_parsed = parse_for_endpoint(out, &peer_ep, &peer_raw)?;
            let peer_still_has_old = peer_parsed
                .matched
                .iter()
                .any(|m| m.marker == RecordMarker::None && m.key.key_data() == old_key.key_data());
            if !peer_still_has_old {
                return Err(RecordsError::PlanFailed(
                    "post-plan verification failed: sibling host lost its key".into(),
                ));
            }
        }
    }

    Ok(())
}

/// Checks whether a re-read file already reflects the exact outcome of replacing
/// `old_key` with `new_key` for `endpoint` (i.e. another process already applied
/// the exact A -> B change while keeping all other keys for this endpoint intact).
pub(crate) fn is_already_applied(
    current: &ParsedFile,
    original_saved_keys: &[SavedHostKey],
    old_key: &PublicKey,
    new_key: &PublicKey,
) -> bool {
    // Revocation must never count as already applied.
    if current
        .matched
        .iter()
        .any(|m| m.marker == RecordMarker::Revoked && m.key.key_data() == new_key.key_data())
    {
        return false;
    }

    let normal: Vec<&MatchedRecord> = current
        .matched
        .iter()
        .filter(|m| m.marker == RecordMarker::None)
        .collect();

    let has_new = normal
        .iter()
        .any(|m| m.key.key_data() == new_key.key_data());
    let has_old = normal
        .iter()
        .any(|m| m.key.key_data() == old_key.key_data());
    if !has_new || has_old {
        return false;
    }

    // All other non-replaced keys from the original snapshot must still be present,
    // and no unexpected extra same-type keys should exist.
    for saved in original_saved_keys {
        if saved.public_key().key_data() == old_key.key_data() {
            continue;
        }
        if !normal
            .iter()
            .any(|m| m.key.key_data() == saved.public_key().key_data())
        {
            return false;
        }
    }

    let extra_same_type = normal
        .iter()
        .any(|m| same_type(&m.key, new_key) && m.key.key_data() != new_key.key_data());
    !extra_same_type
}

#[cfg(test)]
mod tests {
    use super::*;
    use russh::keys::ssh_key::private::RsaKeypair;
    use russh::keys::PrivateKey;

    fn ed25519() -> PublicKey {
        let mut rng = russh::keys::key::safe_rng();
        PrivateKey::random(&mut rng, Algorithm::Ed25519)
            .expect("ed25519")
            .public_key()
            .clone()
    }

    fn rsa() -> PublicKey {
        let mut rng = russh::keys::key::safe_rng();
        let pair = RsaKeypair::random(&mut rng, 2048).expect("rsa");
        PrivateKey::from(pair).public_key().clone()
    }

    fn hash_host(hostname: &str, salt: &[u8]) -> String {
        let mut mac = HmacSha1::new_from_slice(salt).expect("hmac");
        mac.update(hostname.as_bytes());
        let digest = mac.finalize().into_bytes();
        format!(
            "|1|{}|{}",
            BASE64_STANDARD.encode(salt),
            BASE64_STANDARD.encode(digest)
        )
    }

    #[test]
    fn endpoint_validation_accepts_normal_and_ipv6_and_rejects_injection() {
        let (ep, raw) = parse_endpoint("VM-A", 22).unwrap();
        assert_eq!(ep.host(), "vm-a");
        assert_eq!(ep.port(), 22);
        assert_eq!(raw, "VM-A");

        let (ep6, _) = parse_endpoint("[2001:db8::1]", 2222).unwrap();
        assert_eq!(ep6.host(), "2001:db8::1");
        assert_eq!(ep6.port(), 2222);

        for bad in [
            ("", 22),
            ("vm-a", 0),
            ("vm a", 22),
            ("vm-a\nvm-b", 22),
            ("vm-a,vm-b", 22),
            ("*.example.com", 22),
            ("!vm-a", 22),
            ("@revoked", 22),
            ("|1|abc|def", 22),
            ("[[2001:db8::1]]", 22),
            ("[not-ipv6]", 22),
        ] {
            assert!(
                parse_endpoint(bad.0, bad.1).is_err(),
                "expected {:?} to be rejected",
                bad
            );
        }
    }

    #[test]
    fn byte_level_replace_matches_section_4_4_example() {
        let a = rsa();
        let b = rsa();
        let e = ed25519();
        let a_str = a.to_openssh().unwrap();
        let b_str = b.to_openssh().unwrap();
        let e_str = e.to_openssh().unwrap();

        let input =
            format!("vm-a,vm-b {a_str} team\nvm-a {e_str}\n[vm-a]:2222 {a_str} other-port\n");
        let expected = format!(
            "vm-b {a_str} team\nvm-a {b_str} team\nvm-a {e_str}\n[vm-a]:2222 {a_str} other-port\n"
        );

        let (ep, raw_host) = parse_endpoint("vm-a", 22).unwrap();
        let out = plan_replace(input.as_bytes(), &ep, &raw_host, &a, &b).unwrap();
        assert_eq!(String::from_utf8(out).unwrap(), expected);
    }

    #[test]
    fn preserves_comments_crlf_tabs_non_utf8_and_no_trailing_newline() {
        let a = ed25519();
        let b = ed25519();
        let other = ed25519();
        let a_str = a.to_openssh().unwrap();
        let b_str = b.to_openssh().unwrap();
        let other_str = other.to_openssh().unwrap();

        let mut input = Vec::new();
        input.extend_from_slice(b"# leading comment\r\n");
        input.extend_from_slice(b"\r\n");
        input.extend_from_slice(format!("  other.lan\t{other_str} ").as_bytes());
        input.extend_from_slice(&[0xff, 0xfe]);
        input.extend_from_slice(b"\r\n");
        input.extend_from_slice(format!("vm-a,vm-b\t\t{a_str} ").as_bytes());
        input.extend_from_slice(&[0x80, 0x81]); // non-UTF-8 comment, no trailing EOL

        let (ep, raw_host) = parse_endpoint("vm-a", 22).unwrap();
        let out = plan_replace(&input, &ep, &raw_host, &a, &b).unwrap();

        let mut expected = Vec::new();
        expected.extend_from_slice(b"# leading comment\r\n");
        expected.extend_from_slice(b"\r\n");
        expected.extend_from_slice(format!("  other.lan\t{other_str} ").as_bytes());
        expected.extend_from_slice(&[0xff, 0xfe]);
        expected.extend_from_slice(b"\r\n");
        expected.extend_from_slice(format!("vm-b\t\t{a_str} ").as_bytes());
        expected.extend_from_slice(&[0x80, 0x81]);
        expected.extend_from_slice(b"\r\n");
        expected.extend_from_slice(format!("vm-a\t\t{b_str} ").as_bytes());
        expected.extend_from_slice(&[0x80, 0x81]);

        assert_eq!(out, expected);
    }

    #[test]
    fn hashed_host_entry_is_matched_and_updated_without_leaking_plaintext() {
        let a = ed25519();
        let b = ed25519();
        let salt = [0x11u8; 20];
        let hashed = hash_host("192.0.2.10", &salt);
        let input = format!("{hashed} {}\n", a.to_openssh().unwrap());

        let (ep, raw_host) = parse_endpoint("192.0.2.10", 22).unwrap();
        let out = plan_replace(input.as_bytes(), &ep, &raw_host, &a, &b).unwrap();
        let out_str = String::from_utf8(out).unwrap();
        assert!(out_str.starts_with(&hashed));
        assert!(!out_str.contains("192.0.2.10"));
        assert!(out_str.contains(&b.to_openssh().unwrap()));
    }

    #[test]
    fn revoked_key_takes_priority_over_normal_matching_key() {
        let key = ed25519();
        let line = key.to_openssh().unwrap();
        let input = format!("vm-a {line}\n@revoked vm-a {line}\n");
        let (ep, raw_host) = parse_endpoint("vm-a", 22).unwrap();
        let parsed = parse_for_endpoint(input.as_bytes(), &ep, &raw_host).unwrap();
        assert!(matches!(
            evaluate_file(&parsed, &key, KnownHostsFileKind::Primary, true),
            FileEval::Revoked
        ));
    }

    #[test]
    fn wildcard_and_negation_and_ca_and_malformed_are_handled_safely() {
        let a = ed25519();
        let b = ed25519();
        let (ep, raw_host) = parse_endpoint("web.example.com", 22).unwrap();

        // Wildcard matches but is protected (reviewOnly).
        let input = format!("*.example.com {}\n", a.to_openssh().unwrap());
        let parsed = parse_for_endpoint(input.as_bytes(), &ep, &raw_host).unwrap();
        assert!(matches!(
            evaluate_file(&parsed, &b, KnownHostsFileKind::Primary, true),
            FileEval::Changed {
                action: HostKeyAction::ReviewOnly,
                reason: Some(HostKeyReason::Protected),
                ..
            }
        ));

        // Negation excludes the endpoint.
        let input_neg = format!(
            "!web.example.com,*.example.com {}\n",
            a.to_openssh().unwrap()
        );
        let parsed_neg = parse_for_endpoint(input_neg.as_bytes(), &ep, &raw_host).unwrap();
        assert!(parsed_neg.matched.is_empty());

        // CA-only is refused.
        let input_ca = format!(
            "@cert-authority *.example.com {}\n",
            a.to_openssh().unwrap()
        );
        let parsed_ca = parse_for_endpoint(input_ca.as_bytes(), &ep, &raw_host).unwrap();
        assert!(matches!(
            evaluate_file(&parsed_ca, &b, KnownHostsFileKind::Primary, true),
            FileEval::CertAuthorityOnly
        ));

        // Unknown marker, corrupt hash, mixed hash list fail parsing.
        assert!(parse_for_endpoint(b"@unknown vm-a ssh-ed25519 AAA\n", &ep, &raw_host).is_err());
        assert!(
            parse_for_endpoint(b"|1|not-base64|!!! ssh-ed25519 AAA\n", &ep, &raw_host).is_err()
        );
        assert!(
            parse_for_endpoint(b"|1|AAAA|BBBB,vm-a ssh-ed25519 AAA\n", &ep, &raw_host).is_err()
        );
    }
}
