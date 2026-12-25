//! SFTP file manager operations.
//!
//! Provides [`SftpManager`] — a persistent background task that owns an SSH+SFTP
//! session and processes [`SftpCommand`] messages sent from the UI thread.
//!
//! All operations are non-blocking from the UI perspective.
//! Progress is reported via [`CoreEvent::FileTransferProgress`].

use std::collections::{BTreeMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::Context;
use futures_util::stream::{self, FuturesUnordered};
use futures_util::StreamExt;
use russh_sftp::client::error::Error as SftpError;
use russh_sftp::client::rawsession::Limits;
use russh_sftp::client::{RawSftpSession, SftpSession};
use russh_sftp::protocol::{FileAttributes, FileType, OpenFlags, Packet, StatusCode};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeekExt, AsyncWriteExt, SeekFrom};
use tokio::sync::{mpsc, oneshot, watch, Notify};
use tokio::time;

use crate::config::app_config::SftpConfig;
use crate::event::{CoreEvent, TransferId};
use crate::ssh::client::Host;
use crate::ssh::password::Prompter;
use crate::ssh::session::{Passwords, SshSession};

/// How long the SFTP channel and subsystem may take once logged in.
const OPEN_TIMEOUT: Duration = Duration::from_secs(30);
/// Keep requests conservative when the server cannot advertise its limits.
const COMPATIBLE_READ_BYTES: u32 = 64 * 1024;
const COMPATIBLE_WRITE_BYTES: u32 = 64 * 1024;
/// The shortest gap between two progress ticks. A block is at most 64 KiB, so a fast
/// link would otherwise send hundreds of ticks a second, which the frontends can only
/// queue up: the GUI's bar fell behind the byte count and the transfer ended before it
/// caught up.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
/// Upper bound for loading and saving a file in the inline text editor (1 MiB).
pub const MAX_EDIT_FILE_BYTES: usize = 1024 * 1024;
/// Maximum bytes read for quick file preview (512 KiB).
pub const MAX_PREVIEW_FILE_BYTES: usize = 512 * 1024;
const POSIX_RENAME: &str = "posix-rename@openssh.com";
/// Sample size (head + tail) hashed to verify `.filepart` matches the local file
/// before resuming an interrupted upload.
const RESUME_VERIFY_SAMPLE_BYTES: u64 = 64 * 1024;
/// Close the auxiliary parallel/save SFTP channel after this much idle time so it
/// does not hold a remote `MaxSessions` slot indefinitely.
const TRANSFER_CHANNEL_IDLE_TIMEOUT: Duration = Duration::from_secs(60);
/// After the main SFTP SSH session has been alive this long, its TCP congestion /
/// send window may have degraded (e.g. after sleep, route change, or gateway QoS).
/// Large transfers (>= `FRESH_TRANSFER_MIN_BYTES`) will open a fresh dedicated
/// SSH/TCP session for the auxiliary transfer channel and release it after idle.
const STALE_SSH_SESSION_AGE: Duration = Duration::from_secs(10 * 60);
/// Minimum transfer size (1 MiB) before spinning up a fresh dedicated SSH/TCP
/// connection on a long-lived SFTP session.
const FRESH_TRANSFER_MIN_BYTES: u64 = 1024 * 1024;
/// Emit a `warn` diagnostic log when a large (>= 1 MiB) parallel transfer finishes
/// slower than this throughput so slow transfers are visible under default logging.
const SLOW_TRANSFER_WARN_MIB_PER_SEC: f64 = 5.0;
static EDIT_FILE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// Version fingerprint of an editable text file at load time, used for optimistic
/// conflict detection on save.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EditableFileVersion {
    pub size: u64,
    pub mtime: Option<i64>,
    /// Lowercase hex SHA-256 of the file's UTF-8 bytes.
    pub digest: String,
}

/// Result of reading a text file for inline editing: UTF-8 content plus its version
/// fingerprint for conflict detection when saving back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EditableTextFile {
    pub content: String,
    pub version: EditableFileVersion,
}

/// Error returned when saving an inline-edited text file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WriteTextError {
    /// The file changed on disk/remote since it was loaded; the caller should prompt
    /// the user to reload or force-overwrite.
    Conflict,
    /// Any other I/O, permission, size-limit, or protocol error.
    Other(String),
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

fn now_unix_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|d| i64::try_from(d.as_secs()).ok())
        .unwrap_or(0)
}

fn version_meta_changed(expected: &EditableFileVersion, size: u64, mtime: Option<i64>) -> bool {
    size != expected.size || mtime != expected.mtime
}

fn needs_digest_verification(expected: &EditableFileVersion, mtime: Option<i64>) -> bool {
    mtime.is_none() || expected.mtime.is_none() || mtime == Some(now_unix_secs())
}

// ---------------------------------------------------------------------------
// FileEntry — represents one file or directory in a panel listing
// ---------------------------------------------------------------------------

/// Metadata for a single file or directory in a file panel.
#[derive(Debug, Clone)]
pub struct FileEntry {
    /// Base file name (not the full path).
    pub name: String,
    /// Absolute path string (used as the stable identifier for marked sets).
    pub path: String,
    /// File size in bytes (`0` for directories).
    pub size: u64,
    /// `true` when this entry is a directory.
    pub is_dir: bool,
    /// Last modification time, in seconds since the Unix epoch, when known.
    pub modified: Option<i64>,
}

impl FileEntry {
    /// The synthetic `..` entry pointing at `parent`.
    fn parent(parent: &str) -> Self {
        Self {
            name: "..".to_string(),
            path: parent.to_string(),
            size: 0,
            is_dir: true,
            modified: None,
        }
    }
}

/// Seconds since the Unix epoch for a file time, or `None` if it is unavailable.
fn unix_secs(time: std::io::Result<std::time::SystemTime>) -> Option<i64> {
    let time = time.ok()?;
    match time.duration_since(std::time::UNIX_EPOCH) {
        Ok(d) => i64::try_from(d.as_secs()).ok(),
        Err(e) => i64::try_from(e.duration().as_secs()).ok().map(|s| -s),
    }
}

// ---------------------------------------------------------------------------
// SftpCommand — sent from UI thread → SftpManager background task
// ---------------------------------------------------------------------------

/// Commands processed by the [`SftpManager`] background task.
pub enum SftpCommand {
    /// List the entries in a remote directory.
    ListDir(String),
    /// Download a remote file, or a remote folder with everything in it, to a local
    /// path. An existing folder is merged into and an existing file replaced; new
    /// files and folders get the source's permission bits. Inside a folder, symlinks,
    /// special files and names this system cannot create are skipped; the transfer
    /// goes on past them and past failed files, and its [`CoreEvent::SftpOpDone`]
    /// error counts them. [`SftpManager::cancel`] stops it.
    Download {
        remote: String,
        local: String,
        transfer_id: TransferId,
    },
    /// Upload a local file or folder to a remote path, by the rules of `Download`.
    Upload {
        local: String,
        remote: String,
        transfer_id: TransferId,
    },
    /// Delete a remote file (falls back to removing an empty directory).
    Delete(String),
    /// Create a remote directory.
    MkDir(String),
    /// Rename / move a remote path.
    Rename { from: String, to: String },
    /// Read up to `MAX_PREVIEW_FILE_BYTES` of a remote file for preview.
    ReadPreview(String),
    /// Read a full UTF-8 text file (up to `MAX_EDIT_FILE_BYTES`) for inline editing,
    /// along with its version fingerprint for optimistic conflict detection.
    ReadText {
        path: String,
        reply: oneshot::Sender<Result<EditableTextFile, String>>,
    },
    /// Overwrite a remote UTF-8 text file from inline editing, preserving existing mode.
    /// When `expected_version` is `Some`, fails with [`WriteTextError::Conflict`] if the
    /// remote file changed since it was loaded.
    WriteText {
        path: String,
        content: String,
        expected_version: Option<EditableFileVersion>,
        reply: oneshot::Sender<Result<(), WriteTextError>>,
    },
    /// Check which of the given remote paths currently exist on the server.
    /// Handled on the browse channel so it never blocks behind an active transfer.
    CheckExisting {
        paths: Vec<String>,
        reply: oneshot::Sender<Result<Vec<String>, String>>,
    },
    /// Shut down the task gracefully.
    Disconnect,
}

/// A command and the cancel count it was sent under (see [`SftpManager::cancel`]).
type Queued = (u64, SftpCommand);
type ExistingPathsRequest = (Vec<String>, oneshot::Sender<Result<Vec<String>, String>>);

// ---------------------------------------------------------------------------
// SftpManager — handle held by App to communicate with the background task
// ---------------------------------------------------------------------------

/// Manages a persistent SSH+SFTP background task.
///
/// Use [`SftpManager::connect`] to create, [`SftpManager::send`] to enqueue
/// commands, and [`SftpManager::disconnect`] for a clean shutdown.
#[derive(Debug)]
pub struct SftpManager {
    cmd_tx: mpsc::Sender<Queued>,
    list_tx: watch::Sender<Option<String>>,
    stat_tx: mpsc::Sender<ExistingPathsRequest>,
    /// Shared with the task rather than queued: the transfer to stop holds the queue
    /// until it ends.
    cancels: Arc<Cancels>,
}

impl SftpManager {
    /// Connects to `host` via SSH + SFTP subsystem and spawns the background task.
    /// A login the keys do not get into asks for the password through `prompter`.
    ///
    /// On success sends [`CoreEvent::SftpConnected`] through `event_tx`.
    ///
    /// # Errors
    /// Returns an error if the SSH connection fails before the task is spawned,
    /// including a cancelled password prompt.
    pub async fn connect(
        host: &Host,
        event_tx: mpsc::Sender<CoreEvent>,
        prompter: Prompter,
    ) -> anyhow::Result<Self> {
        Self::connect_with_settings(host, event_tx, prompter, SftpConfig::default()).await
    }

    /// Opens a session with the application's configured download parameters.
    pub async fn connect_with_settings(
        host: &Host,
        event_tx: mpsc::Sender<CoreEvent>,
        mut prompter: Prompter,
        settings: SftpConfig,
    ) -> anyhow::Result<Self> {
        let session = SshSession::connect_with(host, Passwords::Ask(&mut prompter))
            .await
            .context("SFTP SSH connect")?;
        let connected_at = time::Instant::now();
        // The login is bounded step by step; the channel must not hang either.
        let sftp = time::timeout(OPEN_TIMEOUT, async {
            let stream = session
                .open_sftp_channel()
                .await
                .context("open SFTP channel")?;
            russh_sftp::client::SftpSession::new(stream)
                .await
                .context("create SFTP session")
        })
        .await
        .map_err(|_| {
            anyhow::anyhow!(
                "SFTP_UNSUPPORTED: subsystem did not respond within {}s; this device may provide SSH shell access without SFTP",
                OPEN_TIMEOUT.as_secs()
            )
        })?
        .map_err(|error| anyhow::anyhow!("SFTP_UNSUPPORTED: {error:#}"))?;

        Ok(Self::start(
            Some(session),
            Some(host.clone()),
            Some(connected_at),
            sftp,
            event_tx,
            host.name.clone(),
            settings,
        ))
    }

    fn start(
        ssh: Option<SshSession>,
        host: Option<Host>,
        connected_at: Option<time::Instant>,
        sftp: SftpSession,
        event_tx: mpsc::Sender<CoreEvent>,
        host_name: String,
        settings: SftpConfig,
    ) -> Self {
        let (cmd_tx, cmd_rx) = mpsc::channel::<Queued>(64);
        let (list_tx, list_rx) = watch::channel(None);
        let (stat_tx, stat_rx) = mpsc::channel(16);
        let cancels = Arc::new(Cancels::default());

        // `session` and `sftp` are owned by this async block.  If the task
        // panics, Rust's unwind machinery calls their Drop impls before the
        // panic propagates to tokio — the TCP connection is therefore always
        // released even in the panic path.  No explicit catch_unwind needed.
        let task_cancels = Arc::clone(&cancels);
        tokio::spawn(async move {
            let _ = event_tx
                .send(CoreEvent::SftpConnected {
                    host_name: host_name.clone(),
                })
                .await;
            let sftp = Arc::new(sftp);
            let browse_session = Arc::clone(&sftp);
            let browse_events = event_tx.clone();
            let listings = tokio::spawn(async move {
                sftp_list_loop(&browse_session, list_rx, stat_rx, &browse_events).await;
            });
            let options = TransferOptions {
                ssh: ssh.as_ref(),
                host: host.as_ref(),
                connected_at,
                settings,
            };
            sftp_task_loop(&sftp, cmd_rx, &event_tx, &task_cancels, options).await;
            listings.abort();
            let _ = listings.await;
            tracing::info!("SFTP task for '{}' exited", host_name);
        });

        Self {
            cmd_tx,
            list_tx,
            stat_tx,
            cancels,
        }
    }

    /// Enqueues a command (fire-and-forget). Silently drops if the task exited.
    pub fn send(&self, cmd: SftpCommand) {
        match cmd {
            SftpCommand::ListDir(path) => {
                let _ = self.list_tx.send(Some(path));
            }
            SftpCommand::CheckExisting { paths, reply } => {
                let _ = self.stat_tx.try_send((paths, reply));
            }
            cmd => {
                let _ = self.cmd_tx.try_send((self.cancels.count(), cmd));
            }
        }
    }

    /// Enqueues a command, reporting back if the SFTP task is closed or its queue is full.
    pub fn try_send(&self, cmd: SftpCommand) -> Result<(), &'static str> {
        match cmd {
            SftpCommand::ListDir(path) => self
                .list_tx
                .send(Some(path))
                .map_err(|_| "SFTP session is closed"),
            SftpCommand::CheckExisting { paths, reply } => self
                .stat_tx
                .try_send((paths, reply))
                .map_err(|err| match err {
                    mpsc::error::TrySendError::Full(_) => "SFTP browse queue is busy",
                    mpsc::error::TrySendError::Closed(_) => "SFTP session is closed",
                }),
            cmd => self
                .cmd_tx
                .try_send((self.cancels.count(), cmd))
                .map_err(|err| match err {
                    mpsc::error::TrySendError::Full(_) => "SFTP command queue is busy",
                    mpsc::error::TrySendError::Closed(_) => "SFTP session is closed",
                }),
        }
    }

    /// Cancels every transfer sent so far. The running one stops at its next step and
    /// removes the file it was part way through; files it finished stay. Queued ones
    /// stop before they start. Each still ends with its [`CoreEvent::SftpOpDone`],
    /// whose error says it was cancelled.
    pub fn cancel(&self) {
        self.cancels.bump();
    }

    /// Cancels a single transfer by its [`TransferId`] without affecting other queued
    /// transfers in this session.
    pub fn cancel_transfer(&self, transfer_id: TransferId) {
        self.cancels.cancel_id(transfer_id);
    }

    /// Pauses a single transfer at its next chunk/file boundary.
    pub fn pause_transfer(&self, transfer_id: TransferId) {
        self.cancels.pause_id(transfer_id);
    }

    /// Resumes a previously paused transfer from its current offset.
    pub fn resume_transfer(&self, transfer_id: TransferId) {
        self.cancels.resume_id(transfer_id);
    }

    /// Cancels the transfers, sends [`SftpCommand::Disconnect`] and drops the sender.
    pub fn disconnect(self) {
        self.send(SftpCommand::Disconnect);
    }
}

impl Drop for SftpManager {
    // Nothing can follow a transfer's progress once its manager is gone.
    fn drop(&mut self) {
        self.cancel();
    }
}

// ---------------------------------------------------------------------------
// Background task loop
// ---------------------------------------------------------------------------

async fn sftp_list_loop(
    sftp: &SftpSession,
    mut requests: watch::Receiver<Option<String>>,
    mut stat_rx: mpsc::Receiver<ExistingPathsRequest>,
    event_tx: &mpsc::Sender<CoreEvent>,
) {
    loop {
        tokio::select! {
            changed = requests.changed() => {
                if changed.is_err() {
                    break;
                }
                let Some(path) = requests.borrow_and_update().clone() else {
                    continue;
                };
                let result = do_list_dir(sftp, &path).await;
                // Keep one directory read in flight. A newer navigation supersedes its result.
                if !matches!(requests.has_changed(), Ok(false)) {
                    continue;
                }
                let event = match result {
                    Ok(entries) => CoreEvent::FileDirListed { path, entries },
                    Err(err) => CoreEvent::SftpDirListFailed {
                        reason: format!("ListDir failed: {err:#}"),
                    },
                };
                if event_tx.send(event).await.is_err() {
                    break;
                }
            }
            req = stat_rx.recv() => {
                let Some((paths, reply)) = req else {
                    break;
                };
                let result = do_check_existing(sftp, paths).await;
                let _ = reply.send(result);
            }
        }
    }
}

async fn do_check_existing(sftp: &SftpSession, paths: Vec<String>) -> Result<Vec<String>, String> {
    let mut existing = Vec::new();
    for path in paths {
        match sftp.try_exists(&path).await {
            Ok(true) => existing.push(path),
            Ok(false) => {}
            Err(err) => return Err(format!("Failed to check '{path}': {err}")),
        }
    }
    Ok(existing)
}

