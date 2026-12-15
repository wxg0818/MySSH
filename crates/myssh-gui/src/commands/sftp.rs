//! SFTP session commands (tech-gui.md §4.2). `sftp_open` awaits the core connect and
//! spawns a per-session forwarder that stamps every `sftp-*` event with the tab's
//! session id (§3.4); the remote ops are thin `SftpCommand` enqueues whose results
//! arrive as events. Local filesystem listing/preview return directly — the GUI never
//! emits `LocalDirListed` (§4.3).

use tauri::{AppHandle, State};
use tauri_specta::Event;
use tokio::sync::{mpsc, oneshot};

use myssh_core::config::app_config::load_app_config;
use myssh_core::event::CoreEvent;
use myssh_core::ssh::host_key_change::{self, ChangeSourceKind};
use myssh_core::ssh::identity;
use myssh_core::ssh::password::Prompter;
use myssh_core::ssh::sftp::{
    list_local_dir as core_list_local_dir, local_roots,
    preview_local_file as core_preview_local_file,
    read_local_text_file as core_read_local_text_file,
    write_local_text_file as core_write_local_text_file, SftpCommand, SftpManager,
};

use crate::bridge;
use crate::dto::{FileEntryDto, SftpOpenErrorDto};
use crate::error::CommandError;
use crate::state::GuiState;

/// A tab's dedicated core-event channel buffer. Comfortably absorbs the connect ack
/// plus a burst of transfer-progress ticks before the forwarder drains them (§3.4).
const SFTP_EVENT_BUFFER: usize = 256;

/// Open an SFTP session for `host_name` (tech-gui.md §4.2). Awaits the core connect,
/// registers the manager under a fresh public id, and spawns the per-session
/// forwarder; the `sftp-connected` ack then arrives stamped with that id (§3.4).
#[tauri::command]
#[specta::specta]
#[allow(clippy::result_large_err)]
pub async fn sftp_open(
    app: AppHandle,
    state: State<'_, GuiState>,
    host_name: String,
) -> Result<u64, SftpOpenErrorDto> {
    let host = state
        .host_by_name(&host_name)
        .ok_or_else(|| SftpOpenErrorDto {
            message: format!("unknown host '{host_name}'"),
            host_key: None,
        })?;
    // A dedicated channel per tab: its owner is the session id, so the forwarder can
    // attribute the core's session-less `sftp-*` events to this tab (§3.4).
    let (tx, rx) = mpsc::channel::<CoreEvent>(SFTP_EVENT_BUFFER);
    // The prompt goes out on the engine channel: this tab's own channel only
    // carries `sftp-*` events.
    let prompter = Prompter::new(state.engine_sender(), &host_name);
    let settings =
        tauri::async_runtime::spawn_blocking(|| load_app_config(None).unwrap_or_default().sftp)
            .await
            .unwrap_or_default();
    let manager = match SftpManager::connect_with_settings(&host, tx, prompter, settings).await {
        Ok(manager) => manager,
        Err(e) => {
            if let Some(change) = host_key_change::from_error(&e) {
                let (dto, invalidated) =
                    state.register_host_key_change(change, ChangeSourceKind::Interactive);
                for inv in invalidated {
                    let _ = inv.emit(&app);
                }
                return Err(SftpOpenErrorDto {
                    message: format!("{e:#}"),
                    host_key: Some(dto),
                });
            }
            if let Some(path) = myssh_core::ssh::session::passphrase_required(&e) {
                identity::ask_passphrase(&state.engine_sender(), &host_name, path).await;
            }
            // The whole chain: the core wraps the cause in "SFTP SSH connect".
            return Err(SftpOpenErrorDto {
                message: format!("{e:#}"),
                host_key: None,
            });
        }
    };
    let session_id = state.register_sftp(manager);
    tauri::async_runtime::spawn(bridge::forward_sftp_events(app, session_id, rx));
    Ok(session_id)
}

/// List a remote directory (tech-gui.md §4.2); the result arrives as `sftp-dir-listed`.
#[tauri::command]
#[specta::specta]
pub fn sftp_list(
    state: State<'_, GuiState>,
    session_id: u64,
    path: String,
) -> Result<(), CommandError> {
    state.send_sftp(session_id, SftpCommand::ListDir(path));
    Ok(())
}

/// Upload a local file or folder to a remote path (tech-gui.md §4.2). Allocates a
/// transfer id owned by this session so `transfer-progress` routes back to the tab
/// (§3.4).
#[tauri::command]
#[specta::specta]
pub fn sftp_upload(
    state: State<'_, GuiState>,
    session_id: u64,
    local: String,
    remote: String,
) -> Result<(), CommandError> {
    let transfer_id = state.next_transfer(session_id);
    state.send_sftp(
        session_id,
        SftpCommand::Upload {
            local,
            remote,
            transfer_id,
        },
    );
    Ok(())
}

/// Download a remote file or folder to a local path (tech-gui.md §4.2). See
/// `sftp_upload` for the transfer-id routing. `local` ends in the name the server
/// listed, which the frontend checks is one plain name; the core keeps every name in
/// a folder inside the destination (§3.2).
#[tauri::command]
#[specta::specta]
pub fn sftp_download(
    state: State<'_, GuiState>,
    session_id: u64,
    local: String,
    remote: String,
) -> Result<(), CommandError> {
    let transfer_id = state.next_transfer(session_id);
    state.send_sftp(
        session_id,
        SftpCommand::Download {
            remote,
            local,
            transfer_id,
        },
    );
    Ok(())
}

