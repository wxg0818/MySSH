//! Structured host key change representation, verification, and one-time
//! confirmation store.
//!
//! This module is the public boundary that frontends (GUI, and future TUI)
//! interact with. Raw `known_hosts` parsing and atomic file replacement stay
//! encapsulated inside `crate::ssh::known_hosts`.

use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use russh::keys::ssh_key::Fingerprint;
use russh::keys::{Algorithm, HashAlg, PublicKey};

use crate::ssh::client::Host;
use crate::ssh::known_hosts::edit::{self, CommitParams};
use crate::ssh::known_hosts::records::{self, KnownHostsFileKind, KnownHostsSnapshot};

/// How long a pending or conflicted host key change candidate stays valid.
pub const CANDIDATE_TTL: Duration = Duration::from_secs(300);
/// How long a completed confirmation summary is kept for idempotent replay.
const COMPLETED_TTL: Duration = Duration::from_secs(300);
/// Maximum number of active endpoints tracked concurrently.
const MAX_ACTIVE_ENDPOINTS: usize = 256;
/// Maximum number of completed summaries cached for replay.
const MAX_COMPLETED: usize = 256;
/// Maximum accepted byte length of pasted verification text.
const MAX_VERIFICATION_TEXT_BYTES: usize = 4096;

/// Normalized `(hostname, port)` endpoint used as the unique key for
/// `known_hosts` records and candidate deduplication.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Endpoint {
    host: String,
    port: u16,
}

impl Endpoint {
    pub(crate) fn from_normalized(host: String, port: u16) -> Self {
        Self { host, port }
    }

    /// Creates a normalized endpoint from a hostname and port.
    pub fn normalized(host: &str, port: u16) -> Self {
        let stripped = host
            .strip_prefix('[')
            .and_then(|s| s.strip_suffix(']'))
            .unwrap_or(host);
        Self {
            host: stripped.to_ascii_lowercase(),
            port,
        }
    }

    pub fn host(&self) -> &str {
        &self.host
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    /// Formats the endpoint for display, wrapping IPv6 literals in brackets.
    pub fn display_address(&self) -> String {
        if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }
}

/// One hop along an SSH connection route (no credentials or full `Host` stored).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RouteHop {
    name: String,
    display_host: String,
    endpoint: Endpoint,
}

impl RouteHop {
    pub fn new(name: String, display_host: String, endpoint: Endpoint) -> Self {
        Self {
            name,
            display_host,
            endpoint,
        }
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn display_host(&self) -> &str {
        &self.display_host
    }

    pub fn endpoint(&self) -> &Endpoint {
        &self.endpoint
    }
}

/// Snapshot of the actual route traversed when a host key mismatch occurred.
///
/// `hops` lists bastions in connection order followed by the final target.
/// For a direct connection, `hops.len() == 1` and `failed_hop == 0`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RouteSnapshot {
    target_name: String,
    hops: Vec<RouteHop>,
    failed_hop: usize,
}

impl RouteSnapshot {
    pub fn from_hosts(target: &Host, chain: &[Host], failed_hop: usize) -> Self {
        let mut hops = Vec::with_capacity(chain.len() + 1);
        for hop in chain {
            hops.push(RouteHop::new(
                hop.name.clone(),
                hop.hostname.clone(),
                Endpoint::normalized(&hop.hostname, hop.port),
            ));
        }
        hops.push(RouteHop::new(
            target.name.clone(),
            target.hostname.clone(),
            Endpoint::normalized(&target.hostname, target.port),
        ));
        Self {
            target_name: target.name.clone(),
            hops,
            failed_hop,
        }
    }

    pub fn target_name(&self) -> &str {
        &self.target_name
    }

    pub fn hops(&self) -> &[RouteHop] {
        &self.hops
    }

    pub fn failed_hop(&self) -> usize {
        self.failed_hop
    }

    pub fn is_jump(&self) -> bool {
        self.failed_hop + 1 < self.hops.len()
    }

    /// Checks whether `other` represents the exact same target, failed hop
    /// position, and endpoint sequence.
    pub fn matches_route(&self, other: &RouteSnapshot) -> bool {
        self.target_name == other.target_name
            && self.failed_hop == other.failed_hop
            && self.hops.len() == other.hops.len()
            && self
                .hops
                .iter()
                .zip(other.hops.iter())
                .all(|(a, b)| a.endpoint == b.endpoint)
    }

    /// Rebuilds the route for `self.target_name` against the current `hosts`
    /// list and verifies that the jump chain and failing hop are unchanged.
    pub fn verify_against_hosts(&self, hosts: &[Host]) -> bool {
        let Some(target) = hosts.iter().find(|h| h.name == self.target_name) else {
            return false;
        };
        let Ok(chain) = crate::ssh::jump::resolve_chain(target, hosts) else {
            return false;
        };
        let rebuilt = RouteSnapshot::from_hosts(target, &chain, self.failed_hop);
        self.matches_route(&rebuilt)
    }
}

/// One deduplicated saved host key found in `known_hosts` for the endpoint.
#[derive(Clone)]
pub struct SavedHostKey {
    key_type: String,
    fingerprint: String,
    public_key: PublicKey,
    #[allow(dead_code)]
    source: KnownHostsFileKind,
    matched_host_fields: Vec<String>,
}

impl SavedHostKey {
    pub(crate) fn new(
        key_type: String,
        fingerprint: String,
        public_key: PublicKey,
        source: KnownHostsFileKind,
        matched_host_fields: Vec<String>,
    ) -> Self {
        Self {
            key_type,
            fingerprint,
            public_key,
            source,
            matched_host_fields,
        }
    }

    pub(crate) fn extend_matched_fields(&mut self, fields: Vec<String>) {
        for f in fields {
            if !self.matched_host_fields.contains(&f) {
                self.matched_host_fields.push(f);
            }
        }
    }

    pub fn key_type(&self) -> &str {
        &self.key_type
    }

    pub fn fingerprint(&self) -> &str {
        &self.fingerprint
    }

    pub(crate) fn public_key(&self) -> &PublicKey {
        &self.public_key
    }
}

impl fmt::Debug for SavedHostKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SavedHostKey")
            .field("key_type", &self.key_type)
            .field("fingerprint", &self.fingerprint)
            .finish()
    }
}

/// What action can be offered to the user for a host key change.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostKeyAction {
    /// Atomically replace the unique same-type old key in `~/.ssh/known_hosts`.
    Replace,
    /// Save the new key to `~/.ssh/known_hosts` while leaving the legacy
    /// Windows `%USERPROFILE%\ssh\known_hosts` untouched.
    PinPrimary,
    /// Display fingerprints and reason only; automatic update is disabled.
    ReviewOnly,
}