async fn sftp_task_loop(
    sftp: &SftpSession,
    mut cmd_rx: mpsc::Receiver<Queued>,
    event_tx: &mpsc::Sender<CoreEvent>,
    cancels: &Cancels,
    transfer_options: TransferOptions<'_>,
) {
    // Reuse one auxiliary RawSftpSession across transfers and atomic inline saves,
    // releasing it automatically after `TRANSFER_CHANNEL_IDLE_TIMEOUT` of inactivity
    // so it neither exhausts `MaxSessions` nor stays open indefinitely.
    let mut transfer_channel = TransferChannelCache::default();
    loop {
        let next = match transfer_channel.idle_deadline() {
            Some(deadline) => {
                tokio::select! {
                    item = cmd_rx.recv() => item,
                    () = time::sleep_until(deadline) => {
                        tracing::debug!(
                            idle_secs = TRANSFER_CHANNEL_IDLE_TIMEOUT.as_secs(),
                            "Closing idle auxiliary SFTP channel"
                        );
                        transfer_channel.invalidate();
                        continue;
                    }
                }
            }
            None => cmd_rx.recv().await,
        };
        let Some((sent, cmd)) = next else {
            break;
        };
        match cmd {
            SftpCommand::ListDir(_) => unreachable!("list requests use the browsing task"),

            SftpCommand::Download {
                remote,
                local,
                transfer_id,
            } => {
                let cancel = Cancel {
                    cancels,
                    sent,
                    transfer_id: Some(transfer_id),
                };
                let result = do_download(
                    sftp,
                    &remote,
                    &local,
                    transfer_id,
                    event_tx,
                    &cancel,
                    transfer_options,
                    &mut transfer_channel,
                )
                .await
                .map_err(|e| format!("{e:#}"));
                cancels.finish_transfer(transfer_id);
                let _ = event_tx.send(CoreEvent::SftpOpDone { result }).await;
            }

            SftpCommand::Upload {
                local,
                remote,
                transfer_id,
            } => {
                let cancel = Cancel {
                    cancels,
                    sent,
                    transfer_id: Some(transfer_id),
                };
                let result = do_upload(
                    &local,
                    sftp,
                    &remote,
                    transfer_id,
                    event_tx,
                    &cancel,
                    transfer_options,
                    &mut transfer_channel,
                )
                .await
                .map_err(|e| format!("{e:#}"));
                cancels.finish_transfer(transfer_id);
                let _ = event_tx.send(CoreEvent::SftpOpDone { result }).await;
            }

            SftpCommand::Delete(path) => {
                // Try remove_file first; on failure try remove_dir (empty dirs only).
                let result = match sftp.remove_file(&path).await {
                    Ok(()) => Ok(()),
                    Err(_) => sftp.remove_dir(&path).await.map_err(|e| e.to_string()),
                };
                let _ = event_tx.send(CoreEvent::SftpOpDone { result }).await;
            }

            SftpCommand::MkDir(path) => {
                let result = sftp.create_dir(&path).await.map_err(|e| e.to_string());
                let _ = event_tx.send(CoreEvent::SftpOpDone { result }).await;
            }

            SftpCommand::Rename { from, to } => {
                let result = sftp.rename(&from, &to).await.map_err(|e| e.to_string());
                let _ = event_tx.send(CoreEvent::SftpOpDone { result }).await;
            }

            SftpCommand::ReadPreview(path) => {
                if let Ok(content) = do_read_preview(sftp, &path).await {
                    let _ = event_tx
                        .send(CoreEvent::FilePreviewReady { path, content })
                        .await;
                }
            }

            SftpCommand::ReadText { path, reply } => {
                let result = do_read_text(sftp, &path)
                    .await
                    .map_err(|e| format!("{e:#}"));
                let _ = reply.send(result);
            }

            SftpCommand::WriteText {
                path,
                content,
                expected_version,
                reply,
            } => {
                let result = do_write_text(
                    sftp,
                    transfer_options,
                    &mut transfer_channel,
                    &path,
                    &content,
                    expected_version.as_ref(),
                )
                .await;
                let _ = reply.send(result);
            }

            SftpCommand::CheckExisting { paths, reply } => {
                let result = do_check_existing(sftp, paths).await;
                let _ = reply.send(result);
            }

            SftpCommand::Disconnect => break,
        }
    }
}

// ---------------------------------------------------------------------------
// SFTP helpers
// ---------------------------------------------------------------------------

async fn do_list_dir(
    sftp: &russh_sftp::client::SftpSession,
    path: &str,
) -> anyhow::Result<Vec<FileEntry>> {
    let read_dir = sftp
        .read_dir(path)
        .await
        .with_context(|| format!("read remote dir '{path}'"))?;

    let mut entries: Vec<FileEntry> = Vec::new();

    // ".." parent entry (omit at root "/")
    if let Some(parent) = std::path::Path::new(path).parent() {
        let parent_str = parent.to_string_lossy();
        let parent_str = if parent_str.is_empty() {
            "/"
        } else {
            &parent_str
        };
        entries.push(FileEntry::parent(parent_str));
    }

    for entry in read_dir {
        let name = entry.file_name();
        let ft = entry.file_type();
        let meta = entry.metadata();

        let full_path = join_remote(path, &name);

        entries.push(FileEntry {
            name,
            path: full_path,
            size: meta.size.unwrap_or(0),
            is_dir: ft.is_dir(),
            modified: meta.mtime.map(i64::from),
        });
    }

    // Sort: ".." first, then dirs, then files — all alphabetically.
    entries.sort_by(|a, b| {
        if a.name == ".." {
            return std::cmp::Ordering::Less;
        }
        if b.name == ".." {
            return std::cmp::Ordering::Greater;
        }
        match (a.is_dir, b.is_dir) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
        }
    });

    Ok(entries)
}

/// `name` joined onto the remote directory `dir`.
fn join_remote(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

/// Whether a name the server gave can be created locally as itself: one plain path
/// component, so it neither climbs out of the destination nor, as Windows' `C:x` does,
/// replaces it.
fn is_safe_name(name: &str) -> bool {
    let mut parts = Path::new(name).components();
    let single = matches!(
        (parts.next(), parts.next()),
        (Some(std::path::Component::Normal(part)), None) if part == name
    );
    single && !name.contains('\0') && (!cfg!(windows) || is_windows_name(name))
}

/// Windows' own rules: no `:` (drives, alternate streams) or other reserved character,
/// no trailing dot or space (Win32 drops them, so `a.` would overwrite `a`), and no
/// device name, with or without an extension (`aux.c` opens the AUX device).
fn is_windows_name(name: &str) -> bool {
    if name.chars().any(|c| c < ' ' || "<>:\"/\\|?*".contains(c)) || name.ends_with(['.', ' ']) {
        return false;
    }
    let stem = name.split('.').next().unwrap_or(name).trim_end_matches(' ');
    let upper = stem.to_ascii_uppercase();
    let device = match upper.get(..3) {
        Some("CON" | "PRN" | "AUX" | "NUL") => upper.len() == 3,
        Some("COM" | "LPT") => {
            let port = &upper[3..];
            port.chars().count() == 1 && "0123456789\u{b9}\u{b2}\u{b3}".contains(port)
        }
        _ => false,
    };
    !device
}

/// `name` from the server joined onto the local folder `dir`, unless it would be
/// anything but a direct child of `dir`.
fn join_local(dir: &Path, name: &str) -> Option<PathBuf> {
    let path = dir.join(name);
    (is_safe_name(name) && path.parent() == Some(dir)).then_some(path)
}

/// Rejects a download whose own name, as the server lists it or as it ends `local`,
/// could not be created here as itself: the frontends build `local` from that name, and
/// on Windows `a\b` would turn into a folder and a file.
fn check_download_name(remote: &str, local: &str) -> anyhow::Result<()> {
    let local_name = Path::new(local).file_name().and_then(|n| n.to_str());
    for name in [remote.rsplit('/').next(), local_name] {
        let name = name.unwrap_or_default();
        if !is_safe_name(name) {
            anyhow::bail!("'{name}' is not a name that can be created here");
        }
    }
    Ok(())
}

/// Rejects a transfer whose local path climbs out with `..` or either path holds a
/// null byte.
fn check_paths(local: &str, remote: &str) -> anyhow::Result<()> {
    if Path::new(local)
        .components()
        .any(|c| c == std::path::Component::ParentDir)
    {
        anyhow::bail!("Local path contains '..': {local}");
    }
    if local.contains('\0') || remote.contains('\0') {
        anyhow::bail!("Path contains null bytes");
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Transfers
// ---------------------------------------------------------------------------

/// How deep a folder transfer goes: past any real tree, short of one a server makes
/// up to never end.
const MAX_DEPTH: usize = 64;

/// Per-session and per-transfer cancellation + pause state, paired with a wake-up
/// notifier for in-flight transfer loops.
#[derive(Debug, Default)]
struct Cancels {
    count: AtomicU64,
    cancelled_ids: Mutex<HashSet<TransferId>>,
    paused_ids: Mutex<HashSet<TransferId>>,
    changed: Notify,
}

impl Cancels {
    fn count(&self) -> u64 {
        self.count.load(Ordering::Relaxed)
    }

    fn bump(&self) {
        self.count.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut paused) = self.paused_ids.lock() {
            paused.clear();
        }
        self.changed.notify_waiters();
    }

    fn cancel_id(&self, id: TransferId) {
        if let Ok(mut set) = self.cancelled_ids.lock() {
            set.insert(id);
        }
        if let Ok(mut paused) = self.paused_ids.lock() {
            paused.remove(&id);
        }
        self.changed.notify_waiters();
    }

    fn pause_id(&self, id: TransferId) {
        if let Ok(mut paused) = self.paused_ids.lock() {
            paused.insert(id);
        }
        self.changed.notify_waiters();
    }

    fn resume_id(&self, id: TransferId) {
        if let Ok(mut paused) = self.paused_ids.lock() {
            paused.remove(&id);
        }
        self.changed.notify_waiters();
    }

    fn is_cancelled(&self, id: TransferId) -> bool {
        self.cancelled_ids
            .lock()
            .map(|set| set.contains(&id))
            .unwrap_or(false)
    }

    fn is_paused(&self, id: TransferId) -> bool {
        self.paused_ids
            .lock()
            .map(|set| set.contains(&id))
            .unwrap_or(false)
    }

    fn finish_transfer(&self, id: TransferId) {
        if let Ok(mut set) = self.cancelled_ids.lock() {
            set.remove(&id);
        }
        if let Ok(mut paused) = self.paused_ids.lock() {
            paused.remove(&id);
        }
    }
}

/// Whether the transfer at hand was cancelled or paused: checks both session-wide
/// cancel generation and per-transfer id state.
struct Cancel<'a> {
    cancels: &'a Cancels,
    sent: u64,
    transfer_id: Option<TransferId>,
}

impl Cancel<'_> {
    fn check(&self) -> anyhow::Result<()> {
        if self.cancels.count() != self.sent {
            return Err(Cancelled.into());
        }
        if let Some(id) = self.transfer_id {
            if self.cancels.is_cancelled(id) {
                return Err(Cancelled.into());
            }
        }
        Ok(())
    }

    /// Waits while this transfer is paused, immediately waking and returning
    /// `Err(Cancelled)` if it is cancelled during the pause.
    async fn wait_if_paused(&self) -> anyhow::Result<()> {
        loop {
            let changed = self.cancels.changed.notified();
            self.check()?;
            let paused = self
                .transfer_id
                .is_some_and(|id| self.cancels.is_paused(id));
            if !paused {
                return Ok(());
            }
            changed.await;
        }
    }

    /// Resolves once the transfer is cancelled, for a step a server can keep going.
    async fn cancelled(&self) {
        loop {
            // Made before the check, so a cancel in between still wakes it.
            let changed = self.cancels.changed.notified();
            if self.check().is_err() {
                return;
            }
            changed.await;
        }
    }
}

/// The error a cancelled transfer ends with.
#[derive(Debug, thiserror::Error)]
#[error("Transfer cancelled")]
struct Cancelled;

/// What a folder transfer left out. It goes on past every skip and failure and
/// reports them in its one result.
#[derive(Debug, Default)]
struct Skipped {
    count: usize,
    first: Option<String>,
}

impl Skipped {
    fn add(&mut self, path: &str, reason: impl std::fmt::Display) {
        self.count += 1;
        self.first
            .get_or_insert_with(|| format!("'{path}': {reason}"));
    }

    fn into_result(self) -> anyhow::Result<()> {
        let Some(first) = self.first else {
            return Ok(());
        };
        let items = if self.count == 1 { "item" } else { "items" };
        anyhow::bail!("{} {items} skipped or failed, first {first}", self.count)
    }
}

/// One folder or file of a folder transfer.
#[derive(Debug, PartialEq)]
struct Planned {
    src: String,
    dst: String,
    size: u64,
    /// The source's permission bits, when known.
    mode: Option<u32>,
}

/// Everything a folder transfer creates, worked out before the first byte moves so
/// the progress bar covers the whole folder. `dirs` lists parents before children.
#[derive(Debug, Default)]
struct TreePlan {
    dirs: Vec<Planned>,
    files: Vec<Planned>,
}

impl TreePlan {
    /// Sizes come from the server, which may claim anything.
    fn total(&self) -> u64 {
        self.files
            .iter()
            .fold(0, |total, f| total.saturating_add(f.size))
    }
}

#[derive(Clone, Copy, Default)]
struct TransferOptions<'a> {
    ssh: Option<&'a SshSession>,
    host: Option<&'a Host>,
    connected_at: Option<time::Instant>,
    settings: SftpConfig,
}

impl TransferOptions<'_> {
    fn session_age(&self) -> Duration {
        self.connected_at
            .map(|started| started.elapsed())
            .unwrap_or_default()
    }
}

fn should_open_fresh_transfer_session(
    session_age: Duration,
    transfer_bytes: u64,
    has_host: bool,
) -> bool {
    has_host && session_age >= STALE_SSH_SESSION_AGE && transfer_bytes >= FRESH_TRANSFER_MIN_BYTES
}

fn transfer_throughput_mib_per_sec(bytes: u64, elapsed: Duration) -> Option<f64> {
    let secs = elapsed.as_secs_f64();
    if bytes == 0 || secs <= 0.0 {
        return None;
    }
    Some((bytes as f64 / (1024.0 * 1024.0)) / secs)
}

/// Returns `true` when a large transfer completed slower than
/// `SLOW_TRANSFER_WARN_MIB_PER_SEC`, signalling the caller to invalidate any
/// cached transfer channel so subsequent transfers do not reuse a degraded link.
fn log_transfer_metrics(
    kind: &str,
    bytes: u64,
    elapsed: Duration,
    chunk_bytes: u32,
    concurrency: usize,
    dedicated_session: bool,
    session_age: Duration,
) -> bool {
    let Some(mib_per_sec) = transfer_throughput_mib_per_sec(bytes, elapsed) else {
        return false;
    };
    let elapsed_ms = elapsed.as_millis();
    let session_age_secs = session_age.as_secs();
    if bytes >= FRESH_TRANSFER_MIN_BYTES && mib_per_sec < SLOW_TRANSFER_WARN_MIB_PER_SEC {
        tracing::warn!(
            kind,
            bytes,
            elapsed_ms,
            throughput_mib_s = format_args!("{mib_per_sec:.2}"),
            chunk_bytes,
            concurrency,
            dedicated_session,
            session_age_secs,
            "Slow parallel SFTP transfer completed"
        );
        true
    } else {
        tracing::info!(
            kind,
            bytes,
            elapsed_ms,
            throughput_mib_s = format_args!("{mib_per_sec:.2}"),
            chunk_bytes,
            concurrency,
            dedicated_session,
            session_age_secs,
            "Parallel SFTP transfer completed"
        );
        false
    }
}

/// Session-scoped reusable auxiliary SFTP channel (shared by parallel transfers and
/// atomic inline saves). Invalidated on error/cancel or after idle timeout so a
/// stalled stream is never reused and remote `MaxSessions` slots are returned.
#[derive(Default)]
struct TransferChannelCache {
    channel: Option<TransferChannel>,
    last_used: Option<time::Instant>,
    /// Latched when `TransferChannel::open_fresh` fails non-interactive auth
    /// (`Refused`), e.g. for hosts requiring interactive OTP or unremembered
    /// credentials, so subsequent large transfers skip futile fresh-connect attempts.
    fresh_auth_unsupported: bool,
}

impl TransferChannelCache {
    fn touch(&mut self) {
        self.last_used = Some(time::Instant::now());
    }

    fn idle_deadline(&self) -> Option<time::Instant> {
        self.channel
            .as_ref()
            .and(self.last_used)
            .map(|t| t + TRANSFER_CHANNEL_IDLE_TIMEOUT)
    }

