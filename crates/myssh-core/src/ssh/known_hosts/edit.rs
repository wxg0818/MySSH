//! Safe, locked, atomic `known_hosts` editing and coordinated first-use learning.
//!
//! All MySSH mutations of `~/.ssh/known_hosts` coordinate through a fixed
//! sidecar lock file `known_hosts.myssh.lock` in the same directory.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use russh::keys::PublicKey;
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

use crate::ssh::host_key_change::{
    Endpoint, HostKeyAction, SavedHostKey, UpdateErrorCode, UpdateOutcome,
};
use crate::ssh::known_hosts::records::{
    self, is_already_applied, is_safe_edit_target, parse_for_endpoint, plan_pin_primary,
    plan_replace, read_known_hosts_file, KnownHostsSnapshot, RecordMarker,
};
use crate::ssh::known_hosts::{self, Verdict};

/// Maximum time to wait for the sidecar lock file before returning `Busy`.
const LOCK_WAIT_TIMEOUT: Duration = Duration::from_secs(2);
const LOCK_POLL_INTERVAL: Duration = Duration::from_millis(20);

/// Controlled fault injection points for testing K15 failure recovery paths.
#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum EditFault {
    Backup,
    TempWrite,
    Replace,
    PostVerify,
}

/// Result of a committed `known_hosts` update.
#[derive(Debug, Clone)]
pub(crate) struct CommitSuccess {
    pub(crate) outcome: UpdateOutcome,
    pub(crate) backup_path: Option<PathBuf>,
}

/// Structured error from a `known_hosts` update attempt.
#[derive(Debug, Clone)]
pub(crate) struct CommitError {
    pub(crate) code: UpdateErrorCode,
    pub(crate) message: String,
    pub(crate) backup_path: Option<PathBuf>,
}

impl CommitError {
    pub(crate) fn new(code: UpdateErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            backup_path: None,
        }
    }

    pub(crate) fn with_backup(
        code: UpdateErrorCode,
        message: impl Into<String>,
        backup_path: Option<PathBuf>,
    ) -> Self {
        Self {
            code,
            message: message.into(),
            backup_path,
        }
    }
}

/// RAII guard for the `known_hosts.myssh.lock` sidecar file.
pub(crate) struct SidecarLock {
    _file: File,
}

impl SidecarLock {
    pub(crate) fn acquire(primary_path: &Path, timeout: Duration) -> Result<Self, CommitError> {
        let parent = primary_path.parent().ok_or_else(|| {
            CommitError::new(
                UpdateErrorCode::WriteFailed,
                "known_hosts path has no parent directory",
            )
        })?;
        ensure_ssh_dir(parent).map_err(|e| {
            CommitError::new(
                UpdateErrorCode::WriteFailed,
                format!("cannot prepare SSH directory {}: {e}", parent.display()),
            )
        })?;

        let lock_path = parent.join("known_hosts.myssh.lock");
        let file = open_private_rw(&lock_path).map_err(|e| {
            CommitError::new(
                UpdateErrorCode::WriteFailed,
                format!("cannot open lock file {}: {e}", lock_path.display()),
            )
        })?;

        let deadline = Instant::now() + timeout;
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(Self { _file: file }),
                Err(fs::TryLockError::WouldBlock) => {
                    if Instant::now() >= deadline {
                        return Err(CommitError::new(
                            UpdateErrorCode::Busy,
                            "another known_hosts update is in progress; please retry",
                        ));
                    }
                    std::thread::sleep(LOCK_POLL_INTERVAL);
                }
                Err(fs::TryLockError::Error(e)) => {
                    return Err(CommitError::new(
                        UpdateErrorCode::WriteFailed,
                        format!("failed to acquire lock {}: {e}", lock_path.display()),
                    ));
                }
            }
        }
    }
}

/// File identity used to detect external replacements between read and commit.
#[derive(Debug, Clone, PartialEq, Eq)]
struct FileIdentity {
    len: u64,
    modified: Option<SystemTime>,
    #[cfg(unix)]
    dev: u64,
    #[cfg(unix)]
    ino: u64,
}