/// Why a host key change is read-only or cannot be applied.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostKeyReason {
    DifferentType,
    MultipleKeys,
    Protected,
    LegacyMultiple,
    Conflict,
    Capacity,
    RouteChanged,
    Expired,
    Stale,
}

/// Why a previously registered candidate was invalidated.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InvalidatedReason {
    Conflict,
    Stale,
    RouteChanged,
    Expired,
}

/// Outcome of a successful confirmation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateOutcome {
    Applied,
    AlreadyApplied,
}

/// Machine-readable error code returned when confirming a host key change fails.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateErrorCode {
    Expired,
    Stale,
    Conflict,
    RouteChanged,
    Protected,
    InvalidConfirmation,
    FingerprintMismatch,
    Busy,
    ReadFailed,
    BackupFailed,
    WriteFailed,
    CommitUncertain,
}

/// Structured host key change captured directly during an SSH handshake.
///
/// Raw keys, file paths, and snapshots are kept private so callers cannot forge
/// or mutate arbitrary file edits.
#[derive(Clone)]
pub struct HostKeyChange {
    endpoint: Endpoint,
    display_host: String,
    route: Option<RouteSnapshot>,
    new_key: PublicKey,
    new_key_type: String,
    new_fingerprint: String,
    verify_command: Option<String>,
    saved_keys: Vec<SavedHostKey>,
    old_key: Option<PublicKey>,
    old_fingerprint: Option<String>,
    file: PathBuf,
    write_file: Option<PathBuf>,
    legacy_path: Option<PathBuf>,
    legacy: bool,
    action: HostKeyAction,
    reason: Option<HostKeyReason>,
    snapshot: KnownHostsSnapshot,
    message: String,
}

impl HostKeyChange {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn new(
        endpoint: Endpoint,
        display_host: String,
        new_key: PublicKey,
        new_key_type: String,
        saved_keys: Vec<SavedHostKey>,
        old_key: Option<PublicKey>,
        file: PathBuf,
        write_file: Option<PathBuf>,
        legacy_path: Option<PathBuf>,
        legacy: bool,
        action: HostKeyAction,
        reason: Option<HostKeyReason>,
        snapshot: KnownHostsSnapshot,
        message: String,
    ) -> Self {
        let new_fingerprint = new_key.fingerprint(HashAlg::Sha256).to_string();
        let old_fingerprint = old_key
            .as_ref()
            .map(|k| k.fingerprint(HashAlg::Sha256).to_string());
        let verify_command = verify_command_for_algorithm(&new_key.algorithm());
        Self {
            endpoint,
            display_host,
            route: None,
            new_key,
            new_key_type,
            new_fingerprint,
            verify_command,
            saved_keys,
            old_key,
            old_fingerprint,
            file,
            write_file,
            legacy_path,
            legacy,
            action,
            reason,
            snapshot,
            message,
        }
    }

    pub(crate) fn with_route(&self, route: RouteSnapshot, message: Option<String>) -> Self {
        let mut cloned = self.clone();
        cloned.route = Some(route);
        if let Some(msg) = message {
            cloned.message = msg;
        }
        cloned
    }

    pub fn endpoint(&self) -> &Endpoint {
        &self.endpoint
    }

    pub fn display_host(&self) -> &str {
        &self.display_host
    }

    pub fn route(&self) -> Option<&RouteSnapshot> {
        self.route.as_ref()
    }

    pub fn new_key_type(&self) -> &str {
        &self.new_key_type
    }

    pub fn new_fingerprint(&self) -> &str {
        &self.new_fingerprint
    }

    pub fn verify_command(&self) -> Option<&str> {
        self.verify_command.as_deref()
    }

    pub fn saved_keys(&self) -> &[SavedHostKey] {
        &self.saved_keys
    }

    pub fn old_fingerprint(&self) -> Option<&str> {
        self.old_fingerprint.as_deref()
    }

    pub fn file(&self) -> &Path {
        &self.file
    }

    pub fn write_file(&self) -> Option<&Path> {
        self.write_file.as_deref()
    }

    pub fn legacy(&self) -> bool {
        self.legacy
    }

    pub fn action(&self) -> HostKeyAction {
        self.action
    }

    pub fn reason(&self) -> Option<HostKeyReason> {
        self.reason
    }

    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Debug for HostKeyChange {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HostKeyChange")
            .field("endpoint", &self.endpoint)
            .field("key_type", &self.new_key_type)
            .field("new_fingerprint", &self.new_fingerprint)
            .field("old_fingerprint", &self.old_fingerprint)
            .field("action", &self.action)
            .field("reason", &self.reason)
            .field("legacy", &self.legacy)
            .finish()
    }
}

/// Error returned when an SSH handshake rejects a changed host key.
///
/// Preserves the original human-readable refusal message for TUI and logs while
/// carrying the structured [`HostKeyChange`] for GUI verification.
#[derive(Debug)]
pub struct HostKeyChanged {
    message: String,
    change: Arc<HostKeyChange>,
}

impl HostKeyChanged {
    pub(crate) fn new(change: Arc<HostKeyChange>) -> Self {
        let message = change.message().to_string();
        Self { message, change }
    }

    pub(crate) fn with_message(message: String, change: Arc<HostKeyChange>) -> Self {
        Self { message, change }
    }

    pub fn change(&self) -> &Arc<HostKeyChange> {
        &self.change
    }
}

