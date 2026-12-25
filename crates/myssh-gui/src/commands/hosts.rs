use std::collections::HashSet;
use std::path::PathBuf;

use tauri::{AppHandle, State};
use tauri_specta::Event;
use tokio::sync::mpsc;

use myssh_core::config::import::{apply_import_to_file, preview_import};
use myssh_core::config::{load_host_groups, update_hosts_file, HostsFile};
use myssh_core::event::CoreEvent;
use myssh_core::ssh::client::{Host, HostSource};
use myssh_core::ssh::password::Prompter;
use myssh_core::ssh::session::SshSession;

use crate::dto::{
    check_forwards, ConflictPolicyDto, HostDto, HostGroupDto, HostInputDto, ImportPreviewDto,
    ImportResultDto, ImportSourceDto,
};
use crate::error::CommandError;
use crate::events;
use crate::state::GuiState;

/// Return the cached host list (populated at startup / on reload, tech-gui.md §4.2).
#[tauri::command]
#[specta::specta]
pub fn list_hosts(state: State<'_, GuiState>) -> Result<Vec<HostDto>, CommandError> {
    Ok(state.host_dtos())
}

/// Load groups even when they don't have any hosts yet.
#[tauri::command]
#[specta::specta]
pub async fn list_host_groups() -> Result<Vec<HostGroupDto>, CommandError> {
    tauri::async_runtime::spawn_blocking(|| {
        load_host_groups()
            .map(|groups| groups.into_iter().map(Into::into).collect())
            .map_err(|e| CommandError {
                message: e.to_string(),
            })
    })
    .await
    .map_err(|e| CommandError {
        message: format!("host group load task failed: {e}"),
    })?
}

/// Create a group or update its name, icon, and color by its existing ID.
#[tauri::command]
#[specta::specta]
pub async fn save_host_group(group: HostGroupDto) -> Result<Vec<HostGroupDto>, CommandError> {
    persist(move |file| {
        file.upsert_group(group.into())?;
        Ok(file.groups.iter().cloned().map(Into::into).collect())
    })
    .await
}

/// Remove a group and clear its memberships without deleting any hosts.
#[tauri::command]
#[specta::specta]
pub async fn delete_host_group(id: String) -> Result<Vec<HostGroupDto>, CommandError> {
    persist(move |file| {
        file.remove_group(&id);
        Ok(file.groups.iter().cloned().map(Into::into).collect())
    })
    .await
}

/// Trigger an immediate metric poll of every host (tech-gui.md §4.2). Used by the
/// settings-driven refresh cadence (§4.3); a no-op before the pollers start.
#[tauri::command]
#[specta::specta]
pub fn refresh_metrics(state: State<'_, GuiState>) -> Result<(), CommandError> {
    state.refresh_metrics();
    Ok(())
}

/// Test an unsaved host form by completing a real SSH authentication and then
/// closing the session. The host is kept local to this command: no config write,
/// poller entry, terminal, or SFTP session is created.
#[tauri::command]
#[specta::specta]
pub async fn test_host_connection(
    input: HostInputDto,
    state: State<'_, GuiState>,
) -> Result<(), CommandError> {
    let host = Host::from(input);
    run_connection_test(host, state.engine_sender())
        .await
        .map_err(|message| CommandError { message })
}

async fn run_connection_test(host: Host, engine_tx: mpsc::Sender<CoreEvent>) -> Result<(), String> {
    tracing::info!(
        host = %host.name,
        endpoint = %format!("{}:{}", host.hostname, host.port),
        user = %host.user,
        has_saved_password = host.password.is_some(),
        "starting manual SSH connection test"
    );
    let result = if host.password.is_some() && host.proxy_jump.is_none() {
        // The form already supplied a password and connects directly. Reuse the
        // non-interactive path so a test does not ask for it again.
        SshSession::connect(&host).await
    } else {
        let mut prompter = Prompter::new(engine_tx, host.name.clone());
        SshSession::connect_interactive(&host, &mut prompter).await
    };
    let session = match result {
        Ok(session) => session,
        Err(e) => {
            tracing::warn!(
                host = %host.name,
                endpoint = %format!("{}:{}", host.hostname, host.port),
                error = %e,
                "manual SSH connection test failed"
            );
            return Err(e.to_string());
        }
    };
    session.disconnect().await;
    tracing::info!(host = %host.name, "manual SSH connection test succeeded");
    Ok(())
}