fn file_identity(path: &Path) -> io::Result<Option<FileIdentity>> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
        Ok(meta) => Ok(Some(FileIdentity {
            len: meta.len(),
            modified: meta.modified().ok(),
            #[cfg(unix)]
            dev: std::os::unix::fs::MetadataExt::dev(&meta),
            #[cfg(unix)]
            ino: std::os::unix::fs::MetadataExt::ino(&meta),
        })),
    }
}

fn sha256_bytes(bytes: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher.finalize().into()
}

fn random_hex_suffix() -> Result<String, io::Error> {
    let mut buf = [0u8; 8];
    getrandom::fill(&mut buf).map_err(|e| io::Error::other(format!("getrandom failed: {e}")))?;
    let mut out = String::with_capacity(16);
    for b in buf {
        out.push_str(&format!("{b:02x}"));
    }
    Ok(out)
}

fn ensure_ssh_dir(dir: &Path) -> io::Result<()> {
    if dir.exists() {
        return Ok(());
    }
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

fn open_private_rw(path: &Path) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.read(true).write(true).create(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let file = opts.open(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = file.set_permissions(fs::Permissions::from_mode(0o600));
    }
    Ok(file)
}

fn set_private_file_perms(file: &File) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    {
        let _ = file;
    }
    Ok(())
}

fn sync_parent_dir(parent: &Path) {
    #[cfg(unix)]
    {
        if let Ok(dir) = File::open(parent) {
            let _ = dir.sync_all();
        }
    }
    #[cfg(not(unix))]
    {
        let _ = parent;
    }
}

/// Parameters for committing a verified host key update.
pub(crate) struct CommitParams<'a> {
    pub(crate) primary_path: &'a Path,
    pub(crate) legacy_path: Option<&'a Path>,
    pub(crate) endpoint: &'a Endpoint,
    pub(crate) raw_host: &'a str,
    pub(crate) action: HostKeyAction,
    pub(crate) old_key: &'a PublicKey,
    pub(crate) new_key: &'a PublicKey,
    pub(crate) saved_keys: &'a [SavedHostKey],
    pub(crate) expected_snapshot: &'a KnownHostsSnapshot,
    pub(crate) lock_timeout: Duration,
    #[cfg(test)]
    pub(crate) fault: Option<EditFault>,
}