impl fmt::Display for HostKeyChanged {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for HostKeyChanged {}

/// Walks an `anyhow::Error` chain to extract a structured [`HostKeyChange`],
/// piercing `.context(...)` wrappers such as `"SFTP SSH connect"`.
pub fn from_error(err: &anyhow::Error) -> Option<Arc<HostKeyChange>> {
    err.chain()
        .find_map(|cause| cause.downcast_ref::<HostKeyChanged>())
        .map(|e| Arc::clone(&e.change))
}

/// Generates the fixed, whitelisted server-side verification command for a key
/// algorithm (Section 7.1). Never interpolates user input.
pub fn verify_command_for_algorithm(algorithm: &Algorithm) -> Option<String> {
    let filename = match algorithm {
        Algorithm::Rsa { .. } => "ssh_host_rsa_key.pub",
        Algorithm::Ed25519 => "ssh_host_ed25519_key.pub",
        Algorithm::Ecdsa { .. } => "ssh_host_ecdsa_key.pub",
        _ => return None,
    };
    Some(format!("ssh-keygen -lf /etc/ssh/{filename}"))
}

// ---------------------------------------------------------------------------
// Verification input validation (Section 5.2)
// ---------------------------------------------------------------------------

/// Validates user verification input (either manual checkbox or pasted
/// `SHA256:...` / `ssh-keygen -lf` line) against the candidate's key.
pub fn validate_verification_input(
    manual_confirmed: bool,
    verification_text: &str,
    expected_key: &PublicKey,
    expected_key_type: &str,
) -> Result<(), (UpdateErrorCode, String)> {
    if verification_text.len() > MAX_VERIFICATION_TEXT_BYTES {
        return Err((
            UpdateErrorCode::InvalidConfirmation,
            "verification text is too long".into(),
        ));
    }

    let trimmed = verification_text.trim();
    if trimmed.is_empty() {
        if manual_confirmed {
            return Ok(());
        }
        return Err((
            UpdateErrorCode::InvalidConfirmation,
            "please verify the fingerprint manually or paste the server fingerprint".into(),
        ));
    }

    // Paste mode: reject multi-line input.
    if trimmed.contains('\n') || trimmed.contains('\r') {
        return Err((
            UpdateErrorCode::InvalidConfirmation,
            "paste a single SHA256 fingerprint or one line of ssh-keygen -lf output".into(),
        ));
    }

    let tokens: Vec<&str> = trimmed.split_ascii_whitespace().collect();
    let expected_fp = expected_key.fingerprint(HashAlg::Sha256);

    let fp_token = if tokens.len() == 1 {
        tokens[0]
    } else {
        // Full `ssh-keygen -lf` line: `<bits> SHA256:<digest> [comment...] [(TYPE)]`
        let bits = tokens[0];
        if bits.is_empty()
            || !bits.bytes().all(|b| b.is_ascii_digit())
            || bits.parse::<u32>().ok().unwrap_or(0) == 0
        {
            return Err((
                UpdateErrorCode::InvalidConfirmation,
                "invalid ssh-keygen -lf output format".into(),
            ));
        }

        // Reject multiple fingerprints anywhere in the line.
        let extra_fp = tokens[2..].iter().any(|t| {
            let upper = t.to_ascii_uppercase();
            upper.starts_with("SHA256:")
                || upper.starts_with("SHA512:")
                || upper.starts_with("MD5:")
        });
        if extra_fp {
            return Err((
                UpdateErrorCode::InvalidConfirmation,
                "multiple fingerprints detected in verification input".into(),
            ));
        }

        // Optional trailing `(TYPE)` token must match the expected key type.
        if let Some(last) = tokens.last().filter(|_| tokens.len() >= 3) {
            if let Some(inner) = last.strip_prefix('(').and_then(|s| s.strip_suffix(')')) {
                if !trailing_type_matches(inner, expected_key_type) {
                    return Err((
                        UpdateErrorCode::FingerprintMismatch,
                        "key type in pasted ssh-keygen output does not match".into(),
                    ));
                }
            }
        }

        tokens[1]
    };

    if !fp_token.starts_with("SHA256:") {
        return Err((
            UpdateErrorCode::InvalidConfirmation,
            "only full SHA256:... fingerprints are accepted".into(),
        ));
    }

    let parsed_fp = Fingerprint::from_str(fp_token).map_err(|_| {
        (
            UpdateErrorCode::InvalidConfirmation,
            "invalid SHA256 fingerprint format".into(),
        )
    })?;
    if parsed_fp.algorithm() != HashAlg::Sha256 {
        return Err((
            UpdateErrorCode::InvalidConfirmation,
            "only SHA256 fingerprints are accepted".into(),
        ));
    }

    if parsed_fp != expected_fp {
        return Err((
            UpdateErrorCode::FingerprintMismatch,
            "fingerprint does not match the key offered by the server".into(),
        ));
    }

    Ok(())
}

fn trailing_type_matches(pasted_type: &str, expected_key_type: &str) -> bool {
    let pasted = pasted_type.trim().to_ascii_uppercase();
    let expected = expected_key_type.trim().to_ascii_uppercase();
    if pasted == expected {
        return true;
    }
    // `ssh-keygen -lf` prints `(ECDSA)` for all NIST curves, while MySSH shows
    // `ECDSA P-256` / `ECDSA P-384` / `ECDSA P-521`.
    if pasted == "ECDSA" && expected.starts_with("ECDSA") {
        return true;
    }
    false
}

// ---------------------------------------------------------------------------
// HostKeyChangeStore (Section 5.1)
// ---------------------------------------------------------------------------

/// Whether a host key change was observed by an interactive flow or background monitor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChangeSourceKind {
    Interactive,
    Monitor,
}

/// Notification that a previously issued `change_id` is no longer valid.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InvalidatedChange {
    pub change_id: String,
    pub reason: InvalidatedReason,
}

/// Read-only view returned when registering a host key change.
#[derive(Debug, Clone)]
pub struct RegisteredChangeView {
    pub change_id: Option<String>,
    pub target_name: String,
    pub host: String,
    pub port: u16,
    pub is_jump: bool,
    pub hop_index: usize,
    pub key_type: String,
    pub new_fingerprint: String,
    pub saved_keys: Vec<SavedHostKey>,
    pub old_fingerprint: Option<String>,
    pub file: PathBuf,
    pub write_file: Option<PathBuf>,
    pub legacy: bool,
    pub verify_command: Option<String>,
    pub action: HostKeyAction,
    pub reason: Option<HostKeyReason>,
    pub remaining_ms: u64,
}

/// Return value of [`HostKeyChangeStore::register`].
#[derive(Debug, Clone)]
pub struct RegisterOutcome {
    pub view: RegisteredChangeView,
    pub invalidated: Vec<InvalidatedChange>,
}

/// Core input for confirming a host key change (mapped from GUI DTO).
#[derive(Debug, Clone)]
pub struct ConfirmRequest {
    pub change_id: String,
    pub target_name: String,
    pub old_fingerprint: String,
    pub new_fingerprint: String,
    pub manual_confirmed: bool,
    pub verification_text: String,
}

/// Core result of a successful confirmation.
#[derive(Debug, Clone)]
pub struct ConfirmResult {
    pub change_id: String,
    pub outcome: UpdateOutcome,
    pub backup_path: Option<PathBuf>,
    pub retry_targets: Vec<String>,
    pub monitor_targets: Vec<String>,
    pub first_settlement: bool,
}