    async fn acquire(
        &mut self,
        options: TransferOptions<'_>,
        cancel: &Cancel<'_>,
        kind: &str,
        transfer_bytes: u64,
    ) -> anyhow::Result<Option<&TransferChannel>> {
        let session_age = options.session_age();
        let wants_fresh = !self.fresh_auth_unsupported
            && should_open_fresh_transfer_session(
                session_age,
                transfer_bytes,
                options.host.is_some(),
            );

        // Upgrade a cached channel backed by a stale main SSH session when a large
        // transfer starts, so it gets a fresh TCP congestion / send window.
        if wants_fresh && self.channel.as_ref().is_some_and(|ch| !ch.is_dedicated()) {
            tracing::info!(
                kind,
                transfer_bytes,
                session_age_secs = session_age.as_secs(),
                "Refreshing auxiliary SFTP channel onto a dedicated SSH connection for large transfer"
            );
            self.invalidate();
        }

        if self.channel.is_none() {
            let Some(ssh) = options.ssh else {
                return Ok(None);
            };
            if wants_fresh {
                if let Some(host) = options.host {
                    let fresh = tokio::select! {
                        result = time::timeout(OPEN_TIMEOUT, TransferChannel::open_fresh(host, options.settings)) => result,
                        () = cancel.cancelled() => return Err(Cancelled.into()),
                    };
                    match fresh {
                        Ok(Ok(ch)) => {
                            tracing::info!(
                                kind,
                                dedicated_session = true,
                                session_age_secs = session_age.as_secs(),
                                read_bytes = ch.read_bytes,
                                write_bytes = ch.write_bytes,
                                download_concurrency = options.settings.download_requests(),
                                upload_concurrency = options.settings.upload_requests(),
                                "Opened dedicated fresh SFTP transfer channel"
                            );
                            self.channel = Some(ch);
                        }
                        Err(_) => {
                            tracing::warn!(
                                kind,
                                session_age_secs = session_age.as_secs(),
                                timeout_secs = OPEN_TIMEOUT.as_secs(),
                                "Dedicated fresh SFTP transfer connection timed out; falling back to existing SSH session"
                            );
                        }
                        Ok(Err(err)) => {
                            if err
                                .chain()
                                .any(|cause| cause.is::<crate::ssh::session::Refused>())
                            {
                                self.fresh_auth_unsupported = true;
                                tracing::warn!(
                                    kind,
                                    session_age_secs = session_age.as_secs(),
                                    %err,
                                    "Dedicated fresh SFTP transfer connection rejected non-interactive auth; disabling fresh-session upgrades for this session"
                                );
                            } else {
                                tracing::warn!(
                                    kind,
                                    session_age_secs = session_age.as_secs(),
                                    %err,
                                    "Dedicated fresh SFTP transfer connection unavailable; falling back to existing SSH session"
                                );
                            }
                        }
                    }
                }
            }

            if self.channel.is_none() {
                // Retry once after a brief backoff so a transient MaxSessions or
                // channel-open hiccup does not silently drop a large transfer into
                // the 64 KiB stop-and-wait serial fallback.
                for attempt in 0..2 {
                    let opened = tokio::select! {
                        result = time::timeout(OPEN_TIMEOUT, TransferChannel::open(ssh, options.settings)) => result,
                        () = cancel.cancelled() => return Err(Cancelled.into()),
                    };
                    match opened {
                        Ok(Ok(ch)) => {
                            tracing::info!(
                                kind,
                                dedicated_session = false,
                                session_age_secs = session_age.as_secs(),
                                read_bytes = ch.read_bytes,
                                write_bytes = ch.write_bytes,
                                download_concurrency = options.settings.download_requests(),
                                upload_concurrency = options.settings.upload_requests(),
                                "Opened reusable parallel SFTP transfer channel"
                            );
                            self.channel = Some(ch);
                            break;
                        }
                        Err(_) => {
                            tracing::warn!(
                                kind,
                                attempt,
                                timeout_secs = OPEN_TIMEOUT.as_secs(),
                                "Parallel SFTP transfer channel timed out; falling back to shared serial channel"
                            );
                            break;
                        }
                        Ok(Err(err)) if attempt == 0 => {
                            tracing::debug!(
                                kind,
                                %err,
                                "Parallel SFTP transfer channel open failed; retrying once"
                            );
                            tokio::select! {
                                () = time::sleep(Duration::from_millis(200)) => {}
                                () = cancel.cancelled() => return Err(Cancelled.into()),
                            }
                        }
                        Ok(Err(err)) => {
                            // Some SSH servers allow only one subsystem channel per connection.
                            tracing::warn!(
                                kind,
                                %err,
                                "Parallel SFTP transfer channel unavailable; falling back to shared serial channel"
                            );
                        }
                    }
                }
            }
        }
        if self.channel.is_some() {
            self.touch();
        }
        Ok(self.channel.as_ref())
    }

    async fn acquire_for_save(
        &mut self,
        options: TransferOptions<'_>,
    ) -> anyhow::Result<&TransferChannel> {
        if self.channel.is_none() {
            let ssh = options
                .ssh
                .context("Atomic remote saving requires an SSH connection")?;
            let ch = time::timeout(OPEN_TIMEOUT, TransferChannel::open(ssh, options.settings))
                .await
                .context("open SFTP save channel timed out")??;
            self.channel = Some(ch);
        }
        self.touch();
        Ok(self.channel.as_ref().expect("channel just initialized"))
    }

    fn invalidate(&mut self) {
        self.channel = None;
        self.last_used = None;
    }
}

/// A transfer-only channel on either the existing SSH connection or a fresh dedicated
/// SSH connection (when the main session is old). The high-level client handles
/// directory browsing, while this channel can issue offset reads/writes in parallel
/// and send `posix-rename@openssh.com` for atomic inline saves.
struct TransferChannel {
    client: RawSftpSession,
    read_bytes: u32,
    write_bytes: u32,
    max_packet_len: Option<u64>,
    supports_posix_rename: bool,
    /// Declared after `client` so the SFTP stream shuts down before the dedicated
    /// SSH/TCP connection is dropped.
    _dedicated_ssh: Option<SshSession>,
}

impl TransferChannel {
    fn is_dedicated(&self) -> bool {
        self._dedicated_ssh.is_some()
    }

    async fn open(ssh: &SshSession, settings: SftpConfig) -> anyhow::Result<Self> {
        let stream = ssh.open_sftp_channel().await?;
        Self::new(stream, settings).await
    }

    async fn open_fresh(host: &Host, settings: SftpConfig) -> anyhow::Result<Self> {
        let ssh = SshSession::connect(host)
            .await
            .context("open dedicated SFTP transfer SSH session")?;
        let stream = ssh.open_sftp_channel().await?;
        let mut channel = Self::new(stream, settings).await?;
        channel._dedicated_ssh = Some(ssh);
        Ok(channel)
    }

    async fn new(
        stream: impl AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
        settings: SftpConfig,
    ) -> anyhow::Result<Self> {
        let mut client = RawSftpSession::new(stream);
        let version = client.init().await?;
        let supports_posix_rename = version
            .extensions
            .get(POSIX_RENAME)
            .is_some_and(|v| v == "1");
        let requested_read = settings.download_chunk_bytes();
        let requested_write = settings.upload_chunk_bytes();
        let mut read_bytes = requested_read.min(COMPATIBLE_READ_BYTES);
        let mut write_bytes = requested_write.min(COMPATIBLE_WRITE_BYTES);
        let mut max_packet_len = None;
        if version
            .extensions
            .get(russh_sftp::extensions::LIMITS)
            .is_some_and(|version| version == "1")
        {
            let limits = client.limits().await?;
            if limits.max_read_len > 0 {
                read_bytes = u64::from(requested_read).min(limits.max_read_len) as u32;
            }
            if limits.max_write_len > 0 {
                write_bytes = u64::from(requested_write).min(limits.max_write_len) as u32;
            }
            // Leave room for the length, type, request ID and data length fields.
            if limits.max_packet_len > 0 {
                max_packet_len = Some(limits.max_packet_len);
                let data_bytes = limits.max_packet_len.saturating_sub(13);
                anyhow::ensure!(
                    data_bytes > 0,
                    "SFTP packet limit cannot hold a data response"
                );
                read_bytes = u64::from(read_bytes).min(data_bytes) as u32;
                let write_data_bytes = limits.max_packet_len.saturating_sub(32);
                if write_data_bytes > 0 {
                    write_bytes = u64::from(write_bytes).min(write_data_bytes) as u32;
                }
            }
            client.set_limits(Arc::new(Limits::from(limits)));
        }
        Ok(Self {
            client,
            read_bytes,
            write_bytes,
            max_packet_len,
            supports_posix_rename,
            _dedicated_ssh: None,
        })
    }

    fn write_chunk_size(&self, handle: &str) -> anyhow::Result<usize> {
        let mut size = u64::from(self.write_bytes);
        if let Some(max_packet_len) = self.max_packet_len {
            // SSH_FXP_WRITE framing: len(4) + type(1) + id(4) + handle_len(4) + handle + offset(8) + data_len(4).
            let overhead = 25u64.saturating_add(handle.len() as u64);
            let data_bytes = max_packet_len.saturating_sub(overhead);
            anyhow::ensure!(
                data_bytes > 0,
                "SFTP packet limit cannot hold a write request"
            );
            size = size.min(data_bytes);
        }
        Ok(size as usize)
    }

    async fn read_block(&self, handle: &str, offset: u64, len: u32) -> anyhow::Result<Vec<u8>> {
        let mut block = Vec::new();
        while block.len() < len as usize {
            let remaining = len - block.len() as u32;
            let offset = offset + block.len() as u64;
            let data = match self.client.read(handle, offset, remaining).await {
                Ok(packet) => packet.data,
                Err(SftpError::Status(status)) if status.status_code == StatusCode::Eof => break,
                Err(err) => return Err(err).context("read remote file"),
            };
            anyhow::ensure!(
                data.len() <= remaining as usize,
                "oversized SFTP data response"
            );
            if data.is_empty() {
                break;
            }
            if block.is_empty() && data.len() == len as usize {
                return Ok(data);
            }
            // Some servers return less than requested even before EOF.
            block.extend(data);
        }
        Ok(block)
    }
}

/// Byte progress across every file of one transfer.
///
/// Ticks are throttled to one per [`PROGRESS_INTERVAL`]. Always sent: the first tick
/// (0, which tells the frontends planning is over), the first one with bytes in it,
/// the one that reaches the total, and — through [`Progress::flush`] — the last count
/// when a transfer ends anywhere else (a file that shrank or grew, a skipped file).
struct Progress<'a> {
    transfer_id: TransferId,
    done: u64,
    total: u64,
    /// The `done` the frontends last heard.
    reported: u64,
    /// When that tick went out.
    reported_at: time::Instant,
    event_tx: &'a mpsc::Sender<CoreEvent>,
}

impl<'a> Progress<'a> {
    /// Starts the count. Its first tick tells the frontends that planning is over.
    async fn start(
        transfer_id: TransferId,
        total: u64,
        event_tx: &'a mpsc::Sender<CoreEvent>,
    ) -> Self {
        let progress = Self {
            transfer_id,
            done: 0,
            total,
            reported: 0,
            reported_at: time::Instant::now(),
            event_tx,
        };
        progress.send().await;
        progress
    }

    /// Counts `n` more bytes, telling the frontends when a tick is due.
    async fn advance(&mut self, n: usize) {
        self.advance_u64(n as u64).await;
    }

    async fn advance_u64(&mut self, n: u64) {
        self.done = self.done.saturating_add(n);
        let first_bytes = self.reported == 0 && self.done > 0;
        let reached_total = self.done >= self.total && self.reported < self.total;
        if first_bytes
            || reached_total
            || (self.reported_at.elapsed() >= PROGRESS_INTERVAL && self.done != self.reported)
        {
            self.report().await;
        }
    }

    /// Sends the count when the frontends have not heard it yet.
    async fn flush(&mut self) {
        if self.done != self.reported {
            self.report().await;
        }
    }

    async fn report(&mut self) {
        self.send().await;
        self.reported = self.done;
        self.reported_at = time::Instant::now();
    }

    async fn send(&self) {
        let _ = self
            .event_tx
            .send(CoreEvent::FileTransferProgress(
                self.transfer_id,
                self.done,
                self.total,
            ))
            .await;
    }
}

/// A local file's permission bits; Windows has none to give.
fn local_mode(meta: &std::fs::Metadata) -> Option<u32> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        Some(meta.permissions().mode() & 0o777)
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        None
    }
}

/// A remote entry's permission bits, when the server sent them.
fn remote_mode(attrs: &FileAttributes) -> Option<u32> {
    attrs.permissions.map(|p| p & 0o777)
}

/// Walks the local folder `root`, whose permission bits are `mode`, mapping it onto
/// the remote folder `dst_root`. Nothing is followed: a symlink is skipped, as is
/// anything else that is not a plain file or folder.
async fn plan_local_tree(
    root: &str,
    mode: Option<u32>,
    dst_root: &str,
    cancel: &Cancel<'_>,
    skipped: &mut Skipped,
) -> anyhow::Result<TreePlan> {
    let mut plan = TreePlan::default();
    let mut stack = vec![(PathBuf::from(root), dst_root.to_string(), mode, 0)];
    while let Some((src, dst, mode, depth)) = stack.pop() {
        cancel.wait_if_paused().await?;
        // Every name on the way is UTF-8, so the path converts losslessly.
        let src_str = src.to_string_lossy().into_owned();
        let mut read_dir = match tokio::fs::read_dir(&src).await {
            Ok(read_dir) => read_dir,
            Err(e) => {
                skipped.add(&src_str, format_args!("read local dir: {e}"));
                continue;
            }
        };
        plan.dirs.push(Planned {
            src: src_str.clone(),
            dst: dst.clone(),
            size: 0,
            mode,
        });
        loop {
            let entry = match read_dir.next_entry().await {
                Ok(Some(entry)) => entry,
                Ok(None) => break,
                Err(e) => {
                    skipped.add(&src_str, format_args!("read local dir: {e}"));
                    break;
                }
            };
            let path = entry.path();
            let shown = path.to_string_lossy();
            let Ok(name) = entry.file_name().into_string() else {
                skipped.add(&shown, "name is not valid UTF-8");
                continue;
            };
            // `DirEntry::metadata` does not follow symlinks.
            let meta = match entry.metadata().await {
                Ok(meta) => meta,
                Err(e) => {
                    skipped.add(&shown, e);
                    continue;
                }
            };
            let remote = join_remote(&dst, &name);
            let file_type = meta.file_type();
            if file_type.is_dir() && depth < MAX_DEPTH {
                stack.push((path.clone(), remote, local_mode(&meta), depth + 1));
            } else if file_type.is_dir() {
                skipped.add(&shown, "nested too deep");
            } else if file_type.is_file() {
                plan.files.push(Planned {
                    src: shown.into_owned(),
                    dst: remote,
                    size: meta.len(),
                    mode: local_mode(&meta),
                });
            } else if file_type.is_symlink() {
                skipped.add(&shown, "symbolic link, not followed");
            } else {
                skipped.add(&shown, "not a regular file or folder");
            }
        }
    }
    Ok(plan)
}

/// Walks the remote folder `root`, whose permission bits are `mode`, mapping it onto
/// the local folder `dst_root`; `list` reads one remote folder. A symlink is skipped
/// (servers report links, not their targets), as is anything that is not a plain
/// file or folder and any name that cannot be created here.
async fn plan_remote_tree<F, Fut>(
    mut list: F,
    root: &str,
    mode: Option<u32>,
    dst_root: &Path,
    cancel: &Cancel<'_>,
    skipped: &mut Skipped,
) -> anyhow::Result<TreePlan>
where
    F: FnMut(String) -> Fut,
    Fut: Future<Output = anyhow::Result<Vec<(String, FileAttributes)>>>,
{
    let mut plan = TreePlan::default();
    let mut stack = vec![(root.to_string(), dst_root.to_path_buf(), mode, 0)];
    while let Some((src, dst, mode, depth)) = stack.pop() {
        cancel.wait_if_paused().await?;
        // A server can answer one listing for ever.
        let listing = tokio::select! {
            listing = list(src.clone()) => listing,
            () = cancel.cancelled() => return Err(Cancelled.into()),
        };
        let entries = match listing {
            Ok(entries) => entries,
            Err(e) => {
                skipped.add(&src, format_args!("read remote dir: {e:#}"));
                continue;
            }
        };
        plan.dirs.push(Planned {
            src: src.clone(),
            dst: dst.to_string_lossy().into_owned(),
            size: 0,
            mode,
        });
        for (name, attrs) in entries {
            let path = join_remote(&src, &name);
            let Some(local) = join_local(&dst, &name) else {
                skipped.add(&path, "name not allowed here");
                continue;
            };
            match attrs.file_type() {
                FileType::Dir if depth < MAX_DEPTH => {
                    stack.push((path, local, remote_mode(&attrs), depth + 1));
                }
                FileType::Dir => skipped.add(&path, "nested too deep"),
                FileType::File => plan.files.push(Planned {
                    src: path,
                    dst: local.to_string_lossy().into_owned(),
                    size: attrs.size.unwrap_or(0),
                    mode: remote_mode(&attrs),
                }),
                FileType::Symlink => skipped.add(&path, "symbolic link, not followed"),
                FileType::Other => skipped.add(&path, "not a regular file or folder"),
            }
        }
    }
    Ok(plan)
}

/// Downloads a remote file or, recursively, a remote folder to `local`.
#[allow(clippy::too_many_arguments)]
async fn do_download(
    sftp: &SftpSession,
    remote: &str,
    local: &str,
    transfer_id: TransferId,
    event_tx: &mpsc::Sender<CoreEvent>,
    cancel: &Cancel<'_>,
    options: TransferOptions<'_>,
    channel_cache: &mut TransferChannelCache,
) -> anyhow::Result<()> {
    check_paths(local, remote)?;
    check_download_name(remote, local)?;
    cancel.wait_if_paused().await?;

    // Size, mode and type best-effort: a failed stat downloads as a file, and the open
    // below reports why. Without permissions the type is unknown too.
    let meta = sftp.metadata(remote).await.ok();
    let mode = meta.as_ref().and_then(remote_mode);
    let mut skip_parallel = false;
    match meta
        .as_ref()
        .map(|m| (m.permissions.is_some(), m.file_type()))
    {
        Some((_, FileType::Dir)) => {}
        Some((true, FileType::Symlink | FileType::Other)) => {
            anyhow::bail!("'{remote}' is not a regular file or folder")
        }
        _ => {
            let file = Planned {
                src: remote.into(),
                dst: local.into(),
                size: meta.and_then(|m| m.size).unwrap_or(0),
                mode,
            };
            let mut progress = Progress::start(transfer_id, file.size, event_tx).await;
            let result = download_file(
                sftp,
                &file,
                &mut progress,
                cancel,
                options,
                channel_cache,
                &mut skip_parallel,
            )
            .await;
            progress.flush().await;
            return result;
        }
    }

    let mut skipped = Skipped::default();
    let list = |dir: String| async move {
        let entries = sftp.read_dir(dir).await?;
        anyhow::Ok(entries.map(|e| (e.file_name(), e.metadata())).collect())
    };
    let plan = plan_remote_tree(list, remote, mode, Path::new(local), cancel, &mut skipped).await?;
    let mut progress = Progress::start(transfer_id, plan.total(), event_tx).await;
    for dir in &plan.dirs {
        cancel.wait_if_paused().await?;
        if let Err(e) = create_local_dir(&dir.dst, dir.mode).await {
            skipped.add(&dir.src, format_args!("create local dir: {e}"));
        }
    }
    for file in &plan.files {
        match download_file(
            sftp,
            file,
            &mut progress,
            cancel,
            options,
            channel_cache,
            &mut skip_parallel,
        )
        .await
        {
            Err(e) if e.is::<Cancelled>() => return Err(e),
            Err(e) => skipped.add(&file.src, format_args!("{e:#}")),
            Ok(()) => {}
        }
    }
    progress.flush().await;
    skipped.into_result()
}