/// Executes Section 6.1 steps 1–8 atomically under `known_hosts.myssh.lock`.
pub(crate) fn commit_host_key_update<F>(
    params: CommitParams<'_>,
    pre_commit_gate: F,
) -> Result<CommitSuccess, CommitError>
where
    F: FnOnce() -> Result<(), (UpdateErrorCode, String)>,
{
    let parent = params.primary_path.parent().ok_or_else(|| {
        CommitError::new(
            UpdateErrorCode::WriteFailed,
            "known_hosts path has no parent directory",
        )
    })?;

    // Step 1: Acquire sidecar lock.
    let _lock = SidecarLock::acquire(params.primary_path, params.lock_timeout)?;

    // Step 2: Re-verify path safety (no symlinks, directories, hard links, read-only).
    if !is_safe_edit_target(params.primary_path) {
        return Err(CommitError::new(
            UpdateErrorCode::Protected,
            format!(
                "{} is a symlink, special file, hard-linked, or read-only and cannot be safely replaced",
                params.primary_path.display()
            ),
        ));
    }

    // Step 3: Re-read participating files and compare target snapshots.
    let primary_opt = read_known_hosts_file(params.primary_path).map_err(|e| {
        CommitError::new(
            UpdateErrorCode::ReadFailed,
            format!("failed to read {}: {e}", params.primary_path.display()),
        )
    })?;
    let primary_existed = primary_opt.is_some();
    let primary_raw = primary_opt.unwrap_or_default();
    let primary_parsed = parse_for_endpoint(&primary_raw, params.endpoint, params.raw_host)
        .map_err(|e| {
            CommitError::new(
                UpdateErrorCode::ReadFailed,
                format!("failed to parse {}: {e}", params.primary_path.display()),
            )
        })?;
    let current_primary_snap = primary_parsed.snapshot(&primary_raw, primary_existed);

    // Check if new key was revoked in the meantime.
    if primary_parsed
        .matched
        .iter()
        .any(|m| m.marker == RecordMarker::Revoked && m.key.key_data() == params.new_key.key_data())
    {
        return Err(CommitError::new(
            UpdateErrorCode::Protected,
            "this host key is marked @revoked in known_hosts",
        ));
    }

    let planned_bytes = match params.action {
        HostKeyAction::Replace => {
            if !primary_existed {
                return Err(CommitError::new(
                    UpdateErrorCode::Stale,
                    "known_hosts was removed before the update could be applied; please re-check",
                ));
            }
            if current_primary_snap != params.expected_snapshot.primary {
                if is_already_applied(
                    &primary_parsed,
                    params.saved_keys,
                    params.old_key,
                    params.new_key,
                ) {
                    return Ok(CommitSuccess {
                        outcome: UpdateOutcome::AlreadyApplied,
                        backup_path: None,
                    });
                }
                return Err(CommitError::new(
                    UpdateErrorCode::Stale,
                    "known_hosts entries for this host changed while verifying; please re-check",
                ));
            }
            plan_replace(
                &primary_raw,
                params.endpoint,
                params.raw_host,
                params.old_key,
                params.new_key,
            )
            .map_err(|e| CommitError::new(UpdateErrorCode::Protected, e.to_string()))?
        }
        HostKeyAction::PinPrimary => {
            let legacy_path = params.legacy_path.ok_or_else(|| {
                CommitError::new(
                    UpdateErrorCode::Stale,
                    "legacy known_hosts path is unavailable",
                )
            })?;
            let legacy_opt = read_known_hosts_file(legacy_path).map_err(|e| {
                CommitError::new(
                    UpdateErrorCode::ReadFailed,
                    format!("failed to read {}: {e}", legacy_path.display()),
                )
            })?;
            let legacy_existed = legacy_opt.is_some();
            let legacy_raw = legacy_opt.unwrap_or_default();
            let legacy_parsed = parse_for_endpoint(&legacy_raw, params.endpoint, params.raw_host)
                .map_err(|e| {
                CommitError::new(
                    UpdateErrorCode::ReadFailed,
                    format!("failed to parse {}: {e}", legacy_path.display()),
                )
            })?;
            let current_legacy_snap = legacy_parsed.snapshot(&legacy_raw, legacy_existed);

            if current_primary_snap != params.expected_snapshot.primary {
                if is_already_applied(&primary_parsed, &[], params.old_key, params.new_key) {
                    return Ok(CommitSuccess {
                        outcome: UpdateOutcome::AlreadyApplied,
                        backup_path: None,
                    });
                }
                return Err(CommitError::new(
                    UpdateErrorCode::Stale,
                    "primary known_hosts changed while verifying; please re-check",
                ));
            }
            if params.expected_snapshot.legacy.as_ref() != Some(&current_legacy_snap) {
                return Err(CommitError::new(
                    UpdateErrorCode::Stale,
                    "legacy known_hosts changed while verifying; please re-check",
                ));
            }

            plan_pin_primary(
                &primary_raw,
                &legacy_raw,
                params.endpoint,
                params.raw_host,
                params.new_key,
            )
            .map_err(|e| CommitError::new(UpdateErrorCode::Protected, e.to_string()))?
        }
        HostKeyAction::ReviewOnly => {
            return Err(CommitError::new(
                UpdateErrorCode::Protected,
                "this host key change cannot be applied automatically",
            ));
        }
    };

    // Step 4: Capture full file digest & identity before writing temp/backup.
    let before_digest = sha256_bytes(&primary_raw);
    let before_id = file_identity(params.primary_path).map_err(|e| {
        CommitError::new(
            UpdateErrorCode::ReadFailed,
            format!("failed to stat {}: {e}", params.primary_path.display()),
        )
    })?;

    // Step 5a: Write planned bytes to a temp file in the same directory.
    let mut temp_file = NamedTempFile::new_in(parent).map_err(|e| {
        CommitError::new(
            UpdateErrorCode::WriteFailed,
            format!("failed to create temporary file: {e}"),
        )
    })?;
    set_private_file_perms(temp_file.as_file()).map_err(|e| {
        CommitError::new(
            UpdateErrorCode::WriteFailed,
            format!("failed to set temporary file permissions: {e}"),
        )
    })?;

    #[cfg(test)]
    if params.fault == Some(EditFault::TempWrite) {
        return Err(CommitError::new(
            UpdateErrorCode::WriteFailed,
            "injected temporary file write failure",
        ));
    }

    temp_file
        .write_all(&planned_bytes)
        .and_then(|()| temp_file.flush())
        .and_then(|()| temp_file.as_file().sync_all())
        .map_err(|e| {
            CommitError::new(
                UpdateErrorCode::WriteFailed,
                format!("failed to write temporary known_hosts: {e}"),
            )
        })?;

    // Step 5b: Create backup if primary file already exists.
    let backup_path = if primary_existed {
        #[cfg(test)]
        if params.fault == Some(EditFault::Backup) {
            return Err(CommitError::new(
                UpdateErrorCode::BackupFailed,
                "injected backup failure",
            ));
        }

        let suffix = random_hex_suffix().map_err(|e| {
            CommitError::new(
                UpdateErrorCode::BackupFailed,
                format!("failed to generate backup name: {e}"),
            )
        })?;
        let bak_path = parent.join(format!("known_hosts.myssh.{suffix}.bak"));
        let mut bak_tmp = NamedTempFile::new_in(parent).map_err(|e| {
            CommitError::new(
                UpdateErrorCode::BackupFailed,
                format!("failed to create backup temp file: {e}"),
            )
        })?;
        set_private_file_perms(bak_tmp.as_file()).map_err(|e| {
            CommitError::new(
                UpdateErrorCode::BackupFailed,
                format!("failed to set backup permissions: {e}"),
            )
        })?;
        bak_tmp
            .write_all(&primary_raw)
            .and_then(|()| bak_tmp.flush())
            .and_then(|()| bak_tmp.as_file().sync_all())
            .map_err(|e| {
                CommitError::new(
                    UpdateErrorCode::BackupFailed,
                    format!("failed to write backup file: {e}"),
                )
            })?;
        bak_tmp.persist_noclobber(&bak_path).map_err(|e| {
            CommitError::new(
                UpdateErrorCode::BackupFailed,
                format!(
                    "failed to finalize backup {}: {}",
                    bak_path.display(),
                    e.error
                ),
            )
        })?;
        Some(bak_path)
    } else {
        None
    };

    // Step 6a: Pre-commit gate (checks store applying state, expiry, conflict, config gen).
    if let Err((code, msg)) = pre_commit_gate() {
        return Err(CommitError::with_backup(code, msg, backup_path));
    }

    // Step 6b: Re-verify file identity and full digest right before atomic replace.
    let latest_id = file_identity(params.primary_path).map_err(|e| {
        CommitError::with_backup(
            UpdateErrorCode::ReadFailed,
            format!("failed to re-stat {}: {e}", params.primary_path.display()),
            backup_path.clone(),
        )
    })?;
    let latest_bytes = read_known_hosts_file(params.primary_path)
        .map_err(|e| {
            CommitError::with_backup(
                UpdateErrorCode::ReadFailed,
                format!("failed to re-read {}: {e}", params.primary_path.display()),
                backup_path.clone(),
            )
        })?
        .unwrap_or_default();
    if latest_id != before_id || sha256_bytes(&latest_bytes) != before_digest {
        return Err(CommitError::with_backup(
            UpdateErrorCode::Stale,
            "known_hosts was modified externally before commit; keeping external content",
            backup_path,
        ));
    }

    // Step 6c: Atomic commit.
    #[cfg(test)]
    if params.fault == Some(EditFault::Replace) {
        return Err(CommitError::with_backup(
            UpdateErrorCode::WriteFailed,
            "injected atomic replace failure",
            backup_path,
        ));
    }

    if primary_existed {
        temp_file.persist(params.primary_path).map_err(|e| {
            CommitError::with_backup(
                UpdateErrorCode::WriteFailed,
                format!(
                    "failed to atomically replace {}: {}",
                    params.primary_path.display(),
                    e.error
                ),
                backup_path.clone(),
            )
        })?;
    } else {
        temp_file
            .persist_noclobber(params.primary_path)
            .map_err(|e| {
                let code = if e.error.kind() == io::ErrorKind::AlreadyExists {
                    UpdateErrorCode::Stale
                } else {
                    UpdateErrorCode::WriteFailed
                };
                CommitError::with_backup(
                    code,
                    format!(
                        "failed to create {}: {}",
                        params.primary_path.display(),
                        e.error
                    ),
                    backup_path.clone(),
                )
            })?;
    }

    // Step 7: Sync parent directory and verify persisted file.
    sync_parent_dir(parent);

    #[cfg(test)]
    if params.fault == Some(EditFault::PostVerify) {
        return Err(CommitError::with_backup(
            UpdateErrorCode::CommitUncertain,
            "injected post-commit verification failure",
            backup_path,
        ));
    }

    let verify_ok = verify_persisted_file(
        params.primary_path,
        params.endpoint,
        params.raw_host,
        params.action,
        params.old_key,
        params.new_key,
        params.saved_keys,
    );
    if let Err(reason) = verify_ok {
        return Err(CommitError::with_backup(
            UpdateErrorCode::CommitUncertain,
            format!("post-commit verification failed: {reason}"),
            backup_path,
        ));
    }

    Ok(CommitSuccess {
        outcome: UpdateOutcome::Applied,
        backup_path,
    })
}