/// Core error returned by [`HostKeyChangeStore::confirm`].
#[derive(Debug, Clone)]
pub struct ConfirmError {
    pub code: UpdateErrorCode,
    pub message: String,
    pub backup_path: Option<PathBuf>,
    pub invalidated: Vec<InvalidatedChange>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CandidateStatus {
    Pending,
    Applying,
    Conflict { since: Instant },
}

struct CandidateEntry {
    change_id: String,
    first_seen: Instant,
    config_generation: u64,
    status: CandidateStatus,
    change: Arc<HostKeyChange>,
    routes: HashMap<String, RouteSnapshot>,
    monitor_targets: HashSet<String>,
}

#[derive(Clone)]
struct CompletedEntry {
    completed_at: Instant,
    change_id: String,
    target_names: HashSet<String>,
    old_fingerprint: String,
    new_fingerprint: String,
    outcome: UpdateOutcome,
    backup_path: Option<PathBuf>,
    retry_targets: Vec<String>,
}

#[derive(Default)]
struct StoreInner {
    active: HashMap<Endpoint, CandidateEntry>,
    by_id: HashMap<String, Endpoint>,
    completed: VecDeque<CompletedEntry>,
    config_generation: u64,
}

impl StoreInner {
    fn cleanup_expired(&mut self, now: Instant) -> Vec<InvalidatedChange> {
        let mut invalidated = Vec::new();
        let expired_endpoints: Vec<Endpoint> = self
            .active
            .iter()
            .filter_map(|(ep, entry)| {
                let expired = match entry.status {
                    CandidateStatus::Pending => {
                        now.saturating_duration_since(entry.first_seen) >= CANDIDATE_TTL
                    }
                    CandidateStatus::Conflict { since } => {
                        now.saturating_duration_since(since) >= CANDIDATE_TTL
                    }
                    CandidateStatus::Applying => false,
                };
                if expired {
                    Some(ep.clone())
                } else {
                    None
                }
            })
            .collect();

        for ep in expired_endpoints {
            if let Some(removed) = self.active.remove(&ep) {
                self.by_id.remove(&removed.change_id);
                if matches!(removed.status, CandidateStatus::Pending) {
                    invalidated.push(InvalidatedChange {
                        change_id: removed.change_id,
                        reason: InvalidatedReason::Expired,
                    });
                }
            }
        }

        while let Some(front) = self.completed.front() {
            if now.saturating_duration_since(front.completed_at) >= COMPLETED_TTL {
                self.completed.pop_front();
            } else {
                break;
            }
        }

        invalidated
    }
}

/// Manages pending host key change candidates, deduplication, conflict
/// detection, expiration, and one-time confirmation settlement.
#[derive(Default)]
pub struct HostKeyChangeStore {
    inner: Mutex<StoreInner>,
}

impl HostKeyChangeStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a host key change captured during a handshake.
    pub fn register(
        &self,
        change: Arc<HostKeyChange>,
        source_kind: ChangeSourceKind,
    ) -> RegisterOutcome {
        self.register_at(change, source_kind, Instant::now())
    }

    pub(crate) fn register_at(
        &self,
        change: Arc<HostKeyChange>,
        source_kind: ChangeSourceKind,
        now: Instant,
    ) -> RegisterOutcome {
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut invalidated = inner.cleanup_expired(now);

        let route = change.route().cloned();
        let target_name = route
            .as_ref()
            .map(|r| r.target_name().to_string())
            .unwrap_or_default();
        let is_jump = route.as_ref().is_some_and(RouteSnapshot::is_jump);
        let hop_index = route.as_ref().map_or(0, RouteSnapshot::failed_hop);

        // Missing route or non-actionable change => review-only view without registering.
        if route.is_none() || change.action() == HostKeyAction::ReviewOnly {
            let reason = if route.is_none() {
                Some(HostKeyReason::RouteChanged)
            } else {
                change.reason().or(Some(HostKeyReason::Protected))
            };
            return RegisterOutcome {
                view: build_review_only_view(&change, target_name, is_jump, hop_index, reason),
                invalidated,
            };
        }
        let route = route.expect("checked above");
        let ep = change.endpoint().clone();

        if let Some(existing) = inner.active.get_mut(&ep) {
            match existing.status {
                CandidateStatus::Conflict { .. } => {
                    return RegisterOutcome {
                        view: build_review_only_view(
                            &change,
                            target_name,
                            is_jump,
                            hop_index,
                            Some(HostKeyReason::Conflict),
                        ),
                        invalidated,
                    };
                }
                CandidateStatus::Pending | CandidateStatus::Applying => {
                    // Conflict: different new key observed for the same endpoint!
                    if existing.change.new_key.key_data() != change.new_key.key_data() {
                        let old_id = existing.change_id.clone();
                        existing.status = CandidateStatus::Conflict { since: now };
                        inner.by_id.remove(&old_id);
                        invalidated.push(InvalidatedChange {
                            change_id: old_id,
                            reason: InvalidatedReason::Conflict,
                        });
                        return RegisterOutcome {
                            view: build_review_only_view(
                                &change,
                                target_name,
                                is_jump,
                                hop_index,
                                Some(HostKeyReason::Conflict),
                            ),
                            invalidated,
                        };
                    }

                    // Same new key, check if original saved records / action changed.
                    let same_basis = existing.change.snapshot == change.snapshot
                        && existing.change.action == change.action
                        && existing.change.old_fingerprint == change.old_fingerprint
                        && existing.change.legacy == change.legacy;

                    if same_basis {
                        existing.routes.insert(target_name.clone(), route);
                        if source_kind == ChangeSourceKind::Monitor {
                            existing.monitor_targets.insert(target_name.clone());
                        }
                        let remaining = CANDIDATE_TTL
                            .saturating_sub(now.saturating_duration_since(existing.first_seen));
                        let view = build_actionable_view(
                            &existing.change,
                            existing.change_id.clone(),
                            target_name,
                            is_jump,
                            hop_index,
                            remaining,
                        );
                        return RegisterOutcome { view, invalidated };
                    }

                    // Basis changed while pending: revoke old ID and replace with fresh candidate.
                    let old_id = existing.change_id.clone();
                    inner.by_id.remove(&old_id);
                    invalidated.push(InvalidatedChange {
                        change_id: old_id,
                        reason: InvalidatedReason::Stale,
                    });
                    inner.active.remove(&ep);
                }
            }
        }

        if inner.active.len() >= MAX_ACTIVE_ENDPOINTS {
            return RegisterOutcome {
                view: build_review_only_view(
                    &change,
                    target_name,
                    is_jump,
                    hop_index,
                    Some(HostKeyReason::Capacity),
                ),
                invalidated,
            };
        }

        let Ok(change_id) = generate_change_id() else {
            return RegisterOutcome {
                view: build_review_only_view(
                    &change,
                    target_name,
                    is_jump,
                    hop_index,
                    Some(HostKeyReason::Protected),
                ),
                invalidated,
            };
        };

        let mut routes = HashMap::new();
        routes.insert(target_name.clone(), route);
        let mut monitor_targets = HashSet::new();
        if source_kind == ChangeSourceKind::Monitor {
            monitor_targets.insert(target_name.clone());
        }

        let config_generation = inner.config_generation;
        inner.by_id.insert(change_id.clone(), ep.clone());
        inner.active.insert(
            ep,
            CandidateEntry {
                change_id: change_id.clone(),
                first_seen: now,
                config_generation,
                status: CandidateStatus::Pending,
                change: Arc::clone(&change),
                routes,
                monitor_targets,
            },
        );

        let view = build_actionable_view(
            &change,
            change_id,
            target_name,
            is_jump,
            hop_index,
            CANDIDATE_TTL,
        );
        RegisterOutcome { view, invalidated }
    }

