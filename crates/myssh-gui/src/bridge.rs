//! Core-event bridge (tech-gui.md §3.4): one long-lived task drains the shared
//! engine channel and maps each `CoreEvent` to a typed IPC event. Status, metrics
//! and discovered services land here. Each terminal forwards its own raw bytes
//! and publishes its exit after delivering its last output.

use myssh_core::event::{CoreEvent, HostKeyChangeSource, SessionId, TerminalConnectStage};
use myssh_core::ssh::host_key_change::ChangeSourceKind;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;
use tokio::sync::mpsc;

use crate::dto::{ConnectionStatusDto, FileEntryDto, TransferProgressDto, TunnelStatusDto};
use crate::events;
use crate::state::GuiState;

pub async fn forward_core_events(app: AppHandle, mut rx: mpsc::Receiver<CoreEvent>) {
    while let Some(event) = rx.recv().await {
        // A match with an explicit ignore arm (§3.4), grown one variant per slice.
        match event {
            CoreEvent::HostStatusChanged(host_name, status) => {
                let _ = events::HostStatusChanged {
                    host_name,
                    status: (&status).into(),
                    host_key: None,
                }
                .emit(&app);
            }
            CoreEvent::HostKeyChanged { source, change } => match source {
                HostKeyChangeSource::Terminal(inner_id) => {
                    if let Some((session_id, message, dto, invalidated)) = app
                        .state::<GuiState>()
                        .register_terminal_host_key_change(inner_id, change)
                    {
                        for inv in invalidated {
                            let _ = inv.emit(&app);
                        }
                        let _ = events::TerminalConnectProgress {
                            session_id,
                            stage: events::TerminalConnectStage::Failed,
                            message,
                            host_key: Some(dto),
                        }
                        .emit(&app);
                    }
                }
                HostKeyChangeSource::Monitor(host_name) => {
                    let message = change.message().to_string();
                    let (dto, invalidated) = app
                        .state::<GuiState>()
                        .register_host_key_change(change, ChangeSourceKind::Monitor);
                    for inv in invalidated {
                        let _ = inv.emit(&app);
                    }
                    let _ = events::HostStatusChanged {
                        host_name,
                        status: ConnectionStatusDto::Failed { message },
                        host_key: Some(dto),
                    }
                    .emit(&app);
                }
            },
            CoreEvent::HostLatency(host_name, latency) => {
                let _ = events::HostLatencyUpdated {
                    host_name,
                    latency_ms: latency.map(|d| d.as_secs_f64() * 1000.0),
                }
                .emit(&app);
            }
            CoreEvent::MetricsUpdate(host_name, metrics) => {
                let _ = events::MetricsUpdated {
                    host_name,
                    metrics: (&metrics).into(),
                }
                .emit(&app);
            }
            CoreEvent::DiscoveryQuickScanDone(host_name, services) => {
                let _ = events::ServicesDetected {
                    host_name,
                    services: services.iter().map(crate::dto::ServiceDto::from).collect(),
                }
                .emit(&app);
            }
            CoreEvent::DiscoveryFailed(host_name, message) => {
                let _ = events::ServicesFailed { host_name, message }.emit(&app);
            }
            CoreEvent::TunnelStatusChanged(host_name, status) => {
                let status = TunnelStatusDto::from(&status);
                app.state::<GuiState>()
                    .tunnel_status_changed(&host_name, &status, || {
                        let _ = events::TunnelStatusChanged {
                            host_name: host_name.clone(),
                            status: status.clone(),
                        }
                        .emit(&app);
                    });
            }
            CoreEvent::Error(message) => {
                let _ = events::Error { message }.emit(&app);
            }
            CoreEvent::KeyPassphraseRequired {
                host_name,
                key_path,
            } => {
                let _ = events::KeyPassphraseRequired {
                    host_name,
                    key_path,
                }
                .emit(&app);
            }
            CoreEvent::PasswordRequired {
                request_id,
                host_name,
                login,
                retry,
                new_host_key,
            } => {
                let _ = events::PasswordRequired {
                    request_id,
                    host_name,
                    login,
                    retry,
                    new_host_key,
                }
                .emit(&app);
            }
            CoreEvent::PtyExited(inner_id) => {
                app.state::<GuiState>().terminal_pty_exited(inner_id);
            }
            CoreEvent::PtyConnectProgress(inner_id, stage, message) => {
                if let Some(session_id) = app.state::<GuiState>().terminal_connect_progress(
                    inner_id,
                    stage,
                    message.clone(),
                    None,
                ) {
                    let _ = events::TerminalConnectProgress {
                        session_id,
                        stage: stage.into(),
                        message,
                        host_key: None,
                    }
                    .emit(&app);
                }
            }
            // Auto key-setup (§4.2): `start_key_setup` drives the core and reports these
            // on the shared engine channel; the host name identifies the run.
            event @ (CoreEvent::KeySetupProgress(..)
            | CoreEvent::KeySetupComplete(..)
            | CoreEvent::KeySetupPartial(..)
            | CoreEvent::KeySetupFailed(..)
            | CoreEvent::KeySetupFailedUnsafe(..)
            | CoreEvent::KeySetupRollback(..)) => {
                if let Some(outbound) = map_key_setup_event(event) {
                    outbound.emit(&app);
                }
            }
            // A newer release found by the startup check (§4.3) → the update banner.
            CoreEvent::UpdateAvailable(info) => {
                let _ = events::UpdateAvailable {
                    info: (&info).into(),
                }
                .emit(&app);
            }
            // `HostsLoaded` is emitted by its command, SFTP results by the
            // per-session forwarder, and `PtyOutput` is used by the TUI.
            _ => {}
        }
    }
}