fn verify_persisted_file(
    primary_path: &Path,
    endpoint: &Endpoint,
    raw_host: &str,
    action: HostKeyAction,
    old_key: &PublicKey,
    new_key: &PublicKey,
    saved_keys: &[SavedHostKey],
) -> Result<(), String> {
    let bytes = read_known_hosts_file(primary_path)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "file missing after commit".to_string())?;
    let parsed = parse_for_endpoint(&bytes, endpoint, raw_host).map_err(|e| e.to_string())?;
    let normal: Vec<&records::MatchedRecord> = parsed
        .matched
        .iter()
        .filter(|m| m.marker == RecordMarker::None)
        .collect();

    if !normal
        .iter()
        .any(|m| m.key.key_data() == new_key.key_data())
    {
        return Err("new key not found in committed file".into());
    }
    if action == HostKeyAction::Replace {
        if normal
            .iter()
            .any(|m| m.key.key_data() == old_key.key_data())
        {
            return Err("old key still present in committed file".into());
        }
        for saved in saved_keys {
            if saved.public_key().key_data() == old_key.key_data() {
                continue;
            }
            if !normal
                .iter()
                .any(|m| m.key.key_data() == saved.public_key().key_data())
            {
                return Err("another saved key type is missing after commit".into());
            }
        }
    }
    Ok(())
}