    /// Revalidates all active candidates against a newly loaded host list,
    /// bumping the config generation and invalidating affected candidates.
    pub fn invalidate_for_hosts(&self, hosts: &[Host]) -> Vec<InvalidatedChange> {
        self.invalidate_for_hosts_at(hosts, Instant::now())
    }

    pub(crate) fn invalidate_for_hosts_at(
        &self,
        hosts: &[Host],
        now: Instant,
    ) -> Vec<InvalidatedChange> {
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut invalidated = inner.cleanup_expired(now);
        inner.config_generation = inner.config_generation.wrapping_add(1);

        let mut remove_endpoints = Vec::new();
        for (ep, entry) in &mut inner.active {
            if !matches!(entry.status, CandidateStatus::Pending) {
                continue;
            }
            entry
                .routes
                .retain(|_, route| route.verify_against_hosts(hosts));
            entry
                .monitor_targets
                .retain(|name| entry.routes.contains_key(name));
            if entry.routes.is_empty() {
                remove_endpoints.push(ep.clone());
            }
        }

        for ep in remove_endpoints {
            if let Some(removed) = inner.active.remove(&ep) {
                inner.by_id.remove(&removed.change_id);
                invalidated.push(InvalidatedChange {
                    change_id: removed.change_id,
                    reason: InvalidatedReason::RouteChanged,
                });
            }
        }

        invalidated
    }