/// Reload hosts from the shared config, refresh the cache, restart the pollers,
/// bring running tunnels in line with the edit, and broadcast the new list via
/// `hosts-loaded` followed by every live tunnel's status (tech-gui.md §4.2). Also
/// the startup entry point: the frontend calls it once its event bridge is up,
/// which is when tunnels autostart.
#[tauri::command]
#[specta::specta]
pub async fn reload_hosts(app: AppHandle, state: State<'_, GuiState>) -> Result<(), CommandError> {
    // Kick the one-shot startup update check first: the frontend calls `reload_hosts` only
    // after its event bridge is listening (so `update-available` isn't dropped, §3.4), and
    // doing it before the fallible load means a malformed config can't also suppress the
    // update banner for the session.
    if state.claim_update_check() {
        tauri::async_runtime::spawn(crate::commands::update::startup_update_check(
            state.engine_sender(),
        ));
    }
    // Parsing hosts.toml + ~/.ssh/config is blocking I/O — keep it off the async
    // worker so in-flight commands and the event bridge don't stall.
    let hosts = tauri::async_runtime::spawn_blocking(myssh_core::config::load_all_hosts)
        .await
        .map_err(|e| CommandError {
            message: format!("host load task failed: {e}"),
        })?
        .map_err(|e| CommandError {
            message: e.to_string(),
        })?;
    let invalidated = state.set_hosts(hosts);
    for inv in invalidated {
        let _ = inv.emit(&app);
    }
    state.restart_pollers();
    state.sync_tunnels();
    state.autostart_tunnels();
    let _ = events::HostsLoaded(state.host_dtos()).emit(&app);
    state.replay_tunnel_statuses(|host_name, status| {
        let _ = events::TunnelStatusChanged {
            host_name: host_name.to_string(),
            status: status.clone(),
        }
        .emit(&app);
    });
    Ok(())
}

/// Add or edit a host and persist to `hosts.toml` (tech-gui.md §4.2, Stage 4.1).
/// Editing may rename the host. A rename removes the previous manual record and writes
/// the new name in its place while carrying backend-only fields across. Editing an
/// SSH-config import adopts it: the saved copy is a manual entry that `merge_hosts`
/// then prefers over the parsed one, so `~/.ssh/config` itself is still never written.
/// The frontend calls `reload_hosts` afterwards to refresh the merged cache + restart
/// the pollers. Secrets stay backend-side (§3.4): the payload's password/identity
/// never left the backend.
#[tauri::command]
#[specta::specta]
pub async fn save_host(
    input: HostInputDto,
    previous_name: Option<String>,
    state: State<'_, GuiState>,
) -> Result<(), CommandError> {
    check_forwards(&input.local_forwards).map_err(|message| CommandError { message })?;

    let known_hosts = state.cached_hosts();
    if let Some(spec) = input.proxy_jump.as_deref() {
        myssh_core::ssh::jump::validate_jump_spec(
            &input.name,
            &input.hostname,
            &input.user,
            input.port,
            spec,
            &known_hosts,
        )
        .map_err(|e| CommandError {
            message: format!("{e:#}"),
        })?;
    }
    let jump_to_remember = input
        .proxy_jump
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("none"))
        .filter(|s| !known_hosts.iter().any(|h| h.name == *s))
        .map(str::to_string);

    // The cache supplies the previous record when an edit renames a host. It is also
    // the only place an SSH-config import's bastion and key path are available, and
    // neither crosses the IPC boundary (§3.4).
    let previous = previous_name
        .as_deref()
        .map(|name| {
            state.host_by_name(name).ok_or_else(|| CommandError {
                message: format!("unknown host '{name}'"),
            })
        })
        .transpose()?;

    if let Some(previous) = previous.as_ref() {
        if previous.name != input.name && state.host_by_name(&input.name).is_some() {
            return Err(CommandError {
                message: format!("A host named '{}' already exists", input.name),
            });
        }
    }

    // An add with the same name as an SSH-config import still follows the existing
    // adoption path. For an edit, `previous` is the source of truth even when the name
    // changed.
    let imported = previous
        .as_ref()
        .filter(|h| h.source == HostSource::SshConfig)
        .cloned()
        .or_else(|| {
            state
                .host_by_name(&input.name)
                .filter(|h| h.source == HostSource::SshConfig)
        });
    persist(move |file| {
        if input
            .group_id
            .as_ref()
            .is_some_and(|id| !file.groups.iter().any(|group| group.id == *id))
        {
            return Err("所选分组已不存在，请重新选择".into());
        }
        save_host_entry(&mut file.hosts, input, previous, imported)
    })
    .await?;

    if let Some(value) = jump_to_remember {
        let _ = tauri::async_runtime::spawn_blocking(move || {
            myssh_core::config::jump_history::remember(&value)
        })
        .await;
    }
    Ok(())
}