/// Outcome of a lock-coordinated first-use `learn` (Section 6.2).
pub(crate) enum LearnOutcome {
    /// Key was recorded (or another task already recorded the exact same key).
    Recorded,
    /// Another task recorded a *different* key for this endpoint before we could learn.
    Changed(Box<Verdict>),
    /// Could not verify under lock (unreadable, lock timeout, etc.) — must refuse!
    Refused(String),
    /// Confirmed unknown under lock, but writing to disk failed (e.g. read-only permissions).
    /// Caller may continue TOFU connection with a warning, matching prior policy.
    WriteFailed(String),
}

/// Acquires the sidecar lock, re-checks `known_hosts`, and only appends the
/// new key if the host is still genuinely `Unknown`.
pub(crate) fn learn_under_lock(
    files: &[PathBuf],
    legacy_path: Option<&Path>,
    host: &str,
    port: u16,
    key: &PublicKey,
) -> LearnOutcome {
    let Some(primary) = files.first() else {
        return LearnOutcome::Refused("no home directory for known_hosts".into());
    };

    let _lock = match SidecarLock::acquire(primary, LOCK_WAIT_TIMEOUT) {
        Ok(lock) => lock,
        Err(e) if e.code == UpdateErrorCode::Busy => {
            return LearnOutcome::Refused(e.message);
        }
        Err(e) => {
            // Cannot open/create lock file (e.g. read-only ~/.ssh). Re-check read-only
            // before deciding whether to allow TOFU with warning.
            match known_hosts::check_in_with_legacy(files, legacy_path, host, port, key) {
                Verdict::Known => return LearnOutcome::Recorded,
                Verdict::Unknown => return LearnOutcome::WriteFailed(e.message),
                other @ Verdict::Changed { .. } => return LearnOutcome::Changed(Box::new(other)),
                Verdict::Revoked { .. }
                | Verdict::CertAuthorityOnly { .. }
                | Verdict::Unreadable(..) => {
                    return LearnOutcome::Refused(e.message);
                }
            }
        }
    };

    // Re-check under the lock!
    match known_hosts::check_in_with_legacy(files, legacy_path, host, port, key) {
        Verdict::Known => return LearnOutcome::Recorded,
        Verdict::Unknown => {}
        other @ Verdict::Changed { .. } => return LearnOutcome::Changed(Box::new(other)),
        Verdict::Revoked { file } => {
            return LearnOutcome::Refused(format!(
                "Host key of {host} is revoked in {}",
                file.display()
            ));
        }
        Verdict::CertAuthorityOnly { file } => {
            return LearnOutcome::Refused(format!(
                "Host {host} has only @cert-authority records in {}",
                file.display()
            ));
        }
        Verdict::Unreadable(file, msg) => {
            return LearnOutcome::Refused(format!(
                "Host key of {host} could not be checked: {} is unreadable ({msg})",
                file.display()
            ));
        }
    }

    let (endpoint, _) = match records::parse_endpoint(host, port) {
        Ok(pair) => pair,
        Err(e) => return LearnOutcome::Refused(e.to_string()),
    };

    if !is_safe_edit_target(primary) {
        return LearnOutcome::WriteFailed(format!(
            "{} is not a safe regular file to update",
            primary.display()
        ));
    }

    let existing = match read_known_hosts_file(primary) {
        Ok(bytes) => bytes,
        Err(e) => return LearnOutcome::Refused(e.to_string()),
    };
    let existed = existing.is_some();
    let mut raw = existing.unwrap_or_default();

    let Ok(openssh) = key.to_openssh() else {
        return LearnOutcome::WriteFailed("could not serialize public key".into());
    };
    let host_field = records::format_host_field(&endpoint);
    if !raw.is_empty() && !raw.ends_with(b"\n") {
        raw.push(b'\n');
    }
    raw.extend_from_slice(format!("{host_field} {openssh}\n").as_bytes());

    let Some(parent) = primary.parent() else {
        return LearnOutcome::WriteFailed("known_hosts has no parent directory".into());
    };
    let mut tmp = match NamedTempFile::new_in(parent) {
        Ok(t) => t,
        Err(e) => return LearnOutcome::WriteFailed(e.to_string()),
    };
    let _ = set_private_file_perms(tmp.as_file());
    if let Err(e) = tmp
        .write_all(&raw)
        .and_then(|()| tmp.flush())
        .and_then(|()| tmp.as_file().sync_all())
    {
        return LearnOutcome::WriteFailed(e.to_string());
    }
    let persist_res = if existed {
        tmp.persist(primary)
    } else {
        tmp.persist_noclobber(primary)
    };
    if let Err(e) = persist_res {
        return LearnOutcome::WriteFailed(e.error.to_string());
    }
    sync_parent_dir(parent);
    LearnOutcome::Recorded
}