    /// Validates, claims, atomically writes, and settles a host key change.
    ///
    /// Performs blocking file I/O and host-config loading — callers in async
    /// contexts must run this inside `tokio::task::spawn_blocking`.
    pub fn confirm(&self, input: ConfirmRequest) -> Result<ConfirmResult, ConfirmError> {
        self.confirm_internal(
            input,
            Instant::now(),
            crate::config::load_all_hosts,
            edit::default_lock_timeout(),
            #[cfg(test)]
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn confirm_internal<F>(
        &self,
        input: ConfirmRequest,
        now: Instant,
        load_hosts: F,
        lock_timeout: Duration,
        #[cfg(test)] fault: Option<edit::EditFault>,
    ) -> Result<ConfirmResult, ConfirmError>
    where
        F: FnOnce() -> anyhow::Result<Vec<Host>>,
    {
        // Step 1 & 2: Check completed replay cache or claim active candidate under lock.
        let claimed = {
            let mut inner = self
                .inner
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let invalidated = inner.cleanup_expired(now);

            // Idempotent replay of an already settled confirmation with identical parameters.
            if let Some(done) = inner.completed.iter().find(|c| {
                c.change_id == input.change_id
                    && c.target_names.contains(&input.target_name)
                    && c.old_fingerprint == input.old_fingerprint
                    && c.new_fingerprint == input.new_fingerprint
            }) {
                return Ok(ConfirmResult {
                    change_id: done.change_id.clone(),
                    outcome: done.outcome,
                    backup_path: done.backup_path.clone(),
                    retry_targets: done.retry_targets.clone(),
                    monitor_targets: Vec::new(),
                    first_settlement: false,
                });
            }

            let Some(ep) = inner.by_id.get(&input.change_id).cloned() else {
                return Err(ConfirmError {
                    code: UpdateErrorCode::Expired,
                    message: "this host key verification request has expired or is no longer valid; please re-check".into(),
                    backup_path: None,
                    invalidated,
                });
            };

            let Some(entry) = inner.active.get_mut(&ep) else {
                return Err(ConfirmError {
                    code: UpdateErrorCode::Expired,
                    message:
                        "this host key verification request is no longer active; please re-check"
                            .into(),
                    backup_path: None,
                    invalidated,
                });
            };

            match entry.status {
                CandidateStatus::Applying => {
                    return Err(ConfirmError {
                        code: UpdateErrorCode::Busy,
                        message: "this host key update is already in progress".into(),
                        backup_path: None,
                        invalidated,
                    });
                }
                CandidateStatus::Conflict { .. } => {
                    return Err(ConfirmError {
                        code: UpdateErrorCode::Conflict,
                        message: "conflicting host keys were observed for this server; automatic update is disabled".into(),
                        backup_path: None,
                        invalidated,
                    });
                }
                CandidateStatus::Pending => {}
            }

            if !entry.routes.contains_key(&input.target_name) {
                return Err(ConfirmError {
                    code: UpdateErrorCode::RouteChanged,
                    message:
                        "the requested host configuration is not associated with this key change"
                            .into(),
                    backup_path: None,
                    invalidated,
                });
            }

            if entry.change.old_fingerprint.as_deref() != Some(input.old_fingerprint.as_str())
                || entry.change.new_fingerprint != input.new_fingerprint
            {
                return Err(ConfirmError {
                    code: UpdateErrorCode::FingerprintMismatch,
                    message: "submitted fingerprints do not match the pending host key change"
                        .into(),
                    backup_path: None,
                    invalidated,
                });
            }

            if let Err((code, msg)) = validate_verification_input(
                input.manual_confirmed,
                &input.verification_text,
                &entry.change.new_key,
                &entry.change.new_key_type,
            ) {
                return Err(ConfirmError {
                    code,
                    message: msg,
                    backup_path: None,
                    invalidated,
                });
            }

            // Transition Pending -> Applying!
            entry.status = CandidateStatus::Applying;
            ClaimedCandidate {
                endpoint: ep,
                change_id: entry.change_id.clone(),
                config_generation: entry.config_generation,
                change: Arc::clone(&entry.change),
                routes: entry.routes.clone(),
                monitor_targets: entry.monitor_targets.clone(),
            }
        };

        // RAII guard: if we panic or return early without settling, release `Applying`.
        let mut guard = ClaimGuard {
            store: self,
            endpoint: claimed.endpoint.clone(),
            change_id: claimed.change_id.clone(),
            settled: false,
        };

        // Step 3: Load current hosts and verify route(s) off-lock.
        let hosts = match load_hosts() {
            Ok(h) => h,
            Err(_) => {
                guard.release_as_invalid(InvalidatedReason::RouteChanged);
                return Err(ConfirmError {
                    code: UpdateErrorCode::RouteChanged,
                    message: "could not reload host configuration to verify route".into(),
                    backup_path: None,
                    invalidated: vec![InvalidatedChange {
                        change_id: claimed.change_id,
                        reason: InvalidatedReason::RouteChanged,
                    }],
                });
            }
        };

        let target_valid = claimed
            .routes
            .get(&input.target_name)
            .is_some_and(|r| r.verify_against_hosts(&hosts));
        if !target_valid {
            guard.release_as_invalid(InvalidatedReason::RouteChanged);
            return Err(ConfirmError {
                code: UpdateErrorCode::RouteChanged,
                message: "the host configuration or ProxyJump route changed; please re-check"
                    .into(),
                backup_path: None,
                invalidated: vec![InvalidatedChange {
                    change_id: claimed.change_id,
                    reason: InvalidatedReason::RouteChanged,
                }],
            });
        }

        let mut valid_retry_targets: Vec<String> = claimed
            .routes
            .iter()
            .filter(|(_, route)| route.verify_against_hosts(&hosts))
            .map(|(name, _)| name.clone())
            .collect();
        valid_retry_targets.sort();
        valid_retry_targets.dedup();

        let valid_monitor_targets: Vec<String> = valid_retry_targets
            .iter()
            .filter(|name| claimed.monitor_targets.contains(*name))
            .cloned()
            .collect();

        let primary_path = match claimed.change.write_file() {
            Some(p) => p,
            None => {
                guard.release_to_pending();
                return Err(ConfirmError {
                    code: UpdateErrorCode::Protected,
                    message: "no writable known_hosts path for this change".into(),
                    backup_path: None,
                    invalidated: Vec::new(),
                });
            }
        };

        let Some(old_key) = claimed.change.old_key.as_ref() else {
            guard.release_to_pending();
            return Err(ConfirmError {
                code: UpdateErrorCode::Protected,
                message: "no unique old host key to replace".into(),
                backup_path: None,
                invalidated: Vec::new(),
            });
        };

        let (_, raw_host) = records::parse_endpoint(
            claimed.change.display_host(),
            claimed.change.endpoint().port(),
        )
        .map_err(|e| {
            guard.release_to_pending();
            ConfirmError {
                code: UpdateErrorCode::Protected,
                message: e.to_string(),
                backup_path: None,
                invalidated: Vec::new(),
            }
        })?;

        // Step 4: Atomic commit with pre-commit store gate.
        let commit_res = edit::commit_host_key_update(
            CommitParams {
                primary_path,
                legacy_path: claimed.change.legacy_path.as_deref(),
                endpoint: claimed.change.endpoint(),
                raw_host: &raw_host,
                action: claimed.change.action(),
                old_key,
                new_key: &claimed.change.new_key,
                saved_keys: claimed.change.saved_keys(),
                expected_snapshot: &claimed.change.snapshot,
                lock_timeout,
                #[cfg(test)]
                fault,
            },
            || {
                let inner = self
                    .inner
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                let Some(entry) = inner.active.get(&claimed.endpoint) else {
                    return Err((
                        UpdateErrorCode::Expired,
                        "verification request is no longer active".into(),
                    ));
                };
                if entry.change_id != claimed.change_id {
                    return Err((
                        UpdateErrorCode::Stale,
                        "verification request was superseded".into(),
                    ));
                }
                match entry.status {
                    CandidateStatus::Conflict { .. } => {
                        return Err((
                            UpdateErrorCode::Conflict,
                            "conflicting host keys were observed before commit".into(),
                        ));
                    }
                    CandidateStatus::Applying => {}
                    CandidateStatus::Pending => {
                        return Err((UpdateErrorCode::Stale, "verification claim was lost".into()));
                    }
                }
                if now.saturating_duration_since(entry.first_seen) >= CANDIDATE_TTL {
                    return Err((
                        UpdateErrorCode::Expired,
                        "verification request expired before commit".into(),
                    ));
                }
                if inner.config_generation != claimed.config_generation
                    && !claimed
                        .routes
                        .get(&input.target_name)
                        .is_some_and(|r| r.verify_against_hosts(&hosts))
                {
                    return Err((
                        UpdateErrorCode::RouteChanged,
                        "host configuration changed before commit".into(),
                    ));
                }
                Ok(())
            },
        );

        match commit_res {
            Ok(success) => {
                // Step 6: Consume candidate and store completed summary for replay.
                let mut inner = self
                    .inner
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                if let Some(entry) = inner.active.get(&claimed.endpoint) {
                    if entry.change_id == claimed.change_id {
                        inner.active.remove(&claimed.endpoint);
                        inner.by_id.remove(&claimed.change_id);
                    }
                }
                if inner.completed.len() >= MAX_COMPLETED {
                    inner.completed.pop_front();
                }
                let target_names: HashSet<String> = claimed.routes.keys().cloned().collect();
                inner.completed.push_back(CompletedEntry {
                    completed_at: now,
                    change_id: claimed.change_id.clone(),
                    target_names,
                    old_fingerprint: input.old_fingerprint,
                    new_fingerprint: input.new_fingerprint,
                    outcome: success.outcome,
                    backup_path: success.backup_path.clone(),
                    retry_targets: valid_retry_targets.clone(),
                });
                guard.settled = true;

                tracing::info!(
                    action = ?claimed.change.action(),
                    key_type = %claimed.change.new_key_type(),
                    old_fp = ?claimed.change.old_fingerprint(),
                    new_fp = %claimed.change.new_fingerprint(),
                    outcome = ?success.outcome,
                    "known_hosts key update settled"
                );

                Ok(ConfirmResult {
                    change_id: claimed.change_id,
                    outcome: success.outcome,
                    backup_path: success.backup_path,
                    retry_targets: valid_retry_targets,
                    monitor_targets: valid_monitor_targets,
                    first_settlement: true,
                })
            }
            Err(err) => {
                let mut invalidated = Vec::new();
                match err.code {
                    // Retryable before-commit errors: return to Pending so user can retry within TTL.
                    UpdateErrorCode::Busy
                    | UpdateErrorCode::ReadFailed
                    | UpdateErrorCode::BackupFailed
                    | UpdateErrorCode::WriteFailed => {
                        guard.release_to_pending();
                    }
                    // Terminal errors: invalidate candidate.
                    UpdateErrorCode::Expired => {
                        guard.release_as_invalid(InvalidatedReason::Expired);
                        invalidated.push(InvalidatedChange {
                            change_id: claimed.change_id,
                            reason: InvalidatedReason::Expired,
                        });
                    }
                    UpdateErrorCode::Conflict => {
                        guard.settled = true; // already in Conflict state
                        invalidated.push(InvalidatedChange {
                            change_id: claimed.change_id,
                            reason: InvalidatedReason::Conflict,
                        });
                    }
                    UpdateErrorCode::RouteChanged => {
                        guard.release_as_invalid(InvalidatedReason::RouteChanged);
                        invalidated.push(InvalidatedChange {
                            change_id: claimed.change_id,
                            reason: InvalidatedReason::RouteChanged,
                        });
                    }
                    UpdateErrorCode::Stale
                    | UpdateErrorCode::Protected
                    | UpdateErrorCode::CommitUncertain
                    | UpdateErrorCode::InvalidConfirmation
                    | UpdateErrorCode::FingerprintMismatch => {
                        guard.release_as_invalid(InvalidatedReason::Stale);
                        invalidated.push(InvalidatedChange {
                            change_id: claimed.change_id,
                            reason: InvalidatedReason::Stale,
                        });
                    }
                }
                Err(ConfirmError {
                    code: err.code,
                    message: err.message,
                    backup_path: err.backup_path,
                    invalidated,
                })
            }
        }
    }
}

struct ClaimedCandidate {
    endpoint: Endpoint,
    change_id: String,
    config_generation: u64,
    change: Arc<HostKeyChange>,
    routes: HashMap<String, RouteSnapshot>,
    monitor_targets: HashSet<String>,
}

struct ClaimGuard<'a> {
    store: &'a HostKeyChangeStore,
    endpoint: Endpoint,
    change_id: String,
    settled: bool,
}

impl ClaimGuard<'_> {
    fn release_to_pending(&mut self) {
        if self.settled {
            return;
        }
        let mut inner = self
            .store
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(entry) = inner.active.get_mut(&self.endpoint) {
            if entry.change_id == self.change_id
                && matches!(entry.status, CandidateStatus::Applying)
            {
                entry.status = CandidateStatus::Pending;
            }
        }
        self.settled = true;
    }

