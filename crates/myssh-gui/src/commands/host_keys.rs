//! Host key change verification and per-host metrics refresh commands.

use tauri::{AppHandle, State};
use tauri_specta::Event;

use myssh_core::ssh::host_key_change::ConfirmRequest;

use crate::dto::{
    ConfirmHostKeyInput, HostKeyUpdateDto, HostKeyUpdateErrorCodeDto, HostKeyUpdateErrorDto,
};
use crate::error::CommandError;
use crate::events;
use crate::state::GuiState;

/// Verify and commit a pending host key change registered from a live SSH handshake.
///
/// Runs blocking `known_hosts` locking, host-route revalidation, backup, and
/// atomic replacement inside `spawn_blocking`. On first settlement, wakes only
/// the registered SSH monitor pollers for this candidate.
#[tauri::command]
#[specta::specta]
pub async fn trust_changed_host_key(
    app: AppHandle,
    input: ConfirmHostKeyInput,
    state: State<'_, GuiState>,
) -> Result<HostKeyUpdateDto, HostKeyUpdateErrorDto> {
    let store = state.host_key_change_store();
    let request = ConfirmRequest {
        change_id: input.change_id,
        target_name: input.target_name,
        old_fingerprint: input.old_fingerprint,
        new_fingerprint: input.new_fingerprint,
        manual_confirmed: input.manual_confirmed,
        verification_text: input.verification_text,
    };

    let outcome = tauri::async_runtime::spawn_blocking(move || store.confirm(request))
        .await
        .map_err(|e| HostKeyUpdateErrorDto {
            code: HostKeyUpdateErrorCodeDto::WriteFailed,
            message: format!("host key update task failed: {e}"),
            backup_path: None,
        })?;

    match outcome {
        Ok(result) => {
            if result.first_settlement {
                for host_name in &result.monitor_targets {
                    if let Err(err) = state.refresh_host_metrics(host_name) {
                        tracing::debug!(
                            host = %host_name,
                            reason = %err,
                            "could not wake monitor poller after host key update"
                        );
                    }
                }
            }
            Ok(HostKeyUpdateDto::from(result))
        }
        Err(err) => {
            for inv in &err.invalidated {
                let _ = events::HostKeyChangeInvalidated::from(inv).emit(&app);
            }
            Err(HostKeyUpdateErrorDto::from(err))
        }
    }
}

/// Wake a single host's SSH monitor poller to re-check after a host key change.
#[tauri::command]
#[specta::specta]
pub fn refresh_host_metrics(name: String, state: State<'_, GuiState>) -> Result<(), CommandError> {
    state
        .refresh_host_metrics(&name)
        .map_err(|message| CommandError { message })
}