pub(crate) fn default_lock_timeout() -> Duration {
    LOCK_WAIT_TIMEOUT
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ssh::host_key_change::HostKeyReason;
    use crate::ssh::known_hosts::records::{evaluate_file, FileEval, KnownHostsFileKind};
    use russh::keys::{Algorithm, PrivateKey};

    fn ed25519() -> PublicKey {
        let mut rng = russh::keys::key::safe_rng();
        PrivateKey::random(&mut rng, Algorithm::Ed25519)
            .expect("ed25519")
            .public_key()
            .clone()
    }

    fn setup_change(
        primary: &Path,
        host: &str,
        port: u16,
        old_key: &PublicKey,
        new_key: &PublicKey,
    ) -> (Endpoint, String, Vec<SavedHostKey>, KnownHostsSnapshot) {
        let (ep, raw_host) = records::parse_endpoint(host, port).unwrap();
        let bytes = read_known_hosts_file(primary).unwrap().unwrap();
        let parsed = parse_for_endpoint(&bytes, &ep, &raw_host).unwrap();
        let snap = KnownHostsSnapshot {
            primary: parsed.snapshot(&bytes, true),
            legacy: None,
        };
        let FileEval::Changed { saved_keys, .. } =
            evaluate_file(&parsed, new_key, KnownHostsFileKind::Primary, true)
        else {
            panic!("expected Changed");
        };
        assert_eq!(saved_keys[0].public_key().key_data(), old_key.key_data());
        (ep, raw_host, saved_keys, snap)
    }

    #[test]
    fn commit_replaces_key_creates_backup_and_preserves_concurrent_other_host() {
        let dir = tempfile::tempdir().unwrap();
        let primary = dir.path().join("known_hosts");
        let a = ed25519();
        let b = ed25519();
        let other = ed25519();
        let orig = format!("vm-a {}\n", a.to_openssh().unwrap());
        fs::write(&primary, &orig).unwrap();

        let (ep, raw_host, saved_keys, snap) = setup_change(&primary, "vm-a", 22, &a, &b);

        // External edit adds another host while user is verifying vm-a.
        let with_other = format!("{orig}vm-other {}\n", other.to_openssh().unwrap());
        fs::write(&primary, &with_other).unwrap();

        let res = commit_host_key_update(
            CommitParams {
                primary_path: &primary,
                legacy_path: None,
                endpoint: &ep,
                raw_host: &raw_host,
                action: HostKeyAction::Replace,
                old_key: &a,
                new_key: &b,
                saved_keys: &saved_keys,
                expected_snapshot: &snap,
                lock_timeout: Duration::from_secs(1),
                fault: None,
            },
            || Ok(()),
        )
        .unwrap();

        assert_eq!(res.outcome, UpdateOutcome::Applied);
        let bak = res.backup_path.expect("backup created");
        assert_eq!(fs::read_to_string(&bak).unwrap(), with_other);

        let updated = fs::read_to_string(&primary).unwrap();
        assert!(updated.contains(&format!("vm-a {}", b.to_openssh().unwrap())));
        assert!(updated.contains(&format!("vm-other {}", other.to_openssh().unwrap())));
        assert!(!updated.contains(&a.to_openssh().unwrap()));
    }

    #[test]
    fn commit_detects_already_applied_and_stale_and_faults() {
        let dir = tempfile::tempdir().unwrap();
        let primary = dir.path().join("known_hosts");
        let a = ed25519();
        let b = ed25519();
        let c = ed25519();
        fs::write(&primary, format!("vm-a {}\n", a.to_openssh().unwrap())).unwrap();

        let (ep, raw_host, saved_keys, snap) = setup_change(&primary, "vm-a", 22, &a, &b);

        // Fault: backup fail -> original intact.
        let err = commit_host_key_update(
            CommitParams {
                primary_path: &primary,
                legacy_path: None,
                endpoint: &ep,
                raw_host: &raw_host,
                action: HostKeyAction::Replace,
                old_key: &a,
                new_key: &b,
                saved_keys: &saved_keys,
                expected_snapshot: &snap,
                lock_timeout: Duration::from_secs(1),
                fault: Some(EditFault::Backup),
            },
            || Ok(()),
        )
        .unwrap_err();
        assert_eq!(err.code, UpdateErrorCode::BackupFailed);
        assert!(fs::read_to_string(&primary)
            .unwrap()
            .contains(&a.to_openssh().unwrap()));

        // Fault: post-verify fail -> CommitUncertain with backup path.
        let err = commit_host_key_update(
            CommitParams {
                primary_path: &primary,
                legacy_path: None,
                endpoint: &ep,
                raw_host: &raw_host,
                action: HostKeyAction::Replace,
                old_key: &a,
                new_key: &b,
                saved_keys: &saved_keys,
                expected_snapshot: &snap,
                lock_timeout: Duration::from_secs(1),
                fault: Some(EditFault::PostVerify),
            },
            || Ok(()),
        )
        .unwrap_err();
        assert_eq!(err.code, UpdateErrorCode::CommitUncertain);
        assert!(err.backup_path.is_some());

        // Now primary already has B -> AlreadyApplied.
        let res = commit_host_key_update(
            CommitParams {
                primary_path: &primary,
                legacy_path: None,
                endpoint: &ep,
                raw_host: &raw_host,
                action: HostKeyAction::Replace,
                old_key: &a,
                new_key: &b,
                saved_keys: &saved_keys,
                expected_snapshot: &snap,
                lock_timeout: Duration::from_secs(1),
                fault: None,
            },
            || Ok(()),
        )
        .unwrap();
        assert_eq!(res.outcome, UpdateOutcome::AlreadyApplied);

        // Replace primary with C -> Stale.
        fs::write(&primary, format!("vm-a {}\n", c.to_openssh().unwrap())).unwrap();
        let err = commit_host_key_update(
            CommitParams {
                primary_path: &primary,
                legacy_path: None,
                endpoint: &ep,
                raw_host: &raw_host,
                action: HostKeyAction::Replace,
                old_key: &a,
                new_key: &b,
                saved_keys: &saved_keys,
                expected_snapshot: &snap,
                lock_timeout: Duration::from_secs(1),
                fault: None,
            },
            || Ok(()),
        )
        .unwrap_err();
        assert_eq!(err.code, UpdateErrorCode::Stale);

        // Delete primary -> Stale.
        fs::remove_file(&primary).unwrap();
        let err = commit_host_key_update(
            CommitParams {
                primary_path: &primary,
                legacy_path: None,
                endpoint: &ep,
                raw_host: &raw_host,
                action: HostKeyAction::Replace,
                old_key: &a,
                new_key: &b,
                saved_keys: &saved_keys,
                expected_snapshot: &snap,
                lock_timeout: Duration::from_secs(1),
                fault: None,
            },
            || Ok(()),
        )
        .unwrap_err();
        assert_eq!(err.code, UpdateErrorCode::Stale);
        let _ = HostKeyReason::Stale;
    }

    #[test]
    fn lock_timeout_returns_busy() {
        let dir = tempfile::tempdir().unwrap();
        let primary = dir.path().join("known_hosts");
        let a = ed25519();
        let b = ed25519();
        fs::write(&primary, format!("vm-a {}\n", a.to_openssh().unwrap())).unwrap();
        let (ep, raw_host, saved_keys, snap) = setup_change(&primary, "vm-a", 22, &a, &b);

        let _held = SidecarLock::acquire(&primary, Duration::from_secs(1)).unwrap();
        let err = commit_host_key_update(
            CommitParams {
                primary_path: &primary,
                legacy_path: None,
                endpoint: &ep,
                raw_host: &raw_host,
                action: HostKeyAction::Replace,
                old_key: &a,
                new_key: &b,
                saved_keys: &saved_keys,
                expected_snapshot: &snap,
                lock_timeout: Duration::from_millis(60),
                fault: None,
            },
            || Ok(()),
        )
        .unwrap_err();
        assert_eq!(err.code, UpdateErrorCode::Busy);
    }
}
