//! ProxyJump candidate listing, validation, and shared history commands.

use myssh_core::config::jump_history;
use myssh_core::ssh::jump;
use tauri::State;

use crate::dto::JumpCandidateDto;
use crate::error::CommandError;
use crate::state::GuiState;

/// Returns deduplicated ProxyJump candidates: known hosts (excluding `exclude_host`)
/// followed by remembered manual history entries.
#[tauri::command]
#[specta::specta]
pub async fn list_jump_candidates(
    exclude_host: Option<String>,
    state: State<'_, GuiState>,
) -> Result<Vec<JumpCandidateDto>, CommandError> {
    let known = state.cached_hosts();
    let history = tauri::async_runtime::spawn_blocking(jump_history::load)
        .await
        .map_err(|e| CommandError {
            message: format!("load jump history task failed: {e}"),
        })?;
    Ok(
        jump::list_jump_candidates(&known, &history, exclude_host.as_deref())
            .into_iter()
            .map(JumpCandidateDto::from)
            .collect(),
    )
}

/// Validates a draft `ProxyJump` value via `resolve_chain` (syntax, self-reference,
/// cycles, and max hops) and returns the resolved hop names in connection order.
#[tauri::command]
#[specta::specta]
pub fn validate_jump_spec(
    target_name: String,
    target_hostname: String,
    target_user: String,
    target_port: u16,
    proxy_jump: String,
    state: State<'_, GuiState>,
) -> Result<Vec<String>, CommandError> {
    let known = state.cached_hosts();
    let hops = jump::validate_jump_spec(
        &target_name,
        &target_hostname,
        &target_user,
        target_port,
        &proxy_jump,
        &known,
    )
    .map_err(|e| CommandError {
        message: format!("{e:#}"),
    })?;
    Ok(hops.into_iter().map(|h| h.name).collect())
}

/// Persists a manually entered ProxyJump value into the shared history file unless
/// it matches a known host name (or is blank / `none`).
#[tauri::command]
#[specta::specta]
pub async fn remember_jump_host(
    value: String,
    state: State<'_, GuiState>,
) -> Result<(), CommandError> {
    let trimmed = value.trim().to_string();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("none") {
        return Ok(());
    }
    if state.host_by_name(&trimmed).is_some() {
        return Ok(());
    }
    tauri::async_runtime::spawn_blocking(move || jump_history::remember(&trimmed))
        .await
        .map_err(|e| CommandError {
            message: format!("remember jump history task failed: {e}"),
        })?
        .map_err(|e| CommandError {
            message: format!("{e:#}"),
        })
}

/// Removes one entry from the shared ProxyJump history file.
#[tauri::command]
#[specta::specta]
pub async fn forget_jump_host(value: String) -> Result<(), CommandError> {
    tauri::async_runtime::spawn_blocking(move || jump_history::forget(&value))
        .await
        .map_err(|e| CommandError {
            message: format!("forget jump history task failed: {e}"),
        })?
        .map_err(|e| CommandError {
            message: format!("{e:#}"),
        })
}
