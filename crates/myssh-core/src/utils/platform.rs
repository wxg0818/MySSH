use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Rolling log files older than this many days are pruned at startup.
pub const LOG_RETENTION_DAYS: u64 = 7;

pub const LOG_FILE_PREFIX: &str = "myssh.log";
const LEGACY_LOG_FILE_PREFIX: &str = "omnyssh.log";

#[cfg(target_os = "macos")]
const LOG_DIR_NAME: &str = "MySSH";
#[cfg(not(target_os = "macos"))]
const LOG_DIR_NAME: &str = "myssh";

/// Returns the path to the user's SSH config file.
///
/// - Linux / macOS: `~/.ssh/config`
/// - Windows:       `%USERPROFILE%\.ssh\config`
///
/// Uses the `dirs` crate so we never hardcode `~`.
pub fn ssh_config_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".ssh").join("config"))
}

/// Resolves the shared GUI and TUI config directory. Existing installations
/// continue reading and writing their legacy directory without moving files.
pub fn app_config_dir() -> Option<PathBuf> {
    dirs::config_dir().map(|base| app_config_dir_in(&base))
}

/// Returns the directory for application logs.
///
/// The log path uses the current brand regardless of where config is stored.
pub fn app_log_dir() -> Option<PathBuf> {
    dirs::config_dir().map(|base| base.join(LOG_DIR_NAME))
}

fn app_config_dir_in(base: &Path) -> PathBuf {
    let current = base.join("myssh");
    let legacy = base.join("omnyssh");
    // Logging can create the current directory before any config is saved.
    if has_config_file(&current) || !legacy.is_dir() {
        current
    } else {
        legacy
    }
}

fn has_config_file(dir: &Path) -> bool {
    ["hosts.toml", "config.toml", "snippets.toml"]
        .into_iter()
        .any(|name| dir.join(name).is_file())
}

/// Returns the path to the main application config file.
pub fn app_config_path() -> Option<PathBuf> {
    app_config_dir().map(|d| d.join("config.toml"))
}

/// Returns the path to the hosts config file.
pub fn hosts_config_path() -> Option<PathBuf> {
    app_config_dir().map(|d| d.join("hosts.toml"))
}

/// Returns the path to the snippets config file.
pub fn snippets_config_path() -> Option<PathBuf> {
    app_config_dir().map(|d| d.join("snippets.toml"))
}

/// Returns the path to the shared ProxyJump history file.
pub fn jump_history_path() -> Option<PathBuf> {
    app_config_dir().map(|d| d.join("jump_history.toml"))
}

/// Removes rolling log files in `log_dir` older than `max_age_days`.
///
/// Best-effort and fault-tolerant: a missing directory, an unreadable entry,
/// or a failed delete is skipped rather than propagated, so log cleanup never
/// blocks application startup. Ages use the filesystem modification time on
/// every OS. Both the current and legacy rolling log names are recognized.
///
/// Returns the number of files removed.
pub fn cleanup_old_logs(log_dir: &Path, max_age_days: u64) -> usize {
    let entries = match std::fs::read_dir(log_dir) {
        Ok(entries) => entries,
        Err(_) => return 0,
    };

    let max_age = Duration::from_secs(max_age_days * 24 * 60 * 60);
    let now = SystemTime::now();
    let mut removed = 0;

    for entry in entries.flatten() {
        let path = entry.path();

        let is_log_file = path
            .file_name()
            .and_then(|name| name.to_str())
            .map(|name| {
                [LOG_FILE_PREFIX, LEGACY_LOG_FILE_PREFIX]
                    .into_iter()
                    .any(|prefix| {
                        name == prefix
                            || name
                                .strip_prefix(prefix)
                                .is_some_and(|suffix| suffix.starts_with('.'))
                    })
            })
            .unwrap_or(false);
        if !is_log_file {
            continue;
        }

        let modified = match entry.metadata().and_then(|meta| meta.modified()) {
            Ok(modified) => modified,
            Err(_) => continue,
        };

        // `duration_since` errors on files dated in the future (clock skew);
        // treat those as recent and keep them.
        if let Ok(age) = now.duration_since(modified) {
            if age > max_age && std::fs::remove_file(&path).is_ok() {
                removed += 1;
            }
        }
    }

    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_directory_keeps_legacy_data_and_prefers_an_existing_myssh_directory() {
        let base = tempfile::tempdir().unwrap();
        let base = base.path();
        let current = base.join("myssh");
        let legacy = base.join("omnyssh");
        assert_eq!(app_config_dir_in(base), current);

        std::fs::create_dir(&legacy).unwrap();
        std::fs::write(legacy.join("hosts.toml"), "hosts = []\n").unwrap();
        assert_eq!(app_config_dir_in(base), legacy);

        std::fs::create_dir(&current).unwrap();
        std::fs::write(current.join("hosts.toml"), "hosts = []\n").unwrap();
        assert_eq!(app_config_dir_in(base), current);
        assert!(legacy.is_dir());
    }

    #[test]
    fn log_directory_uses_the_current_brand_name() {
        let base = tempfile::tempdir().unwrap();
        let expected = if cfg!(target_os = "macos") {
            base.path().join("MySSH")
        } else {
            base.path().join("myssh")
        };
        assert_eq!(base.path().join(LOG_DIR_NAME), expected);
    }

    #[test]
    fn config_directory_ignores_a_log_only_current_directory() {
        let base = tempfile::tempdir().unwrap();
        let current = base.path().join("myssh");
        let legacy = base.path().join("omnyssh");
        std::fs::create_dir(&current).unwrap();
        std::fs::create_dir(&legacy).unwrap();
        std::fs::write(legacy.join("hosts.toml"), "hosts = []\n").unwrap();
        std::fs::write(current.join(LOG_FILE_PREFIX), "").unwrap();

        assert_eq!(app_config_dir_in(base.path()), legacy);

        std::fs::write(current.join("hosts.toml"), "hosts = []\n").unwrap();
        assert_eq!(app_config_dir_in(base.path()), current);
    }
}