/// Set one host's dashboard group and tags, from the card's "+" (2026-12-11). Only
/// those two fields change, so no secret has to travel back through the frontend
/// the way a full `save_host` would need. An SSH-config import is adopted into
/// `hosts.toml` as an edit would adopt it. The frontend reloads afterwards.
#[tauri::command]
#[specta::specta]
pub async fn set_host_meta(
    name: String,
    group_id: Option<String>,
    tags: Vec<String>,
    state: State<'_, GuiState>,
) -> Result<(), CommandError> {
    let current = state.host_by_name(&name).ok_or_else(|| CommandError {
        message: format!("unknown host '{name}'"),
    })?;
    persist(move |file| {
        let group_id = group_id.filter(|id| !id.is_empty());
        if group_id
            .as_ref()
            .is_some_and(|id| !file.groups.iter().any(|group| group.id == *id))
        {
            return Err("所选分组已不存在，请重新选择".into());
        }
        set_meta(&mut file.hosts, current, group_id, tags);
        Ok(())
    })
    .await
}

/// Set `current`'s group and tags in the manual list: in place, or — for an
/// SSH-config import with no manual record yet — as an adopted copy that keeps every
/// connection field the import carries. Tags are trimmed, blanks and repeats dropped.
fn set_meta(hosts: &mut Vec<Host>, current: Host, group_id: Option<String>, tags: Vec<String>) {
    let mut clean: Vec<String> = Vec::new();
    for tag in tags {
        let tag = tag.trim().to_string();
        if !tag.is_empty() && !clean.contains(&tag) {
            clean.push(tag);
        }
    }
    match hosts.iter_mut().find(|h| h.name == current.name) {
        Some(host) => {
            host.group_id = group_id;
            host.tags = clean;
        }
        None => {
            let mut host = current;
            if host.source == HostSource::SshConfig {
                host.original_ssh_host = Some(host.name.clone());
            }
            host.source = HostSource::Manual;
            host.group_id = group_id;
            host.tags = clean;
            hosts.push(host);
        }
    }
}

/// Delete a manual host by name and persist (tech-gui.md §4.2, Stage 4.1). Only manual
/// entries live in `hosts.toml`, so an SSH-config name — or a missing one — is a no-op
/// success: the desired end state (absent) already holds.
#[tauri::command]
#[specta::specta]
pub async fn delete_host(name: String) -> Result<(), CommandError> {
    persist(move |file| {
        remove(&mut file.hosts, &name);
        Ok(())
    })
    .await
}

/// Clone a host into a new manual entry named `<name>-Copy`. The clone keeps the
/// complete backend record, including credentials and connection options. A clone
/// is independent of an SSH-config import, so it is persisted as a manual host and
/// does not keep suppressing the original import.
#[tauri::command]
#[specta::specta]
pub async fn clone_host(name: String, state: State<'_, GuiState>) -> Result<(), CommandError> {
    let source = state.host_by_name(&name).ok_or_else(|| CommandError {
        message: format!("unknown host '{name}'"),
    })?;
    let copy_name = format!("{name}-Copy");

    // Check the merged view first, so an SSH-config entry with the target name is
    // reported before writing hosts.toml. The on-disk check below also protects
    // against a stale in-memory cache.
    if state.host_by_name(&copy_name).is_some() {
        return Err(CommandError {
            message: format!("A host named '{copy_name}' already exists"),
        });
    }

    persist(move |file| clone_into(&mut file.hosts, source)).await
}

/// Parse one or more files/directories into a backend-staged import preview.
/// Secrets and private-key paths remain backend-side; the frontend receives a
/// redacted `ImportPreviewDto` keyed by `preview_id`.
#[tauri::command]
#[specta::specta]
pub async fn preview_host_import(
    paths: Vec<String>,
    source: ImportSourceDto,
    state: State<'_, GuiState>,
) -> Result<ImportPreviewDto, CommandError> {
    let existing_hosts = state.cached_hosts();
    let path_bufs: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    let core_source = source.into();

    let preview = tauri::async_runtime::spawn_blocking(move || {
        let existing_groups = load_host_groups()?;
        preview_import(&path_bufs, core_source, &existing_hosts, &existing_groups)
    })
    .await
    .map_err(|e| CommandError {
        message: format!("host import preview task failed: {e}"),
    })?
    .map_err(|e| CommandError {
        message: e.to_string(),
    })?;

    let preview_id = state.store_pending_import(preview.clone());
    Ok(ImportPreviewDto::from_preview(preview_id, &preview))
}