    fn release_as_invalid(&mut self, _reason: InvalidatedReason) {
        if self.settled {
            return;
        }
        let mut inner = self
            .store
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(entry) = inner.active.get(&self.endpoint) {
            if entry.change_id == self.change_id {
                inner.active.remove(&self.endpoint);
                inner.by_id.remove(&self.change_id);
            }
        }
        self.settled = true;
    }
}

impl Drop for ClaimGuard<'_> {
    fn drop(&mut self) {
        if !self.settled {
            self.release_to_pending();
        }
    }
}

fn generate_change_id() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes)?;
    let mut hex = String::with_capacity(32);
    for b in bytes {
        hex.push_str(&format!("{b:02x}"));
    }
    Ok(hex)
}

fn build_review_only_view(
    change: &HostKeyChange,
    target_name: String,
    is_jump: bool,
    hop_index: usize,
    reason: Option<HostKeyReason>,
) -> RegisteredChangeView {
    RegisteredChangeView {
        change_id: None,
        target_name,
        host: change.display_host().to_string(),
        port: change.endpoint().port(),
        is_jump,
        hop_index,
        key_type: change.new_key_type().to_string(),
        new_fingerprint: change.new_fingerprint().to_string(),
        saved_keys: change.saved_keys().to_vec(),
        old_fingerprint: None,
        file: change.file().to_path_buf(),
        write_file: None,
        legacy: change.legacy(),
        verify_command: change.verify_command().map(str::to_string),
        action: HostKeyAction::ReviewOnly,
        reason: reason.or(Some(HostKeyReason::Protected)),
        remaining_ms: 0,
    }
}