impl From<TerminalConnectStage> for events::TerminalConnectStage {
    fn from(stage: TerminalConnectStage) -> Self {
        match stage {
            TerminalConnectStage::Connecting => Self::Connecting,
            TerminalConnectStage::Authenticating => Self::Authenticating,
            TerminalConnectStage::OpeningChannel => Self::OpeningChannel,
            TerminalConnectStage::Ready => Self::Ready,
            TerminalConnectStage::Failed => Self::Failed,
            TerminalConnectStage::Cancelled => Self::Cancelled,
        }
    }
}

/// A typed key-setup IPC event, ready to emit.
#[derive(Debug)]
enum KeySetupOutbound {
    Progress(events::KeySetupProgress),
    Complete(events::KeySetupComplete),
    Failed(events::KeySetupFailed),
    Rollback(events::KeySetupRollback),
}

impl KeySetupOutbound {
    fn emit(self, app: &AppHandle) {
        let _ = match self {
            KeySetupOutbound::Progress(e) => e.emit(app),
            KeySetupOutbound::Complete(e) => e.emit(app),
            KeySetupOutbound::Failed(e) => e.emit(app),
            KeySetupOutbound::Rollback(e) => e.emit(app),
        };
    }
}

/// Map a core key-setup event to its IPC event (§4.3): the partial and unsafe
/// variants share the complete / failed events, told apart by their flag.
fn map_key_setup_event(event: CoreEvent) -> Option<KeySetupOutbound> {
    let complete = |host_name, key_path: std::path::PathBuf, password_off| {
        KeySetupOutbound::Complete(events::KeySetupComplete {
            host_name,
            key_path: key_path.to_string_lossy().to_string(),
            password_off,
        })
    };
    let failed = |host_name, error, password_may_be_off| {
        KeySetupOutbound::Failed(events::KeySetupFailed {
            host_name,
            error,
            password_may_be_off,
        })
    };
    Some(match event {
        CoreEvent::KeySetupProgress(host_name, step) => {
            KeySetupOutbound::Progress(events::KeySetupProgress {
                host_name,
                step: step.into(),
            })
        }
        CoreEvent::KeySetupComplete(host_name, key_path) => complete(host_name, key_path, true),
        CoreEvent::KeySetupPartial(host_name, key_path) => complete(host_name, key_path, false),
        CoreEvent::KeySetupFailed(host_name, error) => failed(host_name, error, false),
        CoreEvent::KeySetupFailedUnsafe(host_name, error) => failed(host_name, error, true),
        CoreEvent::KeySetupRollback(host_name, result) => {
            KeySetupOutbound::Rollback(events::KeySetupRollback { host_name, result })
        }
        _ => return None,
    })
}