/// Commit selected candidates from a staged preview into `hosts.toml` in a single
/// atomic write, returning both the summary counts and the refreshed group list.
#[tauri::command]
#[specta::specta]
pub async fn confirm_host_import(
    preview_id: String,
    selected_indices: Vec<u32>,
    conflict_policy: ConflictPolicyDto,
    state: State<'_, GuiState>,
) -> Result<ImportResultDto, CommandError> {
    let preview = state
        .take_pending_import(&preview_id)
        .ok_or_else(|| CommandError {
            message: "导入预览已失效或已提交，请重新选择文件".to_string(),
        })?;

    let existing_ssh_names: HashSet<String> = state
        .cached_hosts()
        .into_iter()
        .filter(|h| h.source == HostSource::SshConfig)
        .map(|h| h.name)
        .collect();
    let indices: Vec<usize> = selected_indices.into_iter().map(|i| i as usize).collect();
    let policy = conflict_policy.into();

    let (result, groups) = persist(move |file| {
        let res = apply_import_to_file(file, &preview, &indices, policy, &existing_ssh_names)
            .map_err(|e| e.to_string())?;
        Ok((res, file.groups.clone()))
    })
    .await?;

    Ok(ImportResultDto::from_result(result, groups))
}

/// Discard a staged import preview when the user cancels or closes the modal.
#[tauri::command]
#[specta::specta]
pub fn cancel_host_import(
    preview_id: String,
    state: State<'_, GuiState>,
) -> Result<(), CommandError> {
    state.clear_pending_import(&preview_id);
    Ok(())
}

/// Return one host's stored login password. The password is deliberately absent
/// from `HostDto`; the frontend uses this narrow command either to hydrate the
/// explicitly opened edit form or, after the copy-password confirmation, to write
/// the value to the system clipboard.
#[tauri::command]
#[specta::specta]
pub fn host_password(name: String, state: State<'_, GuiState>) -> Result<String, CommandError> {
    state
        .host_by_name(&name)
        .and_then(|host| host.password)
        .ok_or_else(|| CommandError {
            message: format!("No saved password for host '{name}'"),
        })
}

/// Upsert `input` into the manual host list, optionally replacing a previous name.
/// Edits preserve every field the form cannot observe — password, identity file, proxy
/// jump, key-setup metadata, the SSH-config rename origin, `IdentitiesOnly`, and a
/// monitoring mode the payload left out. A provided secret still overwrites the old one.
#[cfg(test)]
fn upsert(hosts: &mut Vec<Host>, input: HostInputDto, imported: Option<Host>) {
    save_host_entry(hosts, input, None, imported).expect("same-name host upsert cannot fail");
}

fn save_host_entry(
    hosts: &mut Vec<Host>,
    input: HostInputDto,
    previous: Option<Host>,
    imported: Option<Host>,
) -> Result<(), String> {
    // An omitted monitoring mode means "unchanged", not "back to SSH" — losing it
    // would silently start logging in to a device chosen for reachability only.
    let monitoring_given = input.monitoring.is_some();
    let mut host = Host::from(input);

    if let Some(previous) = previous {
        if previous.name != host.name {
            if hosts.iter().any(|existing| existing.name == host.name) {
                return Err(format!("A host named '{}' already exists", host.name));
            }

            // Keep the old position in the manual list so a rename does not reorder the
            // dashboard. SSH-config imports have no manual record to remove.
            let old_index = hosts
                .iter()
                .position(|existing| existing.name == previous.name);
            let existing = old_index.and_then(|index| {
                let removed = hosts.remove(index);
                (removed.name == previous.name).then_some(removed)
            });
            let source = existing.as_ref().unwrap_or(&previous);
            preserve_saved_fields(&mut host, source, monitoring_given);
            if previous.source == HostSource::SshConfig {
                host.original_ssh_host = Some(previous.name);
            }
            if let Some(index) = old_index {
                hosts.insert(index.min(hosts.len()), host);
            } else {
                hosts.push(host);
            }
            return Ok(());
        }
    }

    match hosts.iter().position(|existing| existing.name == host.name) {
        Some(index) => {
            let existing = &hosts[index];
            preserve_saved_fields(&mut host, existing, monitoring_given);
            hosts[index] = host;
        }
        None => {
            // A brand-new host, or the first save of an SSH-config import — only the
            // import has anything to salvage. The form never saw its `ProxyJump` or
            // identity file, and a copy without the bastion would dial the target
            // address direct.
            if let Some(imported) = imported {
                adopt_import(&mut host, imported);
            }
            hosts.push(host);
        }
    }
    Ok(())
}