fn build_actionable_view(
    change: &HostKeyChange,
    change_id: String,
    target_name: String,
    is_jump: bool,
    hop_index: usize,
    remaining: Duration,
) -> RegisteredChangeView {
    RegisteredChangeView {
        change_id: Some(change_id),
        target_name,
        host: change.display_host().to_string(),
        port: change.endpoint().port(),
        is_jump,
        hop_index,
        key_type: change.new_key_type().to_string(),
        new_fingerprint: change.new_fingerprint().to_string(),
        saved_keys: change.saved_keys().to_vec(),
        old_fingerprint: change.old_fingerprint().map(str::to_string),
        file: change.file().to_path_buf(),
        write_file: change.write_file().map(Path::to_path_buf),
        legacy: change.legacy(),
        verify_command: change.verify_command().map(str::to_string),
        action: change.action(),
        reason: None,
        remaining_ms: remaining.as_millis() as u64,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh::known_hosts;
    use russh::keys::PrivateKey;

    fn ed25519() -> PublicKey {
        let mut rng = russh::keys::key::safe_rng();
        PrivateKey::random(&mut rng, Algorithm::Ed25519)
            .expect("ed25519")
            .public_key()
            .clone()
    }

    fn test_host(name: &str, hostname: &str, port: u16) -> Host {
        Host {
            name: name.to_string(),
            hostname: hostname.to_string(),
            port,
            user: "ops".to_string(),
            ..Host::default()
        }
    }

    fn make_change(
        file: &Path,
        host: &Host,
        old_key: &PublicKey,
        new_key: &PublicKey,
    ) -> Arc<HostKeyChange> {
        let files = [file.to_path_buf()];
        match known_hosts::check_in_with_legacy(&files, None, &host.hostname, host.port, new_key) {
            known_hosts::Verdict::Changed { detail, .. } => {
                assert_eq!(
                    detail.old_fingerprint(),
                    Some(old_key.fingerprint(HashAlg::Sha256).to_string().as_str())
                );
                let route = RouteSnapshot::from_hosts(host, &[], 0);
                Arc::new(detail.with_route(route, None))
            }
            _ => panic!("expected Changed verdict"),
        }
    }

    #[test]
    fn verification_input_accepts_manual_and_valid_paste_and_rejects_bad_inputs() {
        let key = ed25519();
        let other = ed25519();
        let fp = key.fingerprint(HashAlg::Sha256).to_string();
        let other_fp = other.fingerprint(HashAlg::Sha256).to_string();

        // Manual confirmed, empty text -> OK
        assert!(validate_verification_input(true, "", &key, "ED25519").is_ok());
        // Not confirmed, empty text -> InvalidConfirmation
        assert_eq!(
            validate_verification_input(false, "   ", &key, "ED25519")
                .unwrap_err()
                .0,
            UpdateErrorCode::InvalidConfirmation
        );
        // Bare SHA256 match -> OK even if manual_confirmed is false
        assert!(validate_verification_input(false, &fp, &key, "ED25519").is_ok());
        // Full ssh-keygen -lf output -> OK
        let line = format!("256 {fp} root@vm-a (ED25519)");
        assert!(validate_verification_input(false, &line, &key, "ED25519").is_ok());
        // Wrong type in ssh-keygen -lf -> FingerprintMismatch
        let wrong_type = format!("256 {fp} root@vm-a (RSA)");
        assert_eq!(
            validate_verification_input(true, &wrong_type, &key, "ED25519")
                .unwrap_err()
                .0,
            UpdateErrorCode::FingerprintMismatch
        );
        // Wrong fingerprint -> FingerprintMismatch even if manual_confirmed is true!
        assert_eq!(
            validate_verification_input(true, &other_fp, &key, "ED25519")
                .unwrap_err()
                .0,
            UpdateErrorCode::FingerprintMismatch
        );
        // Multi-line -> InvalidConfirmation
        let multi = format!("{fp}\n{fp}");
        assert_eq!(
            validate_verification_input(true, &multi, &key, "ED25519")
                .unwrap_err()
                .0,
            UpdateErrorCode::InvalidConfirmation
        );
        // Multiple fingerprints on one line -> InvalidConfirmation
        let two_fps = format!("256 {fp} {other_fp} (ED25519)");
        assert_eq!(
            validate_verification_input(false, &two_fps, &key, "ED25519")
                .unwrap_err()
                .0,
            UpdateErrorCode::InvalidConfirmation
        );
        // MD5 -> InvalidConfirmation
        assert_eq!(
            validate_verification_input(false, "MD5:00:11:22:33", &key, "ED25519")
                .unwrap_err()
                .0,
            UpdateErrorCode::InvalidConfirmation
        );
    }

    #[test]
    fn store_dedup_conflict_expiry_and_idempotent_replay() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("known_hosts");
        let a = ed25519();
        let b = ed25519();
        let c = ed25519();
        std::fs::write(&file, format!("192.0.2.10 {}\n", a.to_openssh().unwrap())).unwrap();

        let host_a = test_host("vm-a", "192.0.2.10", 22);
        let host_alias = test_host("vm-alias", "192.0.2.10", 22);
        let hosts = vec![host_a.clone(), host_alias.clone()];

        let store = HostKeyChangeStore::new();
        let t0 = Instant::now();

        let ch1 = make_change(&file, &host_a, &a, &b);
        let r1 = store.register_at(ch1, ChangeSourceKind::Interactive, t0);
        let id1 = r1.view.change_id.clone().expect("change_id");
        assert_eq!(r1.view.remaining_ms, 300_000);

        // Same endpoint & key from another alias + monitor -> reuses same ID, does not extend TTL.
        let ch2 = make_change(&file, &host_alias, &a, &b);
        let r2 = store.register_at(ch2, ChangeSourceKind::Monitor, t0 + Duration::from_secs(10));
        assert_eq!(r2.view.change_id.as_deref(), Some(id1.as_str()));
        assert_eq!(r2.view.remaining_ms, 290_000);

        // Expiry boundary: 299s is still valid, 300s is expired.
        let bad_confirm = ConfirmRequest {
            change_id: id1.clone(),
            target_name: "vm-a".into(),
            old_fingerprint: a.fingerprint(HashAlg::Sha256).to_string(),
            new_fingerprint: b.fingerprint(HashAlg::Sha256).to_string(),
            manual_confirmed: true,
            verification_text: String::new(),
        };
        let err_exp = store
            .confirm_internal(
                bad_confirm.clone(),
                t0 + Duration::from_secs(300),
                || Ok(hosts.clone()),
                Duration::from_secs(1),
                None,
            )
            .unwrap_err();
        assert_eq!(err_exp.code, UpdateErrorCode::Expired);
        assert!(std::fs::read_to_string(&file)
            .unwrap()
            .contains(&a.to_openssh().unwrap()));

        // Re-register and confirm at 299s -> succeeds!
        let r3 = store.register_at(
            make_change(&file, &host_a, &a, &b),
            ChangeSourceKind::Interactive,
            t0,
        );
        let id3 = r3.view.change_id.clone().unwrap();
        let req3 = ConfirmRequest {
            change_id: id3.clone(),
            ..bad_confirm
        };
        let ok1 = store
            .confirm_internal(
                req3.clone(),
                t0 + Duration::from_secs(299),
                || Ok(hosts.clone()),
                Duration::from_secs(1),
                None,
            )
            .unwrap();
        assert!(ok1.first_settlement);
        assert_eq!(ok1.outcome, UpdateOutcome::Applied);
        assert!(ok1.backup_path.is_some());

        // Idempotent replay with identical params -> succeeds with first_settlement = false!
        let ok2 = store
            .confirm_internal(
                req3,
                t0 + Duration::from_secs(299),
                || Ok(hosts.clone()),
                Duration::from_secs(1),
                None,
            )
            .unwrap();
        assert!(!ok2.first_settlement);
        assert_eq!(ok2.outcome, UpdateOutcome::Applied);

        // Now file has B; observing C vs another D causes Conflict!
        let d = ed25519();
        let rc = store.register_at(
            make_change(&file, &host_a, &b, &c),
            ChangeSourceKind::Interactive,
            t0,
        );
        let idc = rc.view.change_id.clone().unwrap();
        let rd = store.register_at(
            make_change(&file, &host_a, &b, &d),
            ChangeSourceKind::Interactive,
            t0 + Duration::from_secs(5),
        );
        assert_eq!(rd.view.action, HostKeyAction::ReviewOnly);
        assert_eq!(rd.view.reason, Some(HostKeyReason::Conflict));
        assert_eq!(rd.invalidated.len(), 1);
        assert_eq!(rd.invalidated[0].change_id, idc);
        assert_eq!(rd.invalidated[0].reason, InvalidatedReason::Conflict);
    }
}