/// Create a remote directory (tech-gui.md §4.2); completion arrives as `sftp-op-done`.
#[tauri::command]
#[specta::specta]
pub fn sftp_mkdir(
    state: State<'_, GuiState>,
    session_id: u64,
    path: String,
) -> Result<(), CommandError> {
    state.send_sftp(session_id, SftpCommand::MkDir(path));
    Ok(())
}

/// Rename / move a remote path (tech-gui.md §4.2).
#[tauri::command]
#[specta::specta]
pub fn sftp_rename(
    state: State<'_, GuiState>,
    session_id: u64,
    from: String,
    to: String,
) -> Result<(), CommandError> {
    state.send_sftp(session_id, SftpCommand::Rename { from, to });
    Ok(())
}

/// Delete a remote file (falls back to an empty directory in the core) (tech-gui.md §4.2).
#[tauri::command]
#[specta::specta]
pub fn sftp_delete(
    state: State<'_, GuiState>,
    session_id: u64,
    path: String,
) -> Result<(), CommandError> {
    state.send_sftp(session_id, SftpCommand::Delete(path));
    Ok(())
}

/// Read a remote file's preview bytes (tech-gui.md §4.2); arrives as `file-preview`.
#[tauri::command]
#[specta::specta]
pub fn sftp_preview(
    state: State<'_, GuiState>,
    session_id: u64,
    path: String,
) -> Result<(), CommandError> {
    state.send_sftp(session_id, SftpCommand::ReadPreview(path));
    Ok(())
}

/// Read a full remote UTF-8 text file (up to 1 MiB) for inline editing.
#[tauri::command]
#[specta::specta]
pub async fn sftp_read_file(
    state: State<'_, GuiState>,
    session_id: u64,
    path: String,
) -> Result<String, CommandError> {
    let (reply, rx) = oneshot::channel();
    state
        .try_send_sftp(session_id, SftpCommand::ReadText { path, reply })
        .map_err(|message| CommandError { message })?;
    rx.await
        .map_err(|_| CommandError {
            message: "SFTP session closed before reading file".to_string(),
        })?
        .map_err(|message| CommandError { message })
}

/// Overwrite a remote UTF-8 text file from inline editing (up to 1 MiB).
#[tauri::command]
#[specta::specta]
pub async fn sftp_write_file(
    state: State<'_, GuiState>,
    session_id: u64,
    path: String,
    content: String,
) -> Result<(), CommandError> {
    let (reply, rx) = oneshot::channel();
    state
        .try_send_sftp(
            session_id,
            SftpCommand::WriteText {
                path,
                content,
                reply,
            },
        )
        .map_err(|message| CommandError { message })?;
    rx.await
        .map_err(|_| CommandError {
            message: "SFTP session closed before saving file".to_string(),
        })?
        .map_err(|message| CommandError { message })
}

/// Cancel the transfer this session is running (tech-gui.md §4.2). It stops at its
/// next step, and its `sftp-op-done` says it was cancelled.
#[tauri::command]
#[specta::specta]
pub fn sftp_cancel(state: State<'_, GuiState>, session_id: u64) -> Result<(), CommandError> {
    state.cancel_sftp(session_id);
    Ok(())
}

/// Close an SFTP session and its connection, stopping its transfer (tech-gui.md §4.2).
#[tauri::command]
#[specta::specta]
pub fn sftp_close(state: State<'_, GuiState>, session_id: u64) -> Result<(), CommandError> {
    state.close_sftp(session_id);
    Ok(())
}

/// List a local directory (tech-gui.md §4.2). Returns directly off the async worker;
/// the GUI never emits `LocalDirListed` (§4.3). The core prepends a `..` entry and
/// sorts dirs-first.
#[tauri::command]
#[specta::specta]
pub async fn list_local_dir(path: String) -> Result<Vec<FileEntryDto>, CommandError> {
    // The whole chain: the OS reason ("Access is denied") is the useful part.
    let entries = core_list_local_dir(&path).await.map_err(|e| CommandError {
        message: format!("{e:#}"),
    })?;
    Ok(entries.iter().map(FileEntryDto::from).collect())
}

/// The roots the local pane can switch to: every drive letter on Windows, `/`
/// elsewhere (tech-gui.md §4.2).
#[tauri::command]
#[specta::specta]
pub fn list_local_roots() -> Vec<String> {
    local_roots()
}

/// Read up to 4 KiB of a local file as UTF-8 for preview (tech-gui.md §4.2).
#[tauri::command]
#[specta::specta]
pub async fn preview_local_file(path: String) -> Result<String, CommandError> {
    core_preview_local_file(&path)
        .await
        .map_err(|e| CommandError {
            message: e.to_string(),
        })
}

/// Read a full local UTF-8 text file (up to 1 MiB) for inline editing.
#[tauri::command]
#[specta::specta]
pub async fn read_local_file(path: String) -> Result<String, CommandError> {
    core_read_local_text_file(&path)
        .await
        .map_err(|e| CommandError {
            message: format!("{e:#}"),
        })
}

/// Overwrite a local UTF-8 text file from inline editing (up to 1 MiB).
#[tauri::command]
#[specta::specta]
pub async fn write_local_file(path: String, content: String) -> Result<(), CommandError> {
    core_write_local_text_file(&path, &content)
        .await
        .map_err(|e| CommandError {
            message: format!("{e:#}"),
        })
}