fn preserve_saved_fields(host: &mut Host, existing: &Host, monitoring_given: bool) {
    if !monitoring_given {
        host.monitoring = existing.monitoring;
        host.monitor_port = existing.monitor_port;
    }
    host.password = host.password.take().or_else(|| existing.password.clone());
    host.identity_file = host
        .identity_file
        .take()
        .or_else(|| existing.identity_file.clone());
    host.identities_only = existing.identities_only;
    host.key_setup_date = existing.key_setup_date.clone();
    host.password_auth_disabled = existing.password_auth_disabled;
    host.original_ssh_host = existing.original_ssh_host.clone();
}

fn adopt_import(host: &mut Host, imported: Host) {
    host.identity_file = host.identity_file.take().or(imported.identity_file);
    host.identities_only = imported.identities_only;
    host.original_ssh_host = Some(imported.name);
}

/// Drop the host named `name` from the manual list. A missing name is a no-op — the
/// desired end state (absent) already holds (tech-gui.md §4.2).
fn remove(hosts: &mut Vec<Host>, name: &str) {
    hosts.retain(|h| h.name != name);
}

/// Add a complete clone to the manually persisted list. The name collision check
/// lives here as well as in the command so a stale frontend cache cannot overwrite
/// an already persisted copy.
fn clone_into(hosts: &mut Vec<Host>, source: Host) -> Result<(), String> {
    let copy_name = format!("{}-Copy", source.name);
    if hosts.iter().any(|host| host.name == copy_name) {
        return Err(format!("A host named '{copy_name}' already exists"));
    }

    let mut copy = source;
    copy.name = copy_name;
    copy.source = HostSource::Manual;
    copy.original_ssh_host = None;
    hosts.push(copy);
    Ok(())
}