async fn download_file(
    sftp: &SftpSession,
    file: &Planned,
    progress: &mut Progress<'_>,
    cancel: &Cancel<'_>,
    options: TransferOptions<'_>,
    channel_cache: &mut TransferChannelCache,
    skip_parallel: &mut bool,
) -> anyhow::Result<()> {
    cancel.wait_if_paused().await?;
    if !*skip_parallel && file.size > u64::from(COMPATIBLE_READ_BYTES) {
        if let Some(channel) = channel_cache
            .acquire(options, cancel, "download", file.size)
            .await?
        {
            let started_at = time::Instant::now();
            let result =
                download_in_parallel(channel, file, progress, cancel, options.settings).await;
            let mut slow_transfer = false;
            if result.is_ok() {
                slow_transfer = log_transfer_metrics(
                    "download",
                    file.size,
                    started_at.elapsed(),
                    channel.read_bytes,
                    options.settings.download_requests(),
                    channel.is_dedicated(),
                    options.session_age(),
                );
            }
            if result.is_err() || slow_transfer {
                channel_cache.invalidate();
            }
            return result;
        }
        *skip_parallel = true;
    }

    let remote_file = sftp
        .open(file.src.as_str())
        .await
        .context("open remote file for download")?;
    write_local(remote_file, &file.dst, file.mode, progress, cancel).await
}

async fn download_in_parallel(
    channel: &TransferChannel,
    file: &Planned,
    progress: &mut Progress<'_>,
    cancel: &Cancel<'_>,
    settings: SftpConfig,
) -> anyhow::Result<()> {
    let handle = tokio::select! {
        result = channel.client.open(file.src.as_str(), OpenFlags::READ, FileAttributes::empty()) =>
            result.context("open remote file for download")?.handle,
        () = cancel.cancelled() => return Err(Cancelled.into()),
    };
    let result = async {
        let mut local = open_download_destination(&file.dst, file.mode, cancel).await?;
        let copied = copy_remote_blocks(
            channel,
            &handle,
            file.size,
            settings.download_requests(),
            &mut local,
            progress,
            cancel,
        )
        .await;
        finish_download(local, &file.dst, copied).await
    }
    .await;
    // Cancellation may leave unanswered reads. Dropping the transfer's channel
    // closes their handle without waiting for a stalled server.
    if !result.as_ref().is_err_and(|err| err.is::<Cancelled>()) {
        tokio::select! {
            _ = channel.client.close(handle) => {}
            () = cancel.cancelled() => {}
        }
    }
    result
}

async fn copy_remote_blocks(
    channel: &TransferChannel,
    handle: &str,
    size: u64,
    requests: usize,
    local: &mut tokio::fs::File,
    progress: &mut Progress<'_>,
    cancel: &Cancel<'_>,
) -> anyhow::Result<()> {
    let chunk = u64::from(channel.read_bytes);
    let ranges = stream::iter((0..size).step_by(chunk as usize)).map(|offset| {
        let len = (size - offset).min(chunk) as u32;
        async move {
            let data = channel.read_block(handle, offset, len).await?;
            anyhow::Ok((len, data))
        }
    });
    let mut blocks = std::pin::pin!(ranges.buffered(requests));
    loop {
        let block = tokio::select! {
            biased;
            () = cancel.cancelled() => return Err(Cancelled.into()),
            block = blocks.next() => block,
        };
        let Some(block) = block else { break };
        let (expected, data) = block?;
        local.write_all(&data).await.context("write local file")?;
        progress.advance(data.len()).await;
        if data.len() < expected as usize {
            // Write only the contiguous prefix if the server file shrank.
            return Ok(());
        }
    }

    // The size was a snapshot. Continue through EOF if the file grew.
    let mut offset = size;
    loop {
        let data = tokio::select! {
            biased;
            () = cancel.cancelled() => return Err(Cancelled.into()),
            data = channel.read_block(handle, offset, channel.read_bytes) => data?,
        };
        if !data.is_empty() {
            local.write_all(&data).await.context("write local file")?;
            progress.advance(data.len()).await;
        }
        if data.len() < channel.read_bytes as usize {
            return Ok(());
        }
        offset += data.len() as u64;
    }
}

/// Writes everything `source` yields to the local file `local`. A cancel or a failure
/// removes the part written so far, which would otherwise pass for the whole file.
async fn write_local(
    mut source: impl AsyncRead + Unpin,
    local: &str,
    mode: Option<u32>,
    progress: &mut Progress<'_>,
    cancel: &Cancel<'_>,
) -> anyhow::Result<()> {
    let mut local_file = open_download_destination(local, mode, cancel).await?;
    let copied = async {
        let mut buf = vec![0u8; COMPATIBLE_READ_BYTES as usize];
        loop {
            cancel.wait_if_paused().await?;
            let n = tokio::select! {
                n = source.read(&mut buf) => n.context("read remote file")?,
                () = cancel.cancelled() => return Err(Cancelled.into()),
            };
            if n == 0 {
                return Ok(());
            }
            local_file
                .write_all(&buf[..n])
                .await
                .context("write local file")?;
            progress.advance(n).await;
        }
    }
    .await;
    finish_download(local_file, local, copied).await
}

async fn open_download_destination(
    local: &str,
    mode: Option<u32>,
    cancel: &Cancel<'_>,
) -> anyhow::Result<tokio::fs::File> {
    // A cancel during the remote open leaves a file already there as it was.
    cancel.wait_if_paused().await?;
    create_local_file(local, mode)
        .await
        .context("create local file")
}

async fn finish_download(
    mut local_file: tokio::fs::File,
    local: &str,
    copied: anyhow::Result<()>,
) -> anyhow::Result<()> {
    // The last write may still be in flight; this is where it fails, if it does.
    let flushed = local_file.flush().await.context("write local file");
    let result = copied.and(flushed);
    if result.is_err() {
        drop(local_file);
        let _ = tokio::fs::remove_file(local).await;
    }
    result
}

/// Creates or truncates the local file `path`. A new file gets the permission bits
/// `mode` less the umask, as sftp gives it, owner write included so the next transfer
/// can replace it; an existing one keeps its own.
async fn create_local_file(path: &str, mode: Option<u32>) -> std::io::Result<tokio::fs::File> {
    let mut options = tokio::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    if let Some(mode) = mode {
        options.mode(mode | 0o200);
    }
    #[cfg(not(unix))]
    let _ = mode;
    options.open(path).await
}

/// Creates the local folder `path`, or merges into the one there. A new folder gets
/// the permission bits `mode` less the umask, owner access added so it can be filled.
async fn create_local_dir(path: &str, mode: Option<u32>) -> std::io::Result<()> {
    let mut builder = tokio::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    if let Some(mode) = mode {
        builder.mode(mode | 0o700);
    }
    #[cfg(not(unix))]
    let _ = mode;
    builder.create(path).await
}

/// Uploads a local file or, recursively, a local folder to `remote`.
#[allow(clippy::too_many_arguments)]
async fn do_upload(
    local: &str,
    sftp: &russh_sftp::client::SftpSession,
    remote: &str,
    transfer_id: TransferId,
    event_tx: &mpsc::Sender<CoreEvent>,
    cancel: &Cancel<'_>,
    options: TransferOptions<'_>,
    channel_cache: &mut TransferChannelCache,
) -> anyhow::Result<()> {
    check_paths(local, remote)?;
    cancel.wait_if_paused().await?;

    // Follows a symlink: a linked folder the user picked is uploaded as a folder.
    let meta = tokio::fs::metadata(local)
        .await
        .context("open local file for upload")?;
    let mode = local_mode(&meta);
    let mut skip_parallel = false;
    if meta.is_file() {
        let size = meta.len();
        let mut progress = Progress::start(transfer_id, size, event_tx).await;
        let result = upload_file(
            local,
            sftp,
            remote,
            size,
            mode,
            &mut progress,
            cancel,
            options,
            channel_cache,
            &mut skip_parallel,
        )
        .await;
        progress.flush().await;
        return result;
    }
    if !meta.is_dir() {
        anyhow::bail!("'{local}' is not a regular file or folder");
    }

    let mut skipped = Skipped::default();
    let plan = plan_local_tree(local, mode, remote, cancel, &mut skipped).await?;
    let mut progress = Progress::start(transfer_id, plan.total(), event_tx).await;
    for dir in &plan.dirs {
        cancel.wait_if_paused().await?;
        if let Err(e) = create_remote_dir(sftp, &dir.dst, dir.mode).await {
            skipped.add(&dir.src, format_args!("{e:#}"));
        }
    }
    for file in &plan.files {
        match upload_file(
            &file.src,
            sftp,
            &file.dst,
            file.size,
            file.mode,
            &mut progress,
            cancel,
            options,
            channel_cache,
            &mut skip_parallel,
        )
        .await
        {
            Err(e) if e.is::<Cancelled>() => return Err(e),
            Err(e) => skipped.add(&file.src, format_args!("{e:#}")),
            Ok(()) => {}
        }
    }
    progress.flush().await;
    skipped.into_result()
}

/// Creates the remote folder `path`, or merges into the one there. A new folder gets
/// the permission bits `mode`, owner access added so it can be filled.
async fn create_remote_dir(
    sftp: &russh_sftp::client::SftpSession,
    path: &str,
    mode: Option<u32>,
) -> anyhow::Result<()> {
    if let Err(e) = sftp.create_dir(path).await {
        if sftp
            .metadata(path)
            .await
            .is_ok_and(|m| m.file_type().is_dir())
        {
            return Ok(());
        }
        return Err(e).context("create remote dir");
    }
    // SFTP's mkdir takes a mode, but this client sends none. A server may refuse to set
    // one; the folder is there all the same.
    if let Some(mode) = mode {
        let attrs = FileAttributes {
            permissions: Some(mode | 0o700),
            ..FileAttributes::empty()
        };
        let _ = sftp.set_metadata(path, attrs).await;
    }
    Ok(())
}

async fn read_full_chunk(file: &mut tokio::fs::File, max_len: usize) -> std::io::Result<Vec<u8>> {
    let mut buf = vec![0u8; max_len];
    let mut filled = 0;
    while filled < max_len {
        let n = file.read(&mut buf[filled..]).await?;
        if n == 0 {
            break;
        }
        filled += n;
    }
    buf.truncate(filled);
    Ok(buf)
}

/// Deterministic temporary upload filename in the same directory as `remote`.
/// Keeps the destination untouched until transfer completes and lays the groundwork
/// for resuming interrupted transfers from the `.filepart` offset.
fn staged_upload_path(remote: &str) -> String {
    format!("{remote}.filepart")
}

/// Sends an OpenSSH `posix-rename@openssh.com` request over a `RawSftpSession` for
/// atomic file replacement on POSIX SFTP servers.
async fn posix_rename(raw: &RawSftpSession, from: &str, to: &str) -> anyhow::Result<()> {
    let mut payload = Vec::new();
    for path in [from, to] {
        let len = u32::try_from(path.len()).context("remote path is too long")?;
        payload.extend(len.to_be_bytes());
        payload.extend(path.as_bytes());
    }
    let reply = raw
        .extended(POSIX_RENAME, payload)
        .await
        .context("replace remote file")?;
    match reply {
        Packet::Status(status) if status.status_code == StatusCode::Ok => Ok(()),
        Packet::Status(status) => Err(SftpError::from(status)).context("replace remote file"),
        _ => anyhow::bail!("Unexpected response to remote file replacement"),
    }
}

/// Atomically replaces `remote` with the completed `staged` (`.filepart`) file.
/// Uses `posix-rename@openssh.com` when supported, direct `rename` for new files,
/// and a safe backup-and-swap fallback on legacy SFTP servers without `posix-rename`.
async fn replace_remote_file(
    sftp: &SftpSession,
    channel: Option<&TransferChannel>,
    staged: &str,
    remote: &str,
    existed: bool,
) -> anyhow::Result<()> {
    if let Some(ch) = channel.filter(|ch| ch.supports_posix_rename) {
        return posix_rename(&ch.client, staged, remote).await;
    }
    if !existed {
        sftp.rename(staged, remote)
            .await
            .context("rename uploaded file")?;
        return Ok(());
    }
    // Some SFTP servers accept standard rename over an existing destination.
    if sftp.rename(staged, remote).await.is_ok() {
        return Ok(());
    }
    // Fallback for strict SFTP v3 servers without `posix-rename`: move old file aside,
    // swap staged into place, restore backup if the second rename fails.
    let backup = format!("{remote}.myssh-bak");
    let _ = sftp.remove_file(&backup).await;
    sftp.rename(remote, &backup)
        .await
        .context("back up existing remote file before replacement")?;
    if let Err(err) = sftp.rename(staged, remote).await {
        let _ = sftp.rename(&backup, remote).await;
        return Err(err).context("rename uploaded file into place");
    }
    let _ = sftp.remove_file(&backup).await;
    Ok(())
}

async fn verify_staged_upload_size(
    sftp: &SftpSession,
    staged: &str,
    expected_bytes: u64,
) -> anyhow::Result<()> {
    let meta = sftp
        .metadata(staged)
        .await
        .context("verify uploaded temporary file size")?;
    if let Some(actual) = meta.size {
        anyhow::ensure!(
            actual == expected_bytes,
            "Uploaded file size mismatch: expected {expected_bytes} bytes, server has {actual} bytes"
        );
    }
    Ok(())
}

fn is_cancelled_err(err: &anyhow::Error) -> bool {
    err.downcast_ref::<Cancelled>().is_some()
}

async fn read_remote_slice(
    sftp: &SftpSession,
    path: &str,
    offset: u64,
    len: usize,
) -> anyhow::Result<Vec<u8>> {
    let mut file = sftp.open(path).await.context("open remote .filepart")?;
    file.seek(SeekFrom::Start(offset))
        .await
        .context("seek remote .filepart")?;
    let mut buf = vec![0u8; len];
    file.read_exact(&mut buf)
        .await
        .context("read remote .filepart sample")?;
    Ok(buf)
}

async fn read_local_slice(path: &str, offset: u64, len: usize) -> anyhow::Result<Vec<u8>> {
    let mut file = tokio::fs::File::open(path)
        .await
        .context("open local file for resume check")?;
    file.seek(SeekFrom::Start(offset))
        .await
        .context("seek local file for resume check")?;
    let mut buf = vec![0u8; len];
    file.read_exact(&mut buf)
        .await
        .context("read local file sample")?;
    Ok(buf)
}

/// Checks whether a remote `<remote>.filepart` can be safely resumed for `local`.
/// Applies a tail safety backoff (covering any out-of-order in-flight parallel window)
/// and verifies both head and tail 64 KiB SHA-256 digests against the local file.
/// Returns the verified resume byte offset, or `0` to start fresh.
async fn probe_resumable_upload(
    sftp: &SftpSession,
    local: &str,
    staged: &str,
    local_size: u64,
    safety_backoff: u64,
) -> u64 {
    if local_size <= u64::from(COMPATIBLE_WRITE_BYTES) {
        return 0;
    }
    let Ok(meta) = sftp.metadata(staged).await else {
        return 0;
    };
    let Some(part_size) = meta.size else {
        return 0;
    };
    if part_size == 0 || part_size >= local_size {
        return 0;
    }
    let candidate = part_size.saturating_sub(safety_backoff);
    if candidate == 0 {
        return 0;
    }

    let head_len = candidate.min(RESUME_VERIFY_SAMPLE_BYTES) as usize;
    let Ok(remote_head) = read_remote_slice(sftp, staged, 0, head_len).await else {
        return 0;
    };
    let Ok(local_head) = read_local_slice(local, 0, head_len).await else {
        return 0;
    };
    if sha256_hex(&remote_head) != sha256_hex(&local_head) {
        return 0;
    }

    if candidate > RESUME_VERIFY_SAMPLE_BYTES {
        let tail_len = RESUME_VERIFY_SAMPLE_BYTES as usize;
        let tail_start = candidate - RESUME_VERIFY_SAMPLE_BYTES;
        let Ok(remote_tail) = read_remote_slice(sftp, staged, tail_start, tail_len).await else {
            return 0;
        };
        let Ok(local_tail) = read_local_slice(local, tail_start, tail_len).await else {
            return 0;
        };
        if sha256_hex(&remote_tail) != sha256_hex(&local_tail) {
            return 0;
        }
    }

    tracing::info!(
        remote = staged,
        resume_offset = candidate,
        part_size,
        total = local_size,
        "Resuming interrupted SFTP upload from verified .filepart"
    );
    candidate
}