/// A typed SFTP event stamped with its owning session id, ready to emit. Built by
/// [`map_sftp_event`] so per-session routing stays pure and unit-testable (§3.4).
enum SftpOutbound {
    Connected(events::SftpConnected),
    DirListed(events::SftpDirListed),
    OpDone(events::SftpOpDone),
    Disconnected(events::SftpDisconnected),
    Preview(events::FilePreview),
    Progress(events::TransferProgress),
}

impl SftpOutbound {
    fn emit(self, app: &AppHandle) {
        let _ = match self {
            SftpOutbound::Connected(e) => e.emit(app),
            SftpOutbound::DirListed(e) => e.emit(app),
            SftpOutbound::OpDone(e) => e.emit(app),
            SftpOutbound::Disconnected(e) => e.emit(app),
            SftpOutbound::Preview(e) => e.emit(app),
            SftpOutbound::Progress(e) => e.emit(app),
        };
    }
}

/// Stamp a core SFTP event with `session_id` (its resolved owner) and map it to a
/// typed IPC event (§3.4). `None` for a variant that never travels a per-session SFTP
/// channel. Pure: the session id comes from the channel's owner, never from the
/// (absent) event field — this is what makes two tabs listing the same path resolve
/// to distinct sessions.
fn map_sftp_event(session_id: SessionId, event: CoreEvent) -> Option<SftpOutbound> {
    Some(match event {
        CoreEvent::SftpConnected { host_name } => SftpOutbound::Connected(events::SftpConnected {
            session_id,
            host_name,
        }),
        CoreEvent::FileDirListed { path, entries } => {
            SftpOutbound::DirListed(events::SftpDirListed {
                session_id,
                path,
                entries: entries.iter().map(FileEntryDto::from).collect(),
            })
        }
        CoreEvent::SftpOpDone { result } => {
            let (ok, error) = match result {
                Ok(()) => (true, None),
                Err(message) => (false, Some(message)),
            };
            SftpOutbound::OpDone(events::SftpOpDone {
                session_id,
                ok,
                error,
            })
        }
        CoreEvent::SftpDirListFailed { reason } | CoreEvent::SftpDisconnected { reason } => {
            SftpOutbound::Disconnected(events::SftpDisconnected { session_id, reason })
        }
        CoreEvent::FilePreviewReady { path, content } => {
            SftpOutbound::Preview(events::FilePreview {
                session_id,
                path,
                content,
            })
        }
        CoreEvent::FileTransferProgress(transfer_id, done, total) => {
            SftpOutbound::Progress(events::TransferProgress(TransferProgressDto {
                session_id,
                transfer_id,
                done,
                total,
            }))
        }
        // Not produced on a per-session SFTP channel (`SftpManagerReady` is TUI-only).
        _ => return None,
    })
}