/// Parsing and writing hosts.toml are blocking I/O.
async fn persist<R: Send + 'static>(
    mutate: impl FnOnce(&mut HostsFile) -> Result<R, String> + Send + 'static,
) -> Result<R, CommandError> {
    tauri::async_runtime::spawn_blocking(move || update_hosts_file(mutate))
        .await
        .map_err(|e| CommandError {
            message: format!("host save task failed: {e}"),
        })?
        .map_err(|e| CommandError {
            message: e.to_string(),
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dto::MonitorModeDto;
    use myssh_core::ssh::client::{HostSource, MonitorMode};

    fn input(name: &str) -> HostInputDto {
        HostInputDto {
            name: name.to_string(),
            hostname: "example.com".to_string(),
            user: "root".to_string(),
            port: 22,
            identity_file: None,
            password: None,
            proxy_jump: None,
            tags: vec![],
            group_id: None,
            notes: None,
            monitoring: None,
            monitor_port: None,
            local_forwards: vec![],
            tunnel_autostart: false,
            forward_agent: false,
        }
    }

    #[tokio::test]
    async fn connection_test_propagates_a_failed_ssh_dial_without_persisting() {
        let host = Host {
            name: "probe".to_string(),
            hostname: "127.0.0.1".to_string(),
            port: 1,
            ..Host::default()
        };
        let (tx, _rx) = mpsc::channel(1);

        let error = run_connection_test(host, tx)
            .await
            .expect_err("port 1 should refuse a local SSH connection");
        assert!(error.contains("SSH connection failed"), "{error}");
    }

    #[test]
    fn set_meta_changes_only_group_and_tags_of_a_manual_host() {
        let mut hosts = vec![Host {
            name: "web".to_string(),
            password: Some("keep".to_string()),
            tags: vec!["old".to_string()],
            ..Host::default()
        }];
        let current = hosts[0].clone();
        set_meta(
            &mut hosts,
            current,
            Some("prod".to_string()),
            vec![
                " a ".to_string(),
                "".to_string(),
                "a".to_string(),
                "b".to_string(),
            ],
        );
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0].group_id.as_deref(), Some("prod"));
        assert_eq!(hosts[0].tags, ["a", "b"]);
        assert_eq!(hosts[0].password.as_deref(), Some("keep"));
    }

    #[test]
    fn set_meta_adopts_an_import_with_its_connection_fields() {
        let import = Host {
            name: "bastioned".to_string(),
            proxy_jump: Some("jump".to_string()),
            identity_file: Some("/keys/a".to_string()),
            source: HostSource::SshConfig,
            ..Host::default()
        };
        let mut hosts = vec![];
        set_meta(&mut hosts, import, None, vec!["db".to_string()]);
        assert_eq!(hosts.len(), 1);
        let adopted = &hosts[0];
        assert_eq!(adopted.source, HostSource::Manual);
        assert_eq!(adopted.original_ssh_host.as_deref(), Some("bastioned"));
        assert_eq!(adopted.proxy_jump.as_deref(), Some("jump"));
        assert_eq!(adopted.identity_file.as_deref(), Some("/keys/a"));
        assert_eq!(adopted.tags, ["db"]);
    }

    #[test]
    fn upsert_appends_a_new_manual_host() {
        let mut hosts = vec![];
        upsert(&mut hosts, input("web"), None);
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0].name, "web");
        assert_eq!(hosts[0].source, HostSource::Manual);
    }

    #[test]
    fn clone_keeps_connection_fields_and_changes_only_identity_metadata() {
        let source = Host {
            name: "web".to_string(),
            hostname: "10.0.0.5".to_string(),
            user: "deploy".to_string(),
            port: 2222,
            identity_file: Some("/keys/web".to_string()),
            identities_only: true,
            password: Some("keep-me".to_string()),
            proxy_jump: Some("bastion".to_string()),
            tags: vec!["prod".to_string()],
            group_id: Some("production".to_string()),
            notes: Some("primary".to_string()),
            source: HostSource::SshConfig,
            original_ssh_host: Some("legacy-web".to_string()),
            ..Host::default()
        };
        let mut hosts = vec![];
        clone_into(&mut hosts, source).expect("clone should be added");

        assert_eq!(hosts.len(), 1);
        let copy = &hosts[0];
        assert_eq!(copy.name, "web-Copy");
        assert_eq!(copy.source, HostSource::Manual);
        assert_eq!(copy.original_ssh_host, None);
        assert_eq!(copy.hostname, "10.0.0.5");
        assert_eq!(copy.user, "deploy");
        assert_eq!(copy.port, 2222);
        assert_eq!(copy.identity_file.as_deref(), Some("/keys/web"));
        assert_eq!(copy.password.as_deref(), Some("keep-me"));
        assert_eq!(copy.proxy_jump.as_deref(), Some("bastion"));
        assert_eq!(copy.tags, ["prod"]);
        assert_eq!(copy.group_id.as_deref(), Some("production"));
        assert_eq!(copy.notes.as_deref(), Some("primary"));
    }

    #[test]
    fn clone_rejects_an_existing_copy_without_overwriting_it() {
        let source = Host {
            name: "web".to_string(),
            hostname: "source.example.com".to_string(),
            source: HostSource::Manual,
            ..Host::default()
        };
        let existing = Host {
            name: "web-Copy".to_string(),
            hostname: "existing.example.com".to_string(),
            source: HostSource::Manual,
            ..Host::default()
        };
        let mut hosts = vec![existing];
        let error = clone_into(&mut hosts, source).expect_err("duplicate clone must fail");
        assert!(error.contains("web-Copy"));
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0].hostname, "existing.example.com");
    }

    #[test]
    fn upsert_replaces_editable_fields_in_place() {
        let mut hosts = vec![Host {
            name: "web".to_string(),
            hostname: "old.example.com".to_string(),
            notes: Some("old".to_string()),
            source: HostSource::Manual,
            ..Host::default()
        }];
        let mut edit = input("web");
        edit.hostname = "new.example.com".to_string();
        edit.notes = Some("new".to_string());
        upsert(&mut hosts, edit, None);
        assert_eq!(hosts.len(), 1, "edit is in-place, not an append");
        assert_eq!(hosts[0].hostname, "new.example.com");
        assert_eq!(hosts[0].notes.as_deref(), Some("new"));
    }

    #[test]
    fn upsert_preserves_secrets_and_metadata_the_form_cannot_see() {
        // The edit form is seeded from `HostDto`, which omits password/identity (§3.4);
        // a blank submission must not wipe them, nor the key-setup metadata. `proxy_jump`
        // is now editable in the form, so submitting `None` clears it.
        let mut hosts = vec![Host {
            name: "web".to_string(),
            password: Some("keep-me".to_string()),
            identity_file: Some("/keys/id".to_string()),
            proxy_jump: Some("bastion".to_string()),
            identities_only: true,
            key_setup_date: Some("2026-01-01".to_string()),
            password_auth_disabled: Some(true),
            original_ssh_host: Some("web-old".to_string()),
            source: HostSource::Manual,
            ..Host::default()
        }];
        upsert(&mut hosts, input("web"), None);
        let h = &hosts[0];
        assert!(h.identities_only);
        assert_eq!(h.password.as_deref(), Some("keep-me"));
        assert_eq!(h.identity_file.as_deref(), Some("/keys/id"));
        assert!(h.proxy_jump.is_none());
        assert_eq!(h.key_setup_date.as_deref(), Some("2026-01-01"));
        assert_eq!(h.password_auth_disabled, Some(true));
        assert_eq!(h.original_ssh_host.as_deref(), Some("web-old"));
    }

    #[test]
    fn renaming_a_manual_host_preserves_backend_fields_and_position() {
        let mut hosts = vec![
            Host {
                name: "web".to_string(),
                password: Some("keep-me".to_string()),
                identity_file: Some("/keys/id".to_string()),
                proxy_jump: Some("bastion".to_string()),
                group_id: Some("prod".to_string()),
                source: HostSource::Manual,
                ..Host::default()
            },
            Host {
                name: "api".to_string(),
                source: HostSource::Manual,
                ..Host::default()
            },
        ];
        let previous = hosts[0].clone();
        let mut edit = input("web-renamed");
        edit.hostname = "new.example.com".to_string();
        edit.proxy_jump = Some("bastion".to_string());
        edit.group_id = Some("prod".to_string());

        save_host_entry(&mut hosts, edit, Some(previous), None).expect("rename host");

        assert_eq!(
            hosts
                .iter()
                .map(|host| host.name.as_str())
                .collect::<Vec<_>>(),
            ["web-renamed", "api"]
        );
        let renamed = &hosts[0];
        assert_eq!(renamed.hostname, "new.example.com");
        assert_eq!(renamed.password.as_deref(), Some("keep-me"));
        assert_eq!(renamed.identity_file.as_deref(), Some("/keys/id"));
        assert_eq!(renamed.proxy_jump.as_deref(), Some("bastion"));
        assert_eq!(renamed.group_id.as_deref(), Some("prod"));
    }

    #[test]
    fn renaming_an_ssh_config_host_keeps_its_import_origin_and_key() {
        let imported = Host {
            name: "internal".to_string(),
            identity_file: Some("/keys/id_ed25519".to_string()),
            proxy_jump: Some("public-proxy".to_string()),
            source: HostSource::SshConfig,
            ..Host::default()
        };
        let mut edit = input("internal-renamed");
        edit.hostname = "10.0.0.9".to_string();
        edit.proxy_jump = Some("public-proxy".to_string());

        let mut hosts = vec![];
        save_host_entry(&mut hosts, edit, Some(imported), None).expect("rename import");

        let renamed = &hosts[0];
        assert_eq!(renamed.name, "internal-renamed");
        assert_eq!(renamed.source, HostSource::Manual);
        assert_eq!(renamed.identity_file.as_deref(), Some("/keys/id_ed25519"));
        assert_eq!(renamed.proxy_jump.as_deref(), Some("public-proxy"));
        assert_eq!(renamed.original_ssh_host.as_deref(), Some("internal"));
    }

    #[test]
    fn renaming_to_an_existing_manual_name_is_rejected() {
        let mut hosts = vec![
            Host {
                name: "web".to_string(),
                source: HostSource::Manual,
                ..Host::default()
            },
            Host {
                name: "api".to_string(),
                source: HostSource::Manual,
                ..Host::default()
            },
        ];
        let previous = hosts[0].clone();
        let error = save_host_entry(&mut hosts, input("api"), Some(previous), None)
            .expect_err("duplicate rename");
        assert_eq!(error, "A host named 'api' already exists");
        assert_eq!(hosts[0].name, "web");
    }

    #[test]
    fn adopting_an_ssh_config_host_keeps_its_bastion_and_key() {
        // Editing an import writes a manual copy. `HostDto` carries neither `proxyJump`
        // nor the identity path (§3.4), so the form submits both blank — dropping them
        // would leave the copy dialling the target address direct.
        let imported = Host {
            name: "internal".to_string(),
            hostname: "10.0.0.9".to_string(),
            proxy_jump: Some("public-proxy".to_string()),
            identity_file: Some("/keys/id_ed25519".to_string()),
            identities_only: true,
            source: HostSource::SshConfig,
            ..Host::default()
        };
        let mut hosts = vec![];
        let mut edit = input("internal");
        edit.proxy_jump = Some("public-proxy".to_string());
        edit.notes = Some("adopted".to_string());
        upsert(&mut hosts, edit, Some(imported));

        assert_eq!(hosts.len(), 1);
        let h = &hosts[0];
        assert!(
            h.identities_only,
            "the copy would offer every agent key again"
        );
        assert_eq!(
            h.source,
            HostSource::Manual,
            "the copy is what hosts.toml holds"
        );
        assert_eq!(h.proxy_jump.as_deref(), Some("public-proxy"));
        assert_eq!(h.identity_file.as_deref(), Some("/keys/id_ed25519"));
        assert_eq!(h.notes.as_deref(), Some("adopted"));
        assert_eq!(
            h.original_ssh_host.as_deref(),
            Some("internal"),
            "the copy records which import it shadows, so a later rename still hides it"
        );
    }

    #[test]
    fn an_explicit_identity_wins_over_the_imported_one() {
        let imported = Host {
            name: "internal".to_string(),
            identity_file: Some("/keys/from-ssh-config".to_string()),
            source: HostSource::SshConfig,
            ..Host::default()
        };
        let mut hosts = vec![];
        let mut edit = input("internal");
        edit.identity_file = Some("/keys/typed-by-hand".to_string());
        upsert(&mut hosts, edit, Some(imported));
        assert_eq!(
            hosts[0].identity_file.as_deref(),
            Some("/keys/typed-by-hand")
        );
    }

    #[test]
    fn upsert_keeps_a_monitoring_mode_the_payload_left_out() {
        let mut hosts = vec![Host {
            name: "fw".to_string(),
            monitoring: MonitorMode::TcpPort,
            monitor_port: Some(8443),
            source: HostSource::Manual,
            ..Host::default()
        }];

        upsert(&mut hosts, input("fw"), None);

        // Silently reverting to SSH would start logging in to a device the user
        // deliberately put on a reachability probe.
        assert_eq!(hosts[0].monitoring, MonitorMode::TcpPort);
        assert_eq!(hosts[0].monitor_port, Some(8443));
    }

    #[test]
    fn upsert_applies_a_monitoring_mode_the_payload_carries() {
        let mut hosts = vec![Host {
            name: "fw".to_string(),
            monitoring: MonitorMode::TcpPort,
            monitor_port: Some(8443),
            source: HostSource::Manual,
            ..Host::default()
        }];

        let mut back_to_ssh = input("fw");
        back_to_ssh.monitoring = Some(MonitorModeDto::Ssh);
        upsert(&mut hosts, back_to_ssh, None);

        assert_eq!(hosts[0].monitoring, MonitorMode::Ssh);
    }

    #[test]
    fn upsert_overwrites_a_secret_when_a_new_one_is_provided() {
        let mut hosts = vec![Host {
            name: "web".to_string(),
            password: Some("old".to_string()),
            source: HostSource::Manual,
            ..Host::default()
        }];
        let mut edit = input("web");
        edit.password = Some("rotated".to_string());
        upsert(&mut hosts, edit, None);
        assert_eq!(hosts[0].password.as_deref(), Some("rotated"));
    }

    #[test]
    fn remove_drops_only_the_named_host() {
        let mut hosts = vec![
            Host {
                name: "a".to_string(),
                ..Host::default()
            },
            Host {
                name: "b".to_string(),
                ..Host::default()
            },
        ];
        remove(&mut hosts, "a");
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0].name, "b");
    }

    #[test]
    fn remove_is_a_no_op_for_a_missing_name() {
        // An SSH-config name (absent from hosts.toml) or an already-gone one changes
        // nothing — the desired end state already holds (tech-gui.md §4.2).
        let mut hosts = vec![Host {
            name: "a".to_string(),
            ..Host::default()
        }];
        remove(&mut hosts, "ghost");
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0].name, "a");
    }

    #[test]
    fn upsert_takes_forwards_and_autostart_from_the_form() {
        // Both are on the form, so an edit replaces them outright — clearing the list
        // must clear it, not fall back to the stored rules.
        let mut hosts = vec![Host {
            name: "nas".to_string(),
            local_forwards: vec!["9443:localhost:9443".parse().expect("rule")],
            tunnel_autostart: true,
            ..Host::default()
        }];
        upsert(&mut hosts, input("nas"), None);
        assert!(hosts[0].local_forwards.is_empty());
        assert!(!hosts[0].tunnel_autostart);
    }

    #[test]
    fn upsert_takes_agent_forwarding_from_the_form() {
        // On the form, so switching it off must switch it off.
        let mut hosts = vec![Host {
            name: "lab".to_string(),
            forward_agent: true,
            ..Host::default()
        }];
        upsert(&mut hosts, input("lab"), None);
        assert!(!hosts[0].forward_agent);

        let mut on = input("lab");
        on.forward_agent = true;
        upsert(&mut hosts, on, None);
        assert!(hosts[0].forward_agent);
    }
}
