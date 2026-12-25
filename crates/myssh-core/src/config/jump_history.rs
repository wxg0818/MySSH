//! Shared ProxyJump history (`~/.config/myssh/jump_history.toml`).
//!
//! Stores manually entered jump specs (e.g. `ops@10.0.0.9:2223` or multi-hop
//! chains) independently of `hosts.toml` so both GUI and TUI can offer recent
//! entries in the ProxyJump combobox/picker.

use std::path::Path;
use std::sync::Mutex;

use anyhow::Context;
use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::utils::platform;

/// Maximum number of remembered ProxyJump entries kept on disk.
pub const MAX_JUMP_HISTORY: usize = 20;

/// One remembered ProxyJump entry, ordered most-recently-used first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JumpHistoryEntry {
    pub value: String,
    pub last_used: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct JumpHistoryFile {
    #[serde(default)]
    entries: Vec<JumpHistoryEntry>,
}

static WRITE_LOCK: Mutex<()> = Mutex::new(());

fn normalize(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("none") {
        None
    } else {
        Some(trimmed)
    }
}

fn sort_and_trim(entries: &mut Vec<JumpHistoryEntry>) {
    entries.sort_by(|a, b| {
        b.last_used
            .cmp(&a.last_used)
            .then_with(|| a.value.cmp(&b.value))
    });
    entries.truncate(MAX_JUMP_HISTORY);
}

fn read_file(path: &Path) -> anyhow::Result<JumpHistoryFile> {
    let contents = match std::fs::read_to_string(path) {
        Ok(contents) => contents,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(JumpHistoryFile::default()),
        Err(e) => return Err(e).with_context(|| format!("Failed to read {}", path.display())),
    };
    let mut file: JumpHistoryFile =
        toml::from_str(&contents).with_context(|| format!("Failed to parse {}", path.display()))?;
    sort_and_trim(&mut file.entries);
    Ok(file)
}

fn write_file(path: &Path, file: &JumpHistoryFile) -> anyhow::Result<()> {
    let dir = path
        .parent()
        .context("Cannot determine jump history config directory")?;
    std::fs::create_dir_all(dir)
        .with_context(|| format!("Failed to create directory {}", dir.display()))?;
    let content = toml::to_string_pretty(file).context("Failed to serialise jump history")?;
    let tmp_path = path.with_extension("toml.tmp");
    std::fs::write(&tmp_path, content)
        .with_context(|| format!("Failed to write {}", tmp_path.display()))?;
    if let Err(e) = std::fs::rename(&tmp_path, path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(e).with_context(|| {
            format!(
                "Failed to rename {} to {}",
                tmp_path.display(),
                path.display()
            )
        });
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// Loads remembered ProxyJump entries sorted by `last_used` descending.
/// Returns an empty list if the file does not exist or cannot be resolved.
pub fn load() -> Vec<JumpHistoryEntry> {
    let Some(path) = platform::jump_history_path() else {
        return Vec::new();
    };
    load_from(&path).unwrap_or_default()
}

/// Loads remembered entries from an explicit file path.
pub fn load_from(path: &Path) -> anyhow::Result<Vec<JumpHistoryEntry>> {
    Ok(read_file(path)?.entries)
}

/// Records `value` as the most recently used ProxyJump entry in the shared file.
/// Blank values and `none` are ignored.
pub fn remember(value: &str) -> anyhow::Result<()> {
    let Some(path) = platform::jump_history_path() else {
        anyhow::bail!("Cannot determine jump history path");
    };
    let _guard = WRITE_LOCK
        .lock()
        .map_err(|_| anyhow::anyhow!("Jump history write lock is unavailable"))?;
    remember_in(&path, value, &Utc::now().to_rfc3339())
}

/// Records `value` with an explicit RFC 3339 timestamp into `path`.
pub fn remember_in(path: &Path, value: &str, timestamp: &str) -> anyhow::Result<()> {
    let Some(normalized) = normalize(value) else {
        return Ok(());
    };
    let mut file = read_file(path)?;
    file.entries.retain(|entry| entry.value != normalized);
    file.entries.push(JumpHistoryEntry {
        value: normalized.to_string(),
        last_used: timestamp.to_string(),
    });
    sort_and_trim(&mut file.entries);
    write_file(path, &file)
}

/// Removes `value` from the shared ProxyJump history.
pub fn forget(value: &str) -> anyhow::Result<()> {
    let Some(path) = platform::jump_history_path() else {
        anyhow::bail!("Cannot determine jump history path");
    };
    let _guard = WRITE_LOCK
        .lock()
        .map_err(|_| anyhow::anyhow!("Jump history write lock is unavailable"))?;
    forget_in(&path, value)
}

/// Removes `value` from an explicit history file path.
pub fn forget_in(path: &Path, value: &str) -> anyhow::Result<()> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let mut file = read_file(path)?;
    let before = file.entries.len();
    file.entries.retain(|entry| entry.value != trimmed);
    if file.entries.len() != before {
        write_file(path, &file)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remember_deduplicates_sorts_and_caps_at_limit() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("jump_history.toml");

        remember_in(&path, "  ", "2026-12-24T01:00:00Z").expect("ignore blank");
        remember_in(&path, "NONE", "2026-12-24T01:00:01Z").expect("ignore none");
        assert!(load_from(&path).expect("load").is_empty());

        for i in 0..(MAX_JUMP_HISTORY + 3) {
            let ts = format!("2026-12-24T01:{:02}:00Z", i);
            remember_in(&path, &format!("jump-{i}"), &ts).expect("remember");
        }
        let entries = load_from(&path).expect("load");
        assert_eq!(entries.len(), MAX_JUMP_HISTORY);
        assert_eq!(entries[0].value, format!("jump-{}", MAX_JUMP_HISTORY + 2));

        // Re-using an older entry bumps it to the top without duplicating.
        remember_in(&path, " jump-5 ", "2026-12-24T02:00:00Z").expect("bump");
        let entries = load_from(&path).expect("load");
        assert_eq!(entries.len(), MAX_JUMP_HISTORY);
        assert_eq!(entries[0].value, "jump-5");
        assert_eq!(entries.iter().filter(|e| e.value == "jump-5").count(), 1);

        forget_in(&path, "jump-5").expect("forget");
        let entries = load_from(&path).expect("load");
        assert!(entries.iter().all(|e| e.value != "jump-5"));
    }
}