#[allow(clippy::too_many_arguments)]
async fn upload_in_parallel(
    channel: &TransferChannel,
    local: &str,
    staged: &str,
    mode: Option<u32>,
    start_offset: u64,
    progress: &mut Progress<'_>,
    cancel: &Cancel<'_>,
    settings: SftpConfig,
) -> anyhow::Result<u64> {
    let mut local_file = tokio::fs::File::open(local)
        .await
        .context("open local file for upload")?;
    if start_offset > 0 {
        local_file
            .seek(SeekFrom::Start(start_offset))
            .await
            .context("seek local file for resumed upload")?;
    }
    let attrs = FileAttributes {
        permissions: mode.map(|mode| mode | 0o200),
        ..FileAttributes::empty()
    };
    let flags = if start_offset > 0 {
        OpenFlags::CREATE | OpenFlags::WRITE
    } else {
        OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::WRITE
    };
    let handle = tokio::select! {
        result = channel.client.open(staged, flags, attrs) =>
            result.context("create temporary remote file for upload")?.handle,
        () = cancel.cancelled() => return Err(Cancelled.into()),
    };
    let chunk_size = channel.write_chunk_size(&handle)?;
    let max_inflight = settings.upload_requests();

    // Contiguous watermark tracks the highest hole-free byte offset confirmed by the server.
    let mut contiguous_offset = start_offset;
    let mut max_acked_end = start_offset;

    let copied: anyhow::Result<u64> = async {
        let mut inflight = FuturesUnordered::new();
        let mut acked_ranges: BTreeMap<u64, u64> = BTreeMap::new();
        let mut offset = start_offset;
        let mut eof = false;

        loop {
            while !eof && inflight.len() < max_inflight {
                cancel.wait_if_paused().await?;
                let data = read_full_chunk(&mut local_file, chunk_size)
                    .await
                    .context("read local file")?;
                if data.is_empty() {
                    eof = true;
                    break;
                }
                let len = data.len();
                let write_offset = offset;
                offset = offset.saturating_add(len as u64);
                let handle_ref = handle.as_str();
                inflight.push(async move {
                    channel
                        .client
                        .write(handle_ref, write_offset, data)
                        .await
                        .context("write remote file")?;
                    anyhow::Ok((write_offset, len))
                });
            }

            if inflight.is_empty() {
                return Ok(offset);
            }

            let done = tokio::select! {
                biased;
                () = cancel.cancelled() => return Err(Cancelled.into()),
                done = inflight.next() => done,
            };
            if let Some(res) = done {
                let (write_offset, written) = res?;
                max_acked_end = max_acked_end.max(write_offset.saturating_add(written as u64));
                acked_ranges.insert(write_offset, written as u64);
                while let Some(seg_len) = acked_ranges.remove(&contiguous_offset) {
                    contiguous_offset = contiguous_offset.saturating_add(seg_len);
                }
                progress.advance(written).await;
            }
        }
    }
    .await;

    if let Ok(written_total) = copied {
        tokio::select! {
            result = channel.client.close(handle) => {
                result.context("close temporary remote file after upload")?;
            }
            () = cancel.cancelled() => return Err(Cancelled.into()),
        }
        return Ok(written_total);
    }

    let remove_part = copied.as_ref().is_err_and(is_cancelled_err);
    // Bounded: a server that stalled the copy may not answer these either.
    // On user cancel: remove `.filepart`. On network/I/O error: keep `.filepart`
    // (best-effort truncating any out-of-order tail past `contiguous_offset`) so
    // retrying can resume from the verified offset. Never touch `remote`.
    let _ = time::timeout(Duration::from_secs(5), async {
        let _ = channel.client.close(handle).await;
        if remove_part {
            let _ = channel.client.remove(staged).await;
        } else if contiguous_offset < max_acked_end {
            let attrs = FileAttributes {
                size: Some(contiguous_offset),
                ..FileAttributes::empty()
            };
            let _ = channel.client.setstat(staged, attrs).await;
        }
    })
    .await;
    copied
}

#[allow(clippy::too_many_arguments)]
async fn upload_file(
    local: &str,
    sftp: &russh_sftp::client::SftpSession,
    remote: &str,
    size: u64,
    mode: Option<u32>,
    progress: &mut Progress<'_>,
    cancel: &Cancel<'_>,
    options: TransferOptions<'_>,
    channel_cache: &mut TransferChannelCache,
    skip_parallel: &mut bool,
) -> anyhow::Result<()> {
    cancel.wait_if_paused().await?;
    let staged = staged_upload_path(remote);
    let existing_meta = sftp.metadata(remote).await.ok();
    let existed = existing_meta.is_some();
    // Preserve the existing remote file's mode when overwriting; for new files, use
    // the local mode with owner write enabled.
    let effective_mode = existing_meta
        .as_ref()
        .and_then(|meta| meta.permissions.map(|m| m & 0o7777))
        .or_else(|| mode.map(|m| m | 0o200));

    // Back off by one in-flight parallel window so even if a sudden disconnect left
    // out-of-order tail chunks un-truncated, resume starts strictly before any hole.
    let safety_backoff = (options.settings.upload_requests() as u64)
        .saturating_mul(u64::from(options.settings.upload_chunk_bytes()));
    let start_offset = probe_resumable_upload(sftp, local, &staged, size, safety_backoff).await;
    if start_offset > 0 {
        progress.advance_u64(start_offset).await;
    }

    if !*skip_parallel && size > u64::from(COMPATIBLE_WRITE_BYTES) {
        if let Some(channel) = channel_cache
            .acquire(options, cancel, "upload", size.saturating_sub(start_offset))
            .await?
        {
            let started_at = time::Instant::now();
            let written = upload_in_parallel(
                channel,
                local,
                &staged,
                effective_mode,
                start_offset,
                progress,
                cancel,
                options.settings,
            )
            .await;
            let mut slow_transfer = false;
            let final_result = match written {
                Ok(written_bytes) => {
                    let commit = async {
                        verify_staged_upload_size(sftp, &staged, written_bytes).await?;
                        replace_remote_file(sftp, Some(channel), &staged, remote, existed).await
                    }
                    .await;
                    if commit.is_ok() {
                        slow_transfer = log_transfer_metrics(
                            "upload",
                            written_bytes.saturating_sub(start_offset),
                            started_at.elapsed(),
                            channel.write_bytes,
                            options.settings.upload_requests(),
                            channel.is_dedicated(),
                            options.session_age(),
                        );
                    } else {
                        let _ = sftp.remove_file(&staged).await;
                    }
                    commit
                }
                Err(err) => Err(err),
            };
            if final_result.is_err() || slow_transfer {
                channel_cache.invalidate();
            }
            return final_result;
        }
        *skip_parallel = true;
    }

    let mut local_file = tokio::fs::File::open(local)
        .await
        .context("open local file for upload")?;
    if start_offset > 0 {
        local_file
            .seek(SeekFrom::Start(start_offset))
            .await
            .context("seek local file for resumed upload")?;
    }
    let attrs = FileAttributes {
        permissions: effective_mode,
        ..FileAttributes::empty()
    };
    let flags = if start_offset > 0 {
        OpenFlags::CREATE | OpenFlags::WRITE
    } else {
        OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::WRITE
    };
    let mut remote_file = sftp
        .open_with_flags_and_attributes(&staged, flags, attrs)
        .await
        .context("create temporary remote file for upload")?;
    if start_offset > 0 {
        remote_file
            .seek(SeekFrom::Start(start_offset))
            .await
            .context("seek temporary remote file for resumed upload")?;
    }

    let mut buf = vec![0u8; COMPATIBLE_WRITE_BYTES as usize];
    let copied: anyhow::Result<u64> = async {
        let mut written_total = start_offset;
        loop {
            cancel.wait_if_paused().await?;
            let n = local_file.read(&mut buf).await.context("read local file")?;
            if n == 0 {
                return Ok(written_total);
            }
            // A stalled server would otherwise hold a cancel until its request times out.
            tokio::select! {
                written = remote_file.write_all(&buf[..n]) => {
                    written.context("write remote file")?;
                }
                () = cancel.cancelled() => return Err(Cancelled.into()),
            }
            written_total = written_total.saturating_add(n as u64);
            progress.advance(n).await;
        }
    }
    .await;

    let written_bytes = match copied {
        Ok(total) => total,
        Err(err) => {
            let remove_part = is_cancelled_err(&err);
            // Bounded: a server that stalled the copy may not answer these either.
            // User cancel removes `.filepart`; network/I/O error keeps `.filepart` for resume.
            let _ = time::timeout(Duration::from_secs(5), async {
                let _ = remote_file.shutdown().await;
                if remove_part {
                    let _ = sftp.remove_file(&staged).await;
                }
            })
            .await;
            return Err(err);
        }
    };

    remote_file
        .shutdown()
        .await
        .context("close temporary remote file after upload")?;

    let commit = async {
        verify_staged_upload_size(sftp, &staged, written_bytes).await?;
        replace_remote_file(
            sftp,
            channel_cache.channel.as_ref(),
            &staged,
            remote,
            existed,
        )
        .await
    }
    .await;
    if commit.is_err() {
        let _ = sftp.remove_file(&staged).await;
    }
    commit
}