/// Per-session SFTP forwarder (§3.4): drains a tab's dedicated core-event channel,
/// stamps each event with the tab's `session_id`, and emits the typed IPC event.
/// Transfer progress is attributed to its owner via `transfer_owner` (the
/// GUI-allocated transfer id's session). Ends when the core task drops its sender.
pub async fn forward_sftp_events(
    app: AppHandle,
    session_id: SessionId,
    mut rx: mpsc::Receiver<CoreEvent>,
) {
    while let Some(event) = rx.recv().await {
        // A transfer's owner comes from `transfer_owner`; every other event is stamped
        // with this forwarder's own session (§3.4).
        let owner = match &event {
            CoreEvent::FileTransferProgress(transfer_id, _, _) => app
                .state::<GuiState>()
                .transfer_session(*transfer_id)
                .unwrap_or(session_id),
            _ => session_id,
        };
        if let Some(outbound) = map_sftp_event(owner, event) {
            outbound.emit(&app);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use myssh_core::ssh::sftp::FileEntry;

    fn file(name: &str) -> FileEntry {
        FileEntry {
            name: name.to_string(),
            path: format!("/srv/{name}"),
            size: 0,
            is_dir: false,
            modified: None,
        }
    }

    // Two tabs listing the SAME path resolve to DISTINCT sessions — the id comes from
    // the channel's owner, not the (absent) event field (tech-gui.md §3.2/§3.4).
    #[test]
    fn same_path_listing_stamps_distinct_sessions() {
        let listing = || CoreEvent::FileDirListed {
            path: "/srv".to_string(),
            entries: vec![file("a")],
        };
        match (
            map_sftp_event(1, listing()).unwrap(),
            map_sftp_event(2, listing()).unwrap(),
        ) {
            (SftpOutbound::DirListed(a), SftpOutbound::DirListed(b)) => {
                assert_eq!(a.path, b.path, "same remote path");
                assert_eq!(a.session_id, 1);
                assert_eq!(b.session_id, 2, "distinct sessions");
                assert_eq!(a.entries.len(), 1);
                assert_eq!(a.entries[0].name, "a");
            }
            _ => panic!("expected DirListed for both"),
        }
    }

    #[test]
    fn connected_is_stamped_with_the_owning_session() {
        match map_sftp_event(
            5,
            CoreEvent::SftpConnected {
                host_name: "web-1".to_string(),
            },
        )
        .unwrap()
        {
            SftpOutbound::Connected(e) => {
                assert_eq!(e.session_id, 5);
                assert_eq!(e.host_name, "web-1");
            }
            _ => panic!("expected Connected"),
        }
    }

    #[test]
    fn progress_carries_the_resolved_owner_and_transfer_id() {
        match map_sftp_event(7, CoreEvent::FileTransferProgress(42, 512, 2048)).unwrap() {
            SftpOutbound::Progress(events::TransferProgress(dto)) => {
                assert_eq!(dto.session_id, 7);
                assert_eq!(dto.transfer_id, 42);
                assert_eq!((dto.done, dto.total), (512, 2048));
            }
            _ => panic!("expected Progress"),
        }
    }

    #[test]
    fn op_done_flattens_ok_and_error() {
        match map_sftp_event(1, CoreEvent::SftpOpDone { result: Ok(()) }).unwrap() {
            SftpOutbound::OpDone(e) => {
                assert!(e.ok);
                assert!(e.error.is_none());
            }
            _ => panic!("expected OpDone"),
        }
        match map_sftp_event(
            1,
            CoreEvent::SftpOpDone {
                result: Err("permission denied".to_string()),
            },
        )
        .unwrap()
        {
            SftpOutbound::OpDone(e) => {
                assert!(!e.ok);
                assert_eq!(e.error.as_deref(), Some("permission denied"));
            }
            _ => panic!("expected OpDone"),
        }
    }

    #[test]
    fn unrelated_variants_never_map_to_an_sftp_event() {
        // A terminal render-nudge would never arrive here, but the catch-all keeps the
        // forwarder robust and the match exhaustive without inventing an event (§3.4).
        assert!(map_sftp_event(1, CoreEvent::PtyOutput(3)).is_none());
    }

    /// The wire payload of a key-setup event as JSON.
    fn key_setup_json(event: CoreEvent) -> serde_json::Value {
        match map_key_setup_event(event).expect("a key-setup event") {
            KeySetupOutbound::Progress(e) => serde_json::to_value(e),
            KeySetupOutbound::Complete(e) => serde_json::to_value(e),
            KeySetupOutbound::Failed(e) => serde_json::to_value(e),
            KeySetupOutbound::Rollback(e) => serde_json::to_value(e),
        }
        .expect("serialise")
    }

    #[test]
    fn key_setup_outcomes_carry_the_password_state() {
        let key = std::path::PathBuf::from("/k/myssh_web_ed25519");
        assert_eq!(
            key_setup_json(CoreEvent::KeySetupComplete("web".into(), key.clone())),
            serde_json::json!({
                "hostName": "web", "keyPath": "/k/myssh_web_ed25519", "passwordOff": true
            })
        );
        assert_eq!(
            key_setup_json(CoreEvent::KeySetupPartial("web".into(), key))["passwordOff"],
            false
        );
        assert_eq!(
            key_setup_json(CoreEvent::KeySetupFailed("web".into(), "boom".into())),
            serde_json::json!({ "hostName": "web", "error": "boom", "passwordMayBeOff": false })
        );
        assert_eq!(
            key_setup_json(CoreEvent::KeySetupFailedUnsafe("web".into(), "boom".into()))
                ["passwordMayBeOff"],
            true
        );
        assert_eq!(
            key_setup_json(CoreEvent::KeySetupRollback("web".into(), "restored".into())),
            serde_json::json!({ "hostName": "web", "result": "restored" })
        );
        assert!(map_key_setup_event(CoreEvent::Error("x".into())).is_none());
    }
}