fn decode_preview_bytes(mut bytes: Vec<u8>) -> String {
    if bytes.len() > MAX_PREVIEW_FILE_BYTES {
        bytes.truncate(MAX_PREVIEW_FILE_BYTES);
        // Trim any trailing incomplete UTF-8 multi-byte sequence caused by hard byte cut.
        while !bytes.is_empty() && (bytes[bytes.len() - 1] & 0b1100_0000) == 0b1000_0000 {
            bytes.pop();
        }
        if let Some(&last) = bytes.last() {
            if last >= 0b1100_0000 {
                bytes.pop();
            }
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

async fn do_read_preview(
    sftp: &russh_sftp::client::SftpSession,
    path: &str,
) -> anyhow::Result<String> {
    let mut file = sftp.open(path).await.context("open for preview")?;
    let mut buf = Vec::new();
    let mut chunk = vec![0u8; 32 * 1024];
    while buf.len() < MAX_PREVIEW_FILE_BYTES {
        let remaining = MAX_PREVIEW_FILE_BYTES - buf.len();
        let to_read = remaining.min(chunk.len());
        let n = file
            .read(&mut chunk[..to_read])
            .await
            .context("read preview bytes")?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    Ok(decode_preview_bytes(buf))
}

fn decode_editable_text(bytes: Vec<u8>) -> anyhow::Result<String> {
    if bytes.len() > MAX_EDIT_FILE_BYTES {
        anyhow::bail!("File exceeds the 1 MiB online editing limit");
    }
    if bytes.contains(&0) {
        anyhow::bail!("Binary files cannot be edited online");
    }
    String::from_utf8(bytes)
        .map_err(|_| anyhow::anyhow!("File is not valid UTF-8 and cannot be edited online"))
}

async fn read_remote_editable_bytes(
    sftp: &russh_sftp::client::SftpSession,
    path: &str,
) -> anyhow::Result<(Vec<u8>, Option<i64>)> {
    let mut file = sftp
        .open(path)
        .await
        .context("open remote file for editing")?;
    let mtime = file
        .metadata()
        .await
        .ok()
        .and_then(|meta| meta.mtime.map(i64::from));
    let mut buf = Vec::new();
    let mut chunk = vec![0u8; 32 * 1024];
    loop {
        let n = file.read(&mut chunk).await.context("read remote file")?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.len() > MAX_EDIT_FILE_BYTES {
            anyhow::bail!("File exceeds the 1 MiB online editing limit");
        }
    }
    Ok((buf, mtime))
}

async fn do_read_text(
    sftp: &russh_sftp::client::SftpSession,
    path: &str,
) -> anyhow::Result<EditableTextFile> {
    let (buf, mtime) = read_remote_editable_bytes(sftp, path).await?;
    let size = buf.len() as u64;
    let digest = sha256_hex(&buf);
    let content = decode_editable_text(buf)?;
    Ok(EditableTextFile {
        content,
        version: EditableFileVersion {
            size,
            mtime,
            digest,
        },
    })
}

async fn do_write_text(
    sftp: &SftpSession,
    transfer_options: TransferOptions<'_>,
    transfer_channel: &mut TransferChannelCache,
    path: &str,
    content: &str,
    expected_version: Option<&EditableFileVersion>,
) -> Result<(), WriteTextError> {
    let bytes = content.as_bytes();
    if bytes.len() > MAX_EDIT_FILE_BYTES {
        return Err(WriteTextError::Other(
            "File exceeds the 1 MiB online editing limit".to_string(),
        ));
    }
    let ch = transfer_channel
        .acquire_for_save(transfer_options)
        .await
        .map_err(|e| WriteTextError::Other(format!("{e:#}")))?;
    if !ch.supports_posix_rename {
        return Err(WriteTextError::Other(
            "This SFTP server does not support atomic file replacement".to_string(),
        ));
    }
    let result =
        write_remote_text_atomically(sftp, &ch.client, path, bytes, expected_version).await;
    if matches!(result, Err(WriteTextError::Other(_))) {
        transfer_channel.invalidate();
    }
    result
}

async fn write_remote_text_atomically(
    sftp: &SftpSession,
    raw: &RawSftpSession,
    path: &str,
    bytes: &[u8],
    expected_version: Option<&EditableFileVersion>,
) -> Result<(), WriteTextError> {
    let map_err = |e: anyhow::Error| WriteTextError::Other(format!("{e:#}"));
    // Resolve symlinks so replacing the target keeps the link itself in place.
    let target = sftp
        .canonicalize(path)
        .await
        .context("resolve remote file")
        .map_err(map_err)?;
    let original = sftp
        .metadata(&target)
        .await
        .context("stat remote file")
        .map_err(map_err)?;
    if !original.is_regular() {
        return Err(WriteTextError::Other(
            "Only regular files can be edited online".to_string(),
        ));
    }
    if let Some(expected) = expected_version {
        let current_size = original.size.unwrap_or(0);
        let current_mtime = original.mtime.map(i64::from);
        if version_meta_changed(expected, current_size, current_mtime) {
            return Err(WriteTextError::Conflict);
        }
        if needs_digest_verification(expected, current_mtime) {
            let (live_bytes, _) = read_remote_editable_bytes(sftp, &target)
                .await
                .map_err(map_err)?;
            if sha256_hex(&live_bytes) != expected.digest {
                return Err(WriteTextError::Conflict);
            }
        }
    }
    // Require the same permission to modify the file as an in-place write.
    sftp.open_with_flags(&target, OpenFlags::WRITE)
        .await
        .context("check remote file is writable")
        .map_err(map_err)?
        .shutdown()
        .await
        .context("close remote file")
        .map_err(map_err)?;
    let (directory, _) = target
        .rsplit_once('/')
        .context("remote file has no parent")
        .map_err(map_err)?;
    let sequence = EDIT_FILE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let staged = format!(
        "{directory}/.myssh-edit-{}-{stamp:x}-{sequence:x}",
        std::process::id()
    );
    let mut attributes = FileAttributes::empty();
    attributes.permissions = Some(0o600);
    let mut file = sftp
        .open_with_flags_and_attributes(
            &staged,
            OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
            attributes,
        )
        .await
        .context("create temporary remote file")
        .map_err(map_err)?;
    let result: anyhow::Result<()> = async {
        file.write_all(bytes)
            .await
            .context("write temporary remote file")?;
        file.flush().await.context("flush temporary remote file")?;
        let staged_attributes = file
            .metadata()
            .await
            .context("stat temporary remote file")?;
        let mut attributes = FileAttributes::empty();
        if (original.uid, original.gid) != (staged_attributes.uid, staged_attributes.gid) {
            attributes.uid = original.uid;
            attributes.gid = original.gid;
        }
        attributes.permissions = original.permissions.map(|mode| mode & 0o7777);
        file.set_metadata(attributes)
            .await
            .context("preserve remote file permissions")?;
        file.shutdown()
            .await
            .context("close temporary remote file")?;
        posix_rename(raw, &staged, &target).await
    }
    .await;
    if result.is_err() {
        drop(file);
        let _ = sftp.remove_file(staged).await;
    }
    result.map_err(map_err)
}

// ---------------------------------------------------------------------------
// Local filesystem helpers (called via inline tokio::spawn in App)
// ---------------------------------------------------------------------------

/// Lists the entries of a local directory, sorted dirs-first then alphabetically.
///
/// Prepends a `".."` entry for the parent directory (omitted at filesystem root).
///
/// # Errors
/// Returns an error if the directory cannot be read (e.g. permission denied).
pub async fn list_local_dir(path: &str) -> anyhow::Result<Vec<FileEntry>> {
    let mut read_dir = tokio::fs::read_dir(path)
        .await
        .with_context(|| format!("read local dir '{path}'"))?;

    let mut entries: Vec<FileEntry> = Vec::new();

    // ".." parent entry.
    if let Some(parent) = std::path::Path::new(path).parent() {
        let parent_str = parent.to_string_lossy();
        let parent_str = if parent_str.is_empty() {
            "/"
        } else {
            &parent_str
        };
        entries.push(FileEntry::parent(parent_str));
    }

    while let Some(entry) = read_dir
        .next_entry()
        .await
        .context("read local dir entry")?
    {
        let file_type = entry.file_type().await.ok();
        let is_dir = file_type.as_ref().map(|ft| ft.is_dir()).unwrap_or(false);
        let meta = entry.metadata().await.ok();
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);

        let name = entry.file_name().to_string_lossy().into_owned();
        let path_str = entry.path().to_string_lossy().into_owned();

        entries.push(FileEntry {
            name,
            path: path_str,
            size,
            is_dir,
            modified: meta.and_then(|m| unix_secs(m.modified())),
        });
    }

    // Sort: ".." first, then dirs, then files — case-insensitive alphabetically.
    entries.sort_by(|a, b| {
        if a.name == ".." {
            return std::cmp::Ordering::Less;
        }
        if b.name == ".." {
            return std::cmp::Ordering::Greater;
        }
        match (a.is_dir, b.is_dir) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
        }
    });

    Ok(entries)
}

/// The roots the local file system can be browsed from: every drive letter on
/// Windows, where `..` stops at the drive the pane is on, and `/` elsewhere.
pub fn local_roots() -> Vec<String> {
    #[cfg(windows)]
    {
        // SAFETY: GetLogicalDrives takes no arguments and only returns a bitmask.
        let mask = unsafe { windows_sys::Win32::Storage::FileSystem::GetLogicalDrives() };
        drive_roots(mask)
    }
    #[cfg(not(windows))]
    {
        vec!["/".to_string()]
    }
}

/// `C:\`-style roots for the drives set in `mask` (bit 0 is `A:`).
#[cfg_attr(not(windows), allow(dead_code))]
fn drive_roots(mask: u32) -> Vec<String> {
    (b'A'..=b'Z')
        .enumerate()
        .filter(|(bit, _)| mask & (1 << bit) != 0)
        .map(|(_, letter)| format!("{}:\\", letter as char))
        .collect()
}

/// Reads up to 4 096 bytes from a local file and returns them as a UTF-8 string.
///
/// Non-UTF-8 bytes are replaced with the Unicode replacement character.
///
/// # Errors
/// Returns an error if the file cannot be opened or read.
pub async fn preview_local_file(path: &str) -> anyhow::Result<String> {
    let mut file = tokio::fs::File::open(path)
        .await
        .context("open local file for preview")?;
    let mut buf = Vec::new();
    let mut chunk = vec![0u8; 32 * 1024];
    while buf.len() < MAX_PREVIEW_FILE_BYTES {
        let remaining = MAX_PREVIEW_FILE_BYTES - buf.len();
        let to_read = remaining.min(chunk.len());
        let n = file
            .read(&mut chunk[..to_read])
            .await
            .context("read local preview bytes")?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    Ok(decode_preview_bytes(buf))
}

/// Reads a full local UTF-8 text file (up to `MAX_EDIT_FILE_BYTES`) for inline editing,
/// returning both the text and its version fingerprint for optimistic conflict detection.
///
/// # Errors
/// Returns an error if the file cannot be read, exceeds 1 MiB, contains NUL bytes,
/// or is not valid UTF-8.
pub async fn read_local_text_file(path: &str) -> anyhow::Result<EditableTextFile> {
    let mut file = tokio::fs::File::open(path)
        .await
        .context("open local file for editing")?;
    let mtime = file
        .metadata()
        .await
        .ok()
        .and_then(|meta| unix_secs(meta.modified()));
    let mut buf = Vec::new();
    let mut chunk = vec![0u8; 32 * 1024];
    loop {
        let n = file.read(&mut chunk).await.context("read local file")?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if buf.len() > MAX_EDIT_FILE_BYTES {
            anyhow::bail!("File exceeds the 1 MiB online editing limit");
        }
    }
    let size = buf.len() as u64;
    let digest = sha256_hex(&buf);
    let content = decode_editable_text(buf)?;
    Ok(EditableTextFile {
        content,
        version: EditableFileVersion {
            size,
            mtime,
            digest,
        },
    })
}

/// Overwrites a local UTF-8 text file from inline editing (up to `MAX_EDIT_FILE_BYTES`).
/// When `expected_version` is `Some`, fails with [`WriteTextError::Conflict`] if the
/// file changed on disk since it was loaded.
pub async fn write_local_text_file(
    path: &str,
    content: &str,
    expected_version: Option<EditableFileVersion>,
) -> Result<(), WriteTextError> {
    if content.len() > MAX_EDIT_FILE_BYTES {
        return Err(WriteTextError::Other(
            "File exceeds the 1 MiB online editing limit".to_string(),
        ));
    }
    let path = PathBuf::from(path);
    let content = content.to_owned();
    tokio::task::spawn_blocking(move || -> Result<(), WriteTextError> {
        use std::io::Write;
        let map_err = |e: anyhow::Error| WriteTextError::Other(format!("{e:#}"));

        let (target, permissions) = match std::fs::canonicalize(&path) {
            Ok(target) => {
                let metadata = target
                    .metadata()
                    .context("stat local file")
                    .map_err(map_err)?;
                if !metadata.is_file() {
                    return Err(WriteTextError::Other(
                        "Only regular files can be edited online".to_string(),
                    ));
                }
                if let Some(expected) = expected_version.as_ref() {
                    let current_size = metadata.len();
                    let current_mtime = unix_secs(metadata.modified());
                    if version_meta_changed(expected, current_size, current_mtime) {
                        return Err(WriteTextError::Conflict);
                    }
                    if needs_digest_verification(expected, current_mtime) {
                        let live = std::fs::read(&target)
                            .context("verify local file contents")
                            .map_err(map_err)?;
                        if sha256_hex(&live) != expected.digest {
                            return Err(WriteTextError::Conflict);
                        }
                    }
                }
                std::fs::OpenOptions::new()
                    .write(true)
                    .open(&target)
                    .context("check local file is writable")
                    .map_err(map_err)?;
                (target, Some(metadata.permissions()))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if expected_version.is_some() {
                    return Err(WriteTextError::Conflict);
                }
                (path, None)
            }
            Err(error) => {
                return Err(WriteTextError::Other(format!(
                    "{:#}",
                    anyhow::Error::from(error).context("resolve local file")
                )));
            }
        };
        let directory = target
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let mut staged = tempfile::NamedTempFile::new_in(directory)
            .context("create temporary local file")
            .map_err(map_err)?;
        staged
            .write_all(content.as_bytes())
            .context("write temporary local file")
            .map_err(map_err)?;
        if let Some(permissions) = permissions {
            staged
                .as_file()
                .set_permissions(permissions)
                .context("preserve local file permissions")
                .map_err(map_err)?;
        }
        staged
            .as_file()
            .sync_all()
            .context("flush temporary local file")
            .map_err(map_err)?;
        staged
            .persist(target)
            .context("replace local file")
            .map_err(map_err)?;
        Ok(())
    })
    .await
    .map_err(|e| WriteTextError::Other(format!("local file save task failed: {e}")))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::Bytes;
    use russh_sftp::protocol::{Attrs, Data, ExtendedReply, Handle, Packet, Read, Version};
    use tokio::io::{duplex, DuplexStream};

    async fn recv_packet(stream: &mut DuplexStream) -> Packet {
        let len = stream.read_u32().await.expect("SFTP packet length");
        let mut buf = vec![0; len as usize];
        stream.read_exact(&mut buf).await.expect("SFTP packet");
        Packet::try_from(&mut Bytes::from(buf)).expect("decode SFTP packet")
    }

    async fn send_packet(stream: &mut DuplexStream, packet: impl Into<Packet>) {
        let buf = Bytes::try_from(packet.into()).expect("encode SFTP packet");
        stream.write_all(&buf).await.expect("send SFTP packet");
    }

    async fn recv_read(stream: &mut DuplexStream) -> Read {
        let Packet::Read(read) = recv_packet(stream).await else {
            panic!("expected an SFTP read");
        };
        read
    }

    #[test]
    fn drive_roots_follow_the_mask() {
        assert_eq!(drive_roots(0b1100), ["C:\\", "D:\\"]);
        assert_eq!(drive_roots(1 | 1 << 25), ["A:\\", "Z:\\"]);
        assert!(drive_roots(0).is_empty());
    }

    fn no_cancel(cancels: &Cancels) -> Cancel<'_> {
        Cancel {
            cancels,
            sent: 0,
            transfer_id: None,
        }
    }

    fn attrs(permissions: u32, size: u64) -> FileAttributes {
        FileAttributes {
            permissions: Some(permissions),
            size: Some(size),
            ..FileAttributes::empty()
        }
    }

    #[tokio::test]
    async fn local_listing_carries_modification_time() {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::write(dir.path().join("a.txt"), b"hello").expect("write scratch file");

        let entries = list_local_dir(&dir.path().to_string_lossy())
            .await
            .expect("list scratch dir");
        let file = entries
            .iter()
            .find(|e| e.name == "a.txt")
            .expect("file listed");
        assert_eq!(file.size, 5);
        assert!(!file.is_dir);
        assert!(file.modified.is_some_and(|t| t > 0));
        let parent = entries.first().expect("parent entry");
        assert_eq!(parent.name, "..");
        assert!(parent.modified.is_none());
    }

    #[tokio::test]
    async fn the_local_plan_maps_files_and_folders_and_reports_the_rest() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let dir = tmp.path();
        std::fs::create_dir_all(dir.join("sub").join("deep")).expect("create scratch tree");
        std::fs::write(dir.join("a.txt"), b"abc").expect("write scratch file");
        std::fs::write(dir.join("sub").join("deep").join("b.bin"), b"hello")
            .expect("write scratch file");
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir, dir.join("sub").join("loop")).expect("symlink");
            std::os::unix::net::UnixListener::bind(dir.join("sock")).expect("socket");
        }

        let cancels = Cancels::default();
        let mut skipped = Skipped::default();
        let root = dir.to_str().expect("utf-8 temp dir");
        let plan = plan_local_tree(
            root,
            Some(0o750),
            "/srv/up",
            &no_cancel(&cancels),
            &mut skipped,
        )
        .await
        .expect("plan tree");
        assert_eq!(plan.dirs[0].dst, "/srv/up");
        assert_eq!(plan.dirs[0].mode, Some(0o750));
        let mut dirs: Vec<_> = plan.dirs.iter().map(|d| d.dst.as_str()).collect();
        dirs.sort();
        assert_eq!(dirs, ["/srv/up", "/srv/up/sub", "/srv/up/sub/deep"]);
        // Parents come before their children, so creating in order never fails.
        let sub = plan.dirs.iter().position(|d| d.dst == "/srv/up/sub");
        let deep = plan.dirs.iter().position(|d| d.dst == "/srv/up/sub/deep");
        assert!(sub < deep);
        let mut files: Vec<_> = plan
            .files
            .iter()
            .map(|f| (f.dst.as_str(), f.size, f.mode.is_some()))
            .collect();
        files.sort();
        let moded = cfg!(unix);
        assert_eq!(
            files,
            [
                ("/srv/up/a.txt", 3, moded),
                ("/srv/up/sub/deep/b.bin", 5, moded)
            ]
        );
        assert_eq!(plan.total(), 8);
        // The link back up and the socket are left out, and said so.
        assert_eq!(skipped.count, if cfg!(unix) { 2 } else { 0 });
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn a_local_name_that_is_not_utf8_is_reported_not_fatal() {
        use std::os::unix::ffi::OsStrExt;
        let tmp = tempfile::tempdir().expect("tempdir");
        std::fs::write(tmp.path().join("ok.txt"), b"ok").expect("write");
        let bad = std::ffi::OsStr::from_bytes(b"bad\xff.txt");
        std::fs::write(tmp.path().join(bad), b"bad").expect("write");

        let cancels = Cancels::default();
        let mut skipped = Skipped::default();
        let root = tmp.path().to_str().expect("utf-8 temp dir");
        let plan = plan_local_tree(root, None, "/up", &no_cancel(&cancels), &mut skipped)
            .await
            .expect("plan tree");
        assert_eq!(plan.files.len(), 1);
        assert_eq!(plan.files[0].dst, "/up/ok.txt");
        let err = skipped.into_result().expect_err("the bad name is reported");
        assert!(
            err.to_string().ends_with("': name is not valid UTF-8"),
            "{err}"
        );
    }

    /// A remote file system: folder -> listing. A folder not in it cannot be read.
    fn fake_server(
        tree: Vec<(&'static str, Vec<(&'static str, FileAttributes)>)>,
    ) -> impl FnMut(String) -> std::future::Ready<anyhow::Result<Vec<(String, FileAttributes)>>>
    {
        move |dir| {
            let listing = tree
                .iter()
                .find(|(path, _)| *path == dir)
                .map(|(_, entries)| {
                    entries
                        .iter()
                        .map(|(name, attrs)| (name.to_string(), attrs.clone()))
                        .collect()
                });
            std::future::ready(listing.ok_or_else(|| anyhow::anyhow!("Permission denied")))
        }
    }

    #[tokio::test]
    async fn the_remote_plan_maps_a_tree_and_reports_what_it_leaves_out() {
        let server = fake_server(vec![
            (
                "/srv/app",
                vec![
                    ("run.sh", attrs(0o100_755, 3)),
                    ("conf", attrs(0o40_700, 0)),
                    ("current", attrs(0o120_777, 0)),
                    ("fifo", attrs(0o10_644, 0)),
                    ("a/b", attrs(0o100_644, 1)),
                ],
            ),
            (
                "/srv/app/conf",
                vec![
                    ("app.toml", attrs(0o100_600, 5)),
                    ("locked", attrs(0o40_000, 0)),
                ],
            ),
        ]);
        let dst = Path::new("dl").join("app");
        let cancels = Cancels::default();
        let mut skipped = Skipped::default();
        let plan = plan_remote_tree(
            server,
            "/srv/app",
            Some(0o755),
            &dst,
            &no_cancel(&cancels),
            &mut skipped,
        )
        .await
        .expect("plan tree");

        let local = |rel: &[&str]| {
            rel.iter()
                .fold(dst.clone(), |p, part| p.join(part))
                .to_string_lossy()
                .into_owned()
        };
        let dirs: Vec<_> = plan.dirs.iter().map(|d| (d.dst.clone(), d.mode)).collect();
        assert_eq!(
            dirs,
            [(local(&[]), Some(0o755)), (local(&["conf"]), Some(0o700))]
        );
        assert_eq!(
            plan.files,
            [
                Planned {
                    src: "/srv/app/run.sh".into(),
                    dst: local(&["run.sh"]),
                    size: 3,
                    mode: Some(0o755),
                },
                Planned {
                    src: "/srv/app/conf/app.toml".into(),
                    dst: local(&["conf", "app.toml"]),
                    size: 5,
                    mode: Some(0o600),
                },
            ]
        );
        // The symlink, the FIFO, the name with a separator and the unreadable folder:
        // left out, counted, and the first one named.
        assert_eq!(skipped.count, 4);
        let err = skipped.into_result().expect_err("skips are reported");
        assert_eq!(
            err.to_string(),
            "4 items skipped or failed, first '/srv/app/current': symbolic link, not followed"
        );
    }

    #[test]
    fn sizes_a_server_makes_up_do_not_overflow_the_total() {
        let file = |size| Planned {
            src: String::new(),
            dst: String::new(),
            size,
            mode: None,
        };
        let plan = TreePlan {
            dirs: Vec::new(),
            files: vec![file(u64::MAX), file(2)],
        };
        assert_eq!(plan.total(), u64::MAX);
    }

    #[tokio::test]
    async fn the_remote_plan_stops_at_the_depth_cap() {
        // A server that makes up one more folder at every level.
        let server = |_dir: String| {
            std::future::ready(anyhow::Ok(vec![("d".to_string(), attrs(0o40_755, 0))]))
        };
        let cancels = Cancels::default();
        let mut skipped = Skipped::default();
        let plan = plan_remote_tree(
            server,
            "/x",
            None,
            Path::new("dl"),
            &no_cancel(&cancels),
            &mut skipped,
        )
        .await
        .expect("plan tree");
        assert_eq!(plan.dirs.len(), MAX_DEPTH + 1);
        let err = skipped.into_result().expect_err("the cut is reported");
        assert!(err
            .to_string()
            .starts_with("1 item skipped or failed, first '/x/d/d/"));
        assert!(err.to_string().ends_with("/d': nested too deep"), "{err}");
    }

    #[tokio::test]
    async fn planning_stops_at_the_next_folder_once_cancelled() {
        let cancels = Cancels::default();
        let server = |_dir: String| {
            cancels.bump();
            std::future::ready(anyhow::Ok(vec![("d".to_string(), attrs(0o40_755, 0))]))
        };
        let mut skipped = Skipped::default();
        let err = plan_remote_tree(
            server,
            "/x",
            None,
            Path::new("dl"),
            &no_cancel(&cancels),
            &mut skipped,
        )
        .await
        .expect_err("cancelled");
        assert!(err.is::<Cancelled>());
        assert_eq!(cancels.count(), 1, "one folder read, no more");
    }

    #[tokio::test]
    async fn a_cancel_stops_a_listing_that_never_ends() {
        let cancels = Cancels::default();
        // A server that keeps the first listing going.
        let server =
            |_dir: String| std::future::pending::<anyhow::Result<Vec<(String, FileAttributes)>>>();
        let cancel = no_cancel(&cancels);
        let mut skipped = Skipped::default();
        let plan = plan_remote_tree(server, "/x", None, Path::new("dl"), &cancel, &mut skipped);
        let press_cancel = async {
            cancels.bump();
            std::future::pending::<()>().await
        };
        let stopped = time::timeout(Duration::from_secs(5), async {
            tokio::select! {
                biased;
                result = plan => result,
                () = press_cancel => unreachable!("never ends"),
            }
        })
        .await
        .expect("planning stopped");
        assert!(stopped.expect_err("cancelled").is::<Cancelled>());
    }

    #[test]
    fn skips_are_counted_and_the_first_reason_kept_whole() {
        assert!(Skipped::default().into_result().is_ok());

        let mut skipped = Skipped::default();
        let cause = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        let err = anyhow::Error::from(cause).context("open remote file for download");
        skipped.add("/srv/a", format_args!("{err:#}"));
        let one = format!(
            "1 item skipped or failed, first '/srv/a': open remote file for download: {}",
            std::io::Error::from(std::io::ErrorKind::PermissionDenied)
        );
        let mut again = Skipped::default();
        again.add("/srv/a", format_args!("{err:#}"));
        assert_eq!(again.into_result().expect_err("one").to_string(), one);

        skipped.add("/srv/b", "symbolic link, not followed");
        assert_eq!(
            skipped.into_result().expect_err("two").to_string(),
            one.replacen("1 item", "2 items", 1)
        );
    }

    #[test]
    fn a_cancel_stops_what_was_sent_before_it_and_a_closed_manager_stops_all() {
        let (cmd_tx, mut cmd_rx) = mpsc::channel(8);
        let (list_tx, mut list_rx) = watch::channel(None);
        let (stat_tx, _stat_rx) = mpsc::channel(8);
        let manager = SftpManager {
            cmd_tx,
            list_tx,
            stat_tx,
            cancels: Arc::default(),
        };
        let cancels = Arc::clone(&manager.cancels);
        let cancelled = |sent| {
            Cancel {
                cancels: &cancels,
                sent,
                transfer_id: None,
            }
            .check()
            .is_err_and(|e| e.is::<Cancelled>())
        };

        manager.send(SftpCommand::Delete("/before".into()));
        manager.send(SftpCommand::ListDir("/before".into()));
        manager.cancel();
        manager.send(SftpCommand::Delete("/after".into()));
        manager.send(SftpCommand::ListDir("/after".into()));
        let (before, _) = cmd_rx.try_recv().expect("queued");
        let (after, _) = cmd_rx.try_recv().expect("queued");
        assert!(cancelled(before));
        assert!(!cancelled(after));
        assert!(
            cmd_rx.try_recv().is_err(),
            "directory reads have their own queue"
        );
        assert_eq!(list_rx.borrow_and_update().as_deref(), Some("/after"));

        manager.disconnect();
        assert!(cancelled(after));
        assert!(matches!(
            cmd_rx.try_recv(),
            Ok((_, SftpCommand::Disconnect))
        ));
    }

    #[tokio::test]
    async fn a_large_download_pipelines_reads_and_writes_short_and_reordered_replies_in_order() {
        let settings = SftpConfig {
            download_chunk_kib: 128,
            download_concurrency: 2,
            ..SftpConfig::default()
        };
        let chunk = 96 * 1024;
        let size = chunk * 2 + 17;
        let data: Vec<u8> = (0..size + 19).map(|offset| (offset % 251) as u8).collect();
        let tmp = tempfile::tempdir().expect("tempdir");
        let path = tmp.path().join("file.bin");
        let file = Planned {
            src: "/file.bin".into(),
            dst: path.to_str().expect("utf-8 temp dir").into(),
            size: size as u64,
            mode: None,
        };
        let (client, mut server) = duplex(512 * 1024);
        let (tx, _rx) = mpsc::channel(8);
        let cancels = Cancels::default();

        let download = async {
            let channel = TransferChannel::new(client, settings)
                .await
                .expect("channel");
            assert_eq!(channel.read_bytes, chunk as u32);
            let mut progress = Progress::start(1, file.size, &tx).await;
            download_in_parallel(
                &channel,
                &file,
                &mut progress,
                &no_cancel(&cancels),
                settings,
            )
            .await
            .expect("downloaded");
            assert_eq!(progress.done, data.len() as u64);
        };
        let responses = async {
            assert!(matches!(recv_packet(&mut server).await, Packet::Init(_)));
            let mut version = Version::new();
            version
                .extensions
                .insert(russh_sftp::extensions::LIMITS.into(), "1".into());
            send_packet(&mut server, version).await;
            let Packet::Extended(limits) = recv_packet(&mut server).await else {
                panic!("expected limits request");
            };
            let limits_data = [256 * 1024u64, chunk as u64, 256 * 1024, 1]
                .into_iter()
                .flat_map(u64::to_be_bytes)
                .collect();
            send_packet(
                &mut server,
                ExtendedReply {
                    id: limits.id,
                    data: limits_data,
                },
            )
            .await;
            let Packet::Open(open) = recv_packet(&mut server).await else {
                panic!("expected an SFTP open");
            };
            send_packet(
                &mut server,
                Handle {
                    id: open.id,
                    handle: "file".into(),
                },
            )
            .await;

            // The test cannot continue until both reads have arrived. A serial
            // implementation would wait for the first reply and time out here.
            let first = recv_read(&mut server).await;
            let second = recv_read(&mut server).await;
            assert_eq!((first.offset, first.len), (0, chunk as u32));
            assert_eq!((second.offset, second.len), (chunk as u64, chunk as u32));
            send_packet(
                &mut server,
                Data {
                    id: second.id,
                    data: data[chunk..chunk * 2].to_vec(),
                },
            )
            .await;
            send_packet(
                &mut server,
                Data {
                    id: first.id,
                    data: data[..11].to_vec(),
                },
            )
            .await;
            let rest = recv_read(&mut server).await;
            assert_eq!((rest.offset, rest.len), (11, chunk as u32 - 11));
            send_packet(
                &mut server,
                Data {
                    id: rest.id,
                    data: data[11..chunk].to_vec(),
                },
            )
            .await;

            let last = recv_read(&mut server).await;
            assert_eq!((last.offset, last.len), ((chunk * 2) as u64, 17));
            send_packet(
                &mut server,
                Data {
                    id: last.id,
                    data: data[chunk * 2..size].to_vec(),
                },
            )
            .await;
            let grown = recv_read(&mut server).await;
            assert_eq!(grown.offset, size as u64);
            send_packet(
                &mut server,
                Data {
                    id: grown.id,
                    data: data[size..].to_vec(),
                },
            )
            .await;
            let eof = recv_read(&mut server).await;
            assert_eq!(eof.offset, data.len() as u64);
            send_packet(&mut server, Packet::error(eof.id, StatusCode::Eof)).await;
            let Packet::Close(close) = recv_packet(&mut server).await else {
                panic!("expected close after download");
            };
            send_packet(&mut server, Packet::error(close.id, StatusCode::Ok)).await;
        };
        time::timeout(Duration::from_secs(5), async {
            tokio::join!(download, responses)
        })
        .await
        .expect("download completed without waiting for each separate round trip");
        assert_eq!(std::fs::read(path).expect("downloaded bytes"), data);
    }

    #[tokio::test]
    async fn browsing_completes_even_when_a_download_has_a_stalled_read() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let path = tmp.path().join("file.bin");
        let (client, mut server) = duplex(64 * 1024);
        let (read_started, wait_for_read) = tokio::sync::oneshot::channel();
        let (tx, mut rx) = mpsc::channel(8);

        let session = async {
            let sftp = SftpSession::new(client).await.expect("open SFTP");
            let manager = SftpManager::start(
                None,
                None,
                None,
                sftp,
                tx,
                "test".into(),
                SftpConfig::default(),
            );
            assert!(matches!(
                rx.recv().await,
                Some(CoreEvent::SftpConnected { .. })
            ));
            manager.send(SftpCommand::Download {
                remote: "/file.bin".into(),
                local: path.to_str().expect("utf-8 temp dir").into(),
                transfer_id: 1,
            });
            wait_for_read.await.expect("read in flight");
            manager.send(SftpCommand::ListDir("/some/folder".into()));
            assert!(matches!(
                rx.recv().await,
                Some(CoreEvent::FileTransferProgress(1, 0, _))
            ));
            let Some(CoreEvent::FileDirListed { path, entries }) = rx.recv().await else {
                panic!("browse result must arrive without completing the download");
            };
            assert_eq!(path, "/some/folder");
            assert_eq!(entries[0].path, "/some", "the parent row is available");
            manager.cancel();
            assert!(matches!(
                rx.recv().await,
                Some(CoreEvent::SftpOpDone { result: Err(reason) }) if reason == "Transfer cancelled"
            ));
            manager.disconnect();
        };
        let responses = async {
            assert!(matches!(recv_packet(&mut server).await, Packet::Init(_)));
            send_packet(&mut server, Version::new()).await;
            let Packet::Stat(stat) = recv_packet(&mut server).await else {
                panic!("expected stat");
            };
            send_packet(
                &mut server,
                Attrs {
                    id: stat.id,
                    attrs: attrs(0o100_644, 1024),
                },
            )
            .await;
            let Packet::Open(open) = recv_packet(&mut server).await else {
                panic!("expected download open");
            };
            send_packet(
                &mut server,
                Handle {
                    id: open.id,
                    handle: "file".into(),
                },
            )
            .await;
            let _stalled = recv_read(&mut server).await;
            read_started.send(()).expect("observed");

            let Packet::OpenDir(dir) = recv_packet(&mut server).await else {
                panic!("expected directory request while the file read is outstanding");
            };
            assert_eq!(dir.path, "/some/folder");
            send_packet(
                &mut server,
                Handle {
                    id: dir.id,
                    handle: "directory".into(),
                },
            )
            .await;
            let Packet::ReadDir(dir) = recv_packet(&mut server).await else {
                panic!("expected readdir");
            };
            send_packet(&mut server, Packet::error(dir.id, StatusCode::Eof)).await;
            let Packet::Close(close) = recv_packet(&mut server).await else {
                panic!("expected directory close");
            };
            assert_eq!(close.handle, "directory");
            send_packet(&mut server, Packet::error(close.id, StatusCode::Ok)).await;
        };
        time::timeout(Duration::from_secs(5), async {
            tokio::join!(session, responses)
        })
        .await
        .expect("listing and cancellation did not wait for the stalled download");
        assert!(!path.exists(), "cancelled download leaves no partial file");
    }

    /// Hands out `data` in one read and cancels the transfer as it does.
    struct CancellingReader<'a> {
        data: &'a [u8],
        cancels: &'a Cancels,
    }

    impl AsyncRead for CancellingReader<'_> {
        fn poll_read(
            mut self: std::pin::Pin<&mut Self>,
            _: &mut std::task::Context<'_>,
            buf: &mut tokio::io::ReadBuf<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            let n = self.data.len().min(buf.remaining());
            buf.put_slice(&self.data[..n]);
            self.data = &self.data[n..];
            self.cancels.bump();
            std::task::Poll::Ready(Ok(()))
        }
    }

    #[tokio::test]
    async fn a_cancelled_download_removes_the_part_it_wrote() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let local = tmp.path().join("part.bin");
        let cancels = Cancels::default();
        let (tx, _rx) = mpsc::channel(8);
        let mut progress = Progress::start(1, 100, &tx).await;
        let source = CancellingReader {
            data: b"the first chunk of many",
            cancels: &cancels,
        };

        let local_str = local.to_str().expect("utf-8 temp dir");
        let err = write_local(source, local_str, None, &mut progress, &no_cancel(&cancels))
            .await
            .expect_err("cancelled");
        assert!(err.is::<Cancelled>());
        assert_eq!(progress.done, 23, "the chunk was written before the cancel");
        assert!(!local.exists(), "the partial file is gone");
    }

    #[tokio::test]
    async fn a_cancel_before_the_first_byte_leaves_the_local_file_alone() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let local = tmp.path().join("keep.txt");
        std::fs::write(&local, "the user's own").expect("write");
        let cancels = Cancels::default();
        let cancel = no_cancel(&cancels);
        cancels.bump();
        let (tx, _rx) = mpsc::channel(8);
        let mut progress = Progress::start(1, 100, &tx).await;

        let local_str = local.to_str().expect("utf-8 temp dir");
        let err = write_local(&b"new"[..], local_str, None, &mut progress, &cancel)
            .await
            .expect_err("cancelled");
        assert!(err.is::<Cancelled>());
        assert_eq!(
            std::fs::read(&local).expect("still there"),
            b"the user's own"
        );
    }

    /// Hands out `data` once, then stalls like a server that stopped answering, or
    /// fails like a dropped connection.
    struct StoppingReader<'a> {
        data: &'a [u8],
        fail: bool,
    }

    impl AsyncRead for StoppingReader<'_> {
        fn poll_read(
            mut self: std::pin::Pin<&mut Self>,
            _: &mut std::task::Context<'_>,
            buf: &mut tokio::io::ReadBuf<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            if self.data.is_empty() {
                return if self.fail {
                    std::task::Poll::Ready(Err(std::io::ErrorKind::ConnectionReset.into()))
                } else {
                    std::task::Poll::Pending
                };
            }
            let n = self.data.len().min(buf.remaining());
            buf.put_slice(&self.data[..n]);
            self.data = &self.data[n..];
            std::task::Poll::Ready(Ok(()))
        }
    }

    #[tokio::test]
    async fn a_cancel_stops_a_download_the_server_stalled() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let local = tmp.path().join("stalled.bin");
        let cancels = Cancels::default();
        let cancel = no_cancel(&cancels);
        let (tx, _rx) = mpsc::channel(8);
        let mut progress = Progress::start(1, 100, &tx).await;
        let source = StoppingReader {
            data: b"a first chunk",
            fail: false,
        };

        let local_str = local.to_str().expect("utf-8 temp dir");
        let copy = write_local(source, local_str, None, &mut progress, &cancel);
        let press_cancel = async {
            time::sleep(Duration::from_millis(50)).await;
            cancels.bump();
            std::future::pending::<()>().await
        };
        let err = time::timeout(Duration::from_secs(5), async {
            tokio::select! {
                biased;
                result = copy => result,
                () = press_cancel => unreachable!("never ends"),
            }
        })
        .await
        .expect("the cancel did not wait for the server")
        .expect_err("cancelled");
        assert!(err.is::<Cancelled>());
        assert!(!local.exists(), "the partial file is gone");
    }

    #[tokio::test]
    async fn a_download_that_breaks_off_leaves_no_partial_file() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let local = tmp.path().join("cut.bin");
        let cancels = Cancels::default();
        let (tx, _rx) = mpsc::channel(8);
        let mut progress = Progress::start(1, 100, &tx).await;
        let source = StoppingReader {
            data: b"a first chunk",
            fail: true,
        };

        let local_str = local.to_str().expect("utf-8 temp dir");
        let err = write_local(source, local_str, None, &mut progress, &no_cancel(&cancels))
            .await
            .expect_err("broke off");
        assert!(!err.is::<Cancelled>());
        assert!(!local.exists(), "no cut-off file passes for the whole one");
    }

    /// The ticks sent so far, as (done, total).
    fn ticks(rx: &mut mpsc::Receiver<CoreEvent>) -> Vec<(u64, u64)> {
        let mut ticks = Vec::new();
        while let Ok(event) = rx.try_recv() {
            if let CoreEvent::FileTransferProgress(_, done, total) = event {
                ticks.push((done, total));
            }
        }
        ticks
    }

    #[tokio::test(start_paused = true)]
    async fn progress_ticks_are_throttled_but_keep_the_start_and_the_end() {
        let (tx, mut rx) = mpsc::channel(64);
        let mut progress = Progress::start(1, 1_000, &tx).await;
        for _ in 0..50 {
            progress.advance(10).await;
        }
        // The start, then the first bytes; the rest of the burst waits its turn.
        assert_eq!(ticks(&mut rx), [(0, 1_000), (10, 1_000)]);

        time::advance(PROGRESS_INTERVAL).await;
        progress.advance(10).await;
        assert_eq!(ticks(&mut rx), [(510, 1_000)]);

        // Reaching the total goes out at once, however soon after the last tick.
        progress.advance(490).await;
        assert_eq!(ticks(&mut rx), [(1_000, 1_000)]);
        progress.flush().await;
        assert!(ticks(&mut rx).is_empty(), "nothing new to tell");
    }

    #[tokio::test(start_paused = true)]
    async fn a_transfer_that_ends_short_of_its_total_still_reports_its_last_count() {
        let (tx, mut rx) = mpsc::channel(64);
        let mut progress = Progress::start(1, 1_000, &tx).await;
        progress.advance(10).await;
        progress.advance(300).await;
        assert_eq!(ticks(&mut rx), [(0, 1_000), (10, 1_000)]);
        progress.flush().await;
        assert_eq!(ticks(&mut rx), [(310, 1_000)]);
    }

    #[cfg(unix)]
    fn mode_of(path: &Path) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(path).expect("stat").permissions().mode() & 0o777
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_download_keeps_the_source_mode() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let cancels = Cancels::default();
        let (tx, _rx) = mpsc::channel(8);
        let mut progress = Progress::start(1, 10, &tx).await;

        let script = tmp.path().join("run.sh");
        let script_str = script.to_str().expect("utf-8 temp dir");
        write_local(
            &b"#!/bin/sh\n"[..],
            script_str,
            Some(0o755),
            &mut progress,
            &no_cancel(&cancels),
        )
        .await
        .expect("written");
        assert_eq!(std::fs::read(&script).expect("read"), b"#!/bin/sh\n");
        // The umask may take group and other bits, never the owner's.
        assert_eq!(mode_of(&script) & 0o700, 0o700);

        // A read-only folder still gets the owner's access, to be filled.
        let dir = tmp.path().join("ro");
        create_local_dir(dir.to_str().expect("utf-8"), Some(0o500))
            .await
            .expect("created");
        assert_eq!(mode_of(&dir) & 0o700, 0o700);
        // An existing folder is merged into.
        create_local_dir(dir.to_str().expect("utf-8"), Some(0o755))
            .await
            .expect("merged");
    }

    /// An SFTP session on this machine's own files through OpenSSH's sftp-server, run
    /// with `args`, where one is installed.
    #[cfg(unix)]
    async fn local_sftp(args: &[&str]) -> Option<russh_sftp::client::SftpSession> {
        russh_sftp::client::SftpSession::new(local_sftp_pipes(args)?)
            .await
            .ok()
    }

    #[cfg(unix)]
    fn local_sftp_pipes(
        args: &[&str],
    ) -> Option<impl AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static> {
        let server = [
            "/usr/lib/openssh/sftp-server",
            "/usr/libexec/openssh/sftp-server",
            "/usr/libexec/sftp-server",
        ]
        .into_iter()
        .find(|path| Path::new(path).exists())?;
        let mut child = tokio::process::Command::new(server)
            .args(args)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .ok()?;
        // The server exits once the session drops its end of the pipes.
        Some(tokio::io::join(child.stdout.take()?, child.stdin.take()?))
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn remote_edit_replaces_content_and_preserves_mode() {
        use std::os::unix::fs::PermissionsExt;
        let (Some(sftp), Some(pipes)) = (local_sftp(&[]).await, local_sftp_pipes(&[])) else {
            eprintln!("no sftp-server on this machine; skipped");
            return;
        };
        let raw = RawSftpSession::new(pipes);
        let version = raw.init().await.expect("open SFTP save channel");
        assert_eq!(
            version.extensions.get(POSIX_RENAME).map(String::as_str),
            Some("1")
        );
        let dir = tempfile::tempdir().expect("tempdir");
        let target = dir.path().join("app.yml");
        std::fs::write(&target, "old").expect("write target");
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o751))
            .expect("set target mode");
        write_remote_text_atomically(&sftp, &raw, target.to_str().unwrap(), b"new", None)
            .await
            .expect("save edited text");
        assert_eq!(std::fs::read(&target).expect("read target"), b"new");
        assert_eq!(mode_of(&target), 0o751);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn remote_edit_preserves_original_if_replacement_is_rejected() {
        let (Some(sftp), Some(pipes)) = (
            local_sftp(&[]).await,
            local_sftp_pipes(&["-P", "posix-rename"]),
        ) else {
            eprintln!("no sftp-server on this machine; skipped");
            return;
        };
        let raw = RawSftpSession::new(pipes);
        raw.init().await.expect("open SFTP save channel");
        let dir = tempfile::tempdir().expect("tempdir");
        let target = dir.path().join("app.yml");
        std::fs::write(&target, "old").expect("write target");
        let result =
            write_remote_text_atomically(&sftp, &raw, target.to_str().unwrap(), b"new", None).await;
        match result.unwrap_err() {
            WriteTextError::Other(msg) => assert!(msg.contains("replace remote file"), "{msg}"),
            WriteTextError::Conflict => panic!("unexpected conflict"),
        }
        assert_eq!(std::fs::read(&target).expect("read target"), b"old");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_folder_round_trips_through_sftp_with_its_modes_and_skips_reported() {
        use std::os::unix::fs::PermissionsExt;
        let Some(sftp) = local_sftp(&[]).await else {
            eprintln!("no sftp-server on this machine; skipped");
            return;
        };
        let tmp = tempfile::tempdir().expect("tempdir");
        let path = |rel: &str| tmp.path().join(rel);
        let str_of = |p: &Path| p.to_str().expect("utf-8 temp dir").to_string();
        let set_mode = |p: PathBuf, mode| {
            std::fs::set_permissions(p, std::fs::Permissions::from_mode(mode)).expect("chmod")
        };
        std::fs::create_dir_all(path("src/private")).expect("mkdir");
        std::fs::write(path("src/run.sh"), "#!/bin/sh\n").expect("write");
        set_mode(path("src/run.sh"), 0o755);
        std::fs::write(path("src/private/data.bin"), vec![7u8; 200_000]).expect("write");
        set_mode(path("src/private"), 0o700);
        std::os::unix::fs::symlink(path("src/run.sh"), path("src/link")).expect("symlink");

        let cancels = Cancels::default();
        let (tx, mut rx) = mpsc::channel(64);
        let err = do_upload(
            &str_of(&path("src")),
            &sftp,
            &str_of(&path("up")),
            1,
            &tx,
            &no_cancel(&cancels),
            TransferOptions::default(),
            &mut TransferChannelCache::default(),
        )
        .await
        .expect_err("the link is reported");
        let link = str_of(&path("src/link"));
        assert_eq!(
            err.to_string(),
            format!("1 item skipped or failed, first '{link}': symbolic link, not followed")
        );
        assert_eq!(
            std::fs::read(path("up/private/data.bin"))
                .expect("read")
                .len(),
            200_000
        );
        assert!(!path("up/link").exists());
        assert_eq!(
            mode_of(&path("up/run.sh")) & 0o700,
            0o700,
            "still executable"
        );
        assert_eq!(mode_of(&path("up/private")), 0o700, "still private");
        // The first tick (nothing done yet) marks the end of planning.
        assert!(matches!(
            rx.try_recv(),
            Ok(CoreEvent::FileTransferProgress(1, 0, 200_010))
        ));

        // Back down, into a folder that already holds one of the files.
        std::fs::create_dir_all(path("down")).expect("mkdir");
        std::fs::write(path("down/run.sh"), "old").expect("write");
        do_download(
            &sftp,
            &str_of(&path("up")),
            &str_of(&path("down")),
            2,
            &tx,
            &no_cancel(&cancels),
            TransferOptions::default(),
            &mut TransferChannelCache::default(),
        )
        .await
        .expect("downloaded");
        assert_eq!(
            std::fs::read(path("down/run.sh")).expect("read"),
            b"#!/bin/sh\n"
        );
        assert_eq!(
            std::fs::read(path("down/private/data.bin"))
                .expect("read")
                .len(),
            200_000
        );
        assert_eq!(mode_of(&path("down/private")), 0o700);

        // An unreadable folder is reported with the server's reason; the rest still
        // arrives. Root reads it anyway, so only a plain user can check this.
        set_mode(path("up/private"), 0o000);
        let readable = std::fs::read_dir(path("up/private")).is_ok();
        let result = do_download(
            &sftp,
            &str_of(&path("up")),
            &str_of(&path("again")),
            3,
            &tx,
            &no_cancel(&cancels),
            TransferOptions::default(),
            &mut TransferChannelCache::default(),
        )
        .await;
        set_mode(path("up/private"), 0o700);
        if !readable {
            let err = result.expect_err("the folder is reported");
            let private = str_of(&path("up/private"));
            assert!(
                err.to_string().starts_with(&format!(
                    "1 item skipped or failed, first '{private}': read remote dir: Permission denied"
                )),
                "{err}"
            );
            assert!(path("again/run.sh").exists());
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_cancelled_upload_removes_the_partial_remote_file() {
        let Some(sftp) = local_sftp(&[]).await else {
            eprintln!("no sftp-server on this machine; skipped");
            return;
        };
        let tmp = tempfile::tempdir().expect("tempdir");
        let src = tmp.path().join("big.bin");
        std::fs::write(&src, vec![1u8; 1_000_000]).expect("write");
        let dst = tmp.path().join("copy.bin");

        // One slot: the upload cannot run more than a chunk ahead of this watcher,
        // which cancels once the first chunk is out.
        let (tx, mut rx) = mpsc::channel(1);
        let cancels = Cancels::default();
        let cancel = no_cancel(&cancels);
        let mut channel_cache = TransferChannelCache::default();
        let upload = do_upload(
            src.to_str().expect("utf-8"),
            &sftp,
            dst.to_str().expect("utf-8"),
            1,
            &tx,
            &cancel,
            TransferOptions::default(),
            &mut channel_cache,
        );
        let watch = async {
            while let Some(CoreEvent::FileTransferProgress(_, done, _)) = rx.recv().await {
                if done > 0 {
                    cancels.bump();
                }
            }
        };
        let result = tokio::select! {
            result = upload => result,
            () = watch => unreachable!("the channel outlives the upload"),
        };
        assert!(result.expect_err("cancelled").is::<Cancelled>());
        assert!(!dst.exists(), "the partial file is gone");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_folder_uploads_to_a_server_that_will_not_set_modes() {
        let Some(sftp) = local_sftp(&["-P", "setstat"]).await else {
            eprintln!("no sftp-server on this machine; skipped");
            return;
        };
        let tmp = tempfile::tempdir().expect("tempdir");
        let path = |rel: &str| tmp.path().join(rel);
        let str_of = |rel: &str| path(rel).to_str().expect("utf-8 temp dir").to_string();
        std::fs::create_dir_all(path("src/a/b")).expect("mkdir");
        std::fs::write(path("src/a/b/f.txt"), "hello").expect("write");

        let cancels = Cancels::default();
        let cancel = no_cancel(&cancels);
        let (tx, _rx) = mpsc::channel(64);
        do_upload(
            &str_of("src"),
            &sftp,
            &str_of("up"),
            1,
            &tx,
            &cancel,
            TransferOptions::default(),
            &mut TransferChannelCache::default(),
        )
        .await
        .expect("uploaded");
        assert_eq!(std::fs::read(path("up/a/b/f.txt")).expect("read"), b"hello");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_read_only_file_is_replaced_by_the_next_transfer() {
        use std::os::unix::fs::PermissionsExt;
        let Some(sftp) = local_sftp(&[]).await else {
            eprintln!("no sftp-server on this machine; skipped");
            return;
        };
        let tmp = tempfile::tempdir().expect("tempdir");
        let path = |rel: &str| tmp.path().join(rel);
        let str_of = |rel: &str| path(rel).to_str().expect("utf-8 temp dir").to_string();
        std::fs::create_dir(path("src")).expect("mkdir");
        for (file, mode) in [("src/obj", 0o444), ("key", 0o400)] {
            std::fs::write(path(file), file).expect("write");
            std::fs::set_permissions(path(file), std::fs::Permissions::from_mode(mode))
                .expect("chmod");
        }

        let cancels = Cancels::default();
        let cancel = no_cancel(&cancels);
        let (tx, _rx) = mpsc::channel(64);
        for round in 0..2 {
            do_download(
                &sftp,
                &str_of("src"),
                &str_of("tree"),
                round,
                &tx,
                &cancel,
                TransferOptions::default(),
                &mut TransferChannelCache::default(),
            )
            .await
            .expect("folder downloaded");
            do_download(
                &sftp,
                &str_of("key"),
                &str_of("dl"),
                round,
                &tx,
                &cancel,
                TransferOptions::default(),
                &mut TransferChannelCache::default(),
            )
            .await
            .expect("file downloaded");
            do_upload(
                &str_of("key"),
                &sftp,
                &str_of("up"),
                round,
                &tx,
                &cancel,
                TransferOptions::default(),
                &mut TransferChannelCache::default(),
            )
            .await
            .expect("file uploaded");
        }
        // As sftp's get leaves it: the owner may write, nobody else gains anything.
        assert_eq!(mode_of(&path("dl")), 0o600);
        assert_eq!(std::fs::read(path("tree/obj")).expect("read"), b"src/obj");
    }

    #[test]
    fn a_server_name_must_be_one_plain_component() {
        for name in ["report.txt", "..hidden", "with space", "caf\u{e9}.txt"] {
            assert!(is_safe_name(name), "{name:?} should be safe");
        }
        for name in ["", ".", "..", "a/b", "/abs", "dir/", "a\0b"] {
            assert!(!is_safe_name(name), "{name:?} should not be safe");
        }
        assert_eq!(join_remote("/", "x"), "/x");
        assert_eq!(join_remote("/srv", "x"), "/srv/x");
    }

    #[test]
    fn windows_names_refuse_drives_devices_and_trimmed_endings() {
        for name in [
            "C:x",
            "D:",
            "a:b",
            "..\\x",
            "a\\b",
            "CON",
            "aux.c",
            "NUL.tar.gz",
            "Com1",
            "lpt9.txt",
            "COM\u{b9}",
            "CON .txt",
            "a.",
            "a ",
            "a<b",
            "a?b",
            "a\"b",
            "tab\tname",
        ] {
            assert!(
                !is_windows_name(name),
                "{name:?} should be refused on Windows"
            );
        }
        for name in [
            "report.txt",
            "CONFIG",
            "COM10",
            "lpt",
            "aux_c",
            ".hidden",
            "a.b",
            "a b",
        ] {
            assert!(
                is_windows_name(name),
                "{name:?} should be allowed on Windows"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn on_windows_a_server_name_never_leaves_the_destination() {
        let dst = Path::new(r"C:\Users\me\dl");
        for name in [
            "C:x", "D:", "a:b", r"..\x", r"\x", r"\\?\x", "CON", "aux.c", "a.",
        ] {
            assert!(
                join_local(dst, name).is_none(),
                "{name:?} should be refused"
            );
        }
        assert_eq!(join_local(dst, "x.txt"), Some(dst.join("x.txt")));
        // The item itself: the frontends join its listed name onto the destination.
        let download =
            |name: &str| check_download_name(&format!("/srv/{name}"), &format!(r"C:\dl\{name}"));
        for name in ["D:evil", "nul.txt", r"a\b", r"..\x"] {
            assert!(download(name).is_err(), "{name:?} should be refused");
        }
        assert!(download("notes.txt").is_ok());
        // As the terminal app builds it, from the path's last component.
        assert!(check_download_name(r"/srv/a\b", r"C:\dl\b").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn on_unix_backslashes_colons_and_device_names_are_plain() {
        let dst = Path::new("/home/me/dl");
        for name in ["a\\b", "..\\x", "C:x", "a:b", "CON", "a."] {
            assert_eq!(join_local(dst, name), Some(dst.join(name)), "{name:?}");
        }
        for name in ["..", "a/b", ""] {
            assert!(
                join_local(dst, name).is_none(),
                "{name:?} should be refused"
            );
        }
        assert!(check_download_name("/srv/a\\b", "/home/me/dl/a\\b").is_ok());
        assert!(check_download_name("/srv/C:x", "/home/me/dl/C:x").is_ok());
        assert!(check_download_name("/", "/home/me/dl/x").is_err());
        assert!(check_download_name("/srv/x", "/").is_err());
    }

    #[test]
    fn check_paths_rejects_parent_dirs_and_nulls() {
        assert!(check_paths("/tmp/a", "/srv/a").is_ok());
        assert!(check_paths("/tmp/../etc/a", "/srv/a").is_err());
        assert!(check_paths("/tmp/a", "/srv/a\0").is_err());
    }

    #[test]
    fn unix_secs_handles_times_before_the_epoch() {
        let before = std::time::UNIX_EPOCH - Duration::from_secs(10);
        assert_eq!(unix_secs(Ok(before)), Some(-10));
        assert_eq!(unix_secs(Ok(std::time::UNIX_EPOCH)), Some(0));
        assert_eq!(unix_secs(Err(std::io::Error::other("no"))), None);
    }

    #[cfg(windows)]
    #[test]
    fn the_system_drive_is_a_root() {
        let system = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into());
        assert!(local_roots().contains(&format!("{}\\", system.to_uppercase())));
    }

    #[test]
    fn decode_editable_text_accepts_utf8_and_rejects_binary_or_oversize() {
        assert_eq!(
            decode_editable_text(b"key: value\n".to_vec()).unwrap(),
            "key: value\n"
        );
        assert!(decode_editable_text(vec![0, 1, 2]).is_err());
        assert!(decode_editable_text(vec![0xff, 0xfe]).is_err());
        assert!(decode_editable_text(vec![b'a'; MAX_EDIT_FILE_BYTES + 1]).is_err());
    }

    #[tokio::test]
    async fn local_text_file_round_trips_and_enforces_limits() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("app.yml");
        let path_str = path.to_string_lossy().into_owned();

        write_local_text_file(&path_str, "server:\n  port: 8080\n", None)
            .await
            .expect("write");
        assert_eq!(
            read_local_text_file(&path_str).await.expect("read").content,
            "server:\n  port: 8080\n"
        );

        let bin = dir.path().join("bin.dat");
        std::fs::write(&bin, [0x89, b'P', b'N', b'G', 0x00]).expect("write bin");
        assert!(read_local_text_file(&bin.to_string_lossy()).await.is_err());

        let huge = dir.path().join("huge.txt");
        std::fs::write(&huge, vec![b'x'; MAX_EDIT_FILE_BYTES + 1]).expect("write huge");
        assert!(read_local_text_file(&huge.to_string_lossy()).await.is_err());
    }

    #[test]
    fn fresh_transfer_session_triggers_only_for_stale_large_transfers_with_host() {
        let fresh_age = STALE_SSH_SESSION_AGE.saturating_sub(Duration::from_secs(1));
        let stale_age = STALE_SSH_SESSION_AGE;
        let small = FRESH_TRANSFER_MIN_BYTES - 1;
        let large = FRESH_TRANSFER_MIN_BYTES;

        assert!(!should_open_fresh_transfer_session(fresh_age, large, true));
        assert!(!should_open_fresh_transfer_session(stale_age, small, true));
        assert!(!should_open_fresh_transfer_session(stale_age, large, false));
        assert!(should_open_fresh_transfer_session(stale_age, large, true));
        assert!(should_open_fresh_transfer_session(
            Duration::from_secs(24 * 3600),
            210 * 1024 * 1024,
            true
        ));
    }

    #[test]
    fn transfer_throughput_reports_mib_per_sec() {
        assert_eq!(
            transfer_throughput_mib_per_sec(0, Duration::from_secs(1)),
            None
        );
        assert_eq!(
            transfer_throughput_mib_per_sec(1024 * 1024, Duration::ZERO),
            None
        );
        let speed = transfer_throughput_mib_per_sec(10 * 1024 * 1024, Duration::from_secs(2))
            .expect("positive throughput");
        assert!((speed - 5.0).abs() < 1e-6);
    }
}
