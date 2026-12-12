use anyhow::Context;
use serde::{Deserialize, Serialize};

use crate::ssh::client::Host;
use crate::utils::platform;

/// Scope of a command snippet.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SnippetScope {
    /// Available for any host.
    Global,
    /// Available only for a specific host (identified by name).
    Host,
}

/// A saved command snippet stored in `~/.config/myssh/snippets.toml`.
/// Mirrors the format defined in §7 of the technical specification.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Snippet {
    pub name: String,
    pub command: String,
    pub scope: SnippetScope,
    /// The one host of a host-scoped snippet. It stays the only target key a
    /// single-host snippet writes, so the file reads the same to older versions.
    pub host: Option<String>,
    /// The hosts of a snippet that targets more than one, or a host and a tag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hosts: Option<Vec<String>>,
    /// Host tags, resolved when the snippet runs: every host carrying one of them
    /// is a target, including hosts added after the snippet was saved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_tags: Option<Vec<String>>,
    pub tags: Option<Vec<String>>,
    /// Named placeholder parameters, e.g. `["service_name"]`.
    pub params: Option<Vec<String>>,
}

impl Snippet {
    /// The hosts named outright (`host` and `hosts`), in order, without repeats.
    pub fn fixed_hosts(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for name in self.host.iter().chain(self.hosts.iter().flatten()) {
            if !name.is_empty() && !out.contains(name) {
                out.push(name.clone());
            }
        }
        out
    }

    /// The host tags this snippet targets.
    pub fn host_tags(&self) -> &[String] {
        self.host_tags.as_deref().unwrap_or(&[])
    }

    /// Sets the hosts and host tags a snippet runs on, in the sparse on-disk shape:
    /// one host and no tag stays the single `host` key older versions wrote;
    /// anything more goes to `hosts` / `host_tags`. Names are trimmed and repeats
    /// dropped.
    pub fn set_targets(
        &mut self,
        hosts: impl IntoIterator<Item = String>,
        tags: impl IntoIterator<Item = String>,
    ) {
        let hosts = distinct_trimmed(hosts);
        let tags = distinct_trimmed(tags);
        if hosts.len() == 1 && tags.is_empty() {
            self.host = hosts.into_iter().next();
            self.hosts = None;
        } else {
            self.host = None;
            self.hosts = (!hosts.is_empty()).then_some(hosts);
        }
        self.host_tags = (!tags.is_empty()).then_some(tags);
    }

    /// The hosts a host-scoped snippet runs on now: the named ones that still exist,
    /// then every host carrying one of its tags, in host-list order, without
    /// repeats. A global snippet names none — the caller picks.
    pub fn target_hosts(&self, known: &[Host]) -> Vec<String> {
        if self.scope != SnippetScope::Host {
            return Vec::new();
        }
        let mut out: Vec<String> = Vec::new();
        for name in self.fixed_hosts() {
            if known.iter().any(|h| h.name == name) && !out.contains(&name) {
                out.push(name);
            }
        }
        let tags = self.host_tags();
        for host in known {
            if host.tags.iter().any(|t| tags.contains(t)) && !out.contains(&host.name) {
                out.push(host.name.clone());
            }
        }
        out
    }

    /// A short label for the targets: `web-1`, `web-1 +2`, `#prod`, or `?` when a
    /// host-scoped snippet names nothing.
    pub fn targets_label(&self) -> String {
        let hosts = self.fixed_hosts();
        let mut parts = Vec::new();
        match hosts.len() {
            0 => {}
            1 => parts.push(hosts[0].clone()),
            n => parts.push(format!("{} +{}", hosts[0], n - 1)),
        }
        parts.extend(self.host_tags().iter().map(|t| format!("#{t}")));
        if parts.is_empty() {
            String::from("?")
        } else {
            parts.join(" ")
        }
    }
}

fn distinct_trimmed(values: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for value in values {
        let value = value.trim();
        if !value.is_empty() && !out.iter().any(|v| v == value) {
            out.push(value.to_string());
        }
    }
    out
}

/// Root container that maps to the TOML array-of-tables format.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct SnippetsFile {
    #[serde(default)]
    pub snippets: Vec<Snippet>,
}

/// Loads snippets from `~/.config/myssh/snippets.toml`.
///
/// Returns an empty `Vec` if the file does not exist yet.
///
/// # Errors
/// Returns an error if the file exists but cannot be read or parsed.
pub fn load_snippets() -> anyhow::Result<Vec<Snippet>> {
    let path = platform::snippets_config_path().context("Cannot determine snippets config path")?;

    if !path.exists() {
        return Ok(Vec::new());
    }

    let content = std::fs::read_to_string(&path)
        .with_context(|| format!("Failed to read {}", path.display()))?;

    let file: SnippetsFile =
        toml::from_str(&content).with_context(|| format!("Failed to parse {}", path.display()))?;

    Ok(file.snippets)
}

/// Persists snippets to `~/.config/myssh/snippets.toml`.
///
/// # Errors
/// Returns an error if the directory cannot be created or the file cannot
/// be written.
pub fn save_snippets(snippets: &[Snippet]) -> anyhow::Result<()> {
    let dir = platform::app_config_dir().context("Cannot determine app config directory")?;

    std::fs::create_dir_all(&dir)
        .with_context(|| format!("Failed to create directory {}", dir.display()))?;

    let path = dir.join("snippets.toml");

    let file = SnippetsFile {
        snippets: snippets.to_vec(),
    };
    let content = toml::to_string_pretty(&file).context("Failed to serialise snippets")?;

    // Write to a temp file and rename for atomic replacement (avoids a corrupt
    // snippets.toml if the process is interrupted mid-write).
    let tmp_path = path.with_extension("toml.tmp");
    std::fs::write(&tmp_path, &content)
        .with_context(|| format!("Failed to write {}", tmp_path.display()))?;
    if let Err(e) = std::fs::rename(&tmp_path, &path) {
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
        let perms = std::fs::Permissions::from_mode(0o600);
        let _ = std::fs::set_permissions(&path, perms);
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host_snippet() -> Snippet {
        Snippet {
            name: String::from("deploy"),
            command: String::from("true"),
            scope: SnippetScope::Host,
            host: None,
            hosts: None,
            host_tags: None,
            tags: None,
            params: None,
        }
    }

    fn host(name: &str, tags: &[&str]) -> Host {
        Host {
            name: name.to_string(),
            hostname: String::from("10.0.0.1"),
            tags: tags.iter().map(|t| t.to_string()).collect(),
            ..Host::default()
        }
    }

    fn to_toml(snippet: &Snippet) -> String {
        toml::to_string(&SnippetsFile {
            snippets: vec![snippet.clone()],
        })
        .expect("serialise")
    }

    fn from_toml(text: &str) -> Snippet {
        let file: SnippetsFile = toml::from_str(text).expect("parse");
        file.snippets.into_iter().next().expect("one snippet")
    }

    #[test]
    fn a_file_from_before_multi_host_targets_still_reads() {
        let s = from_toml(
            "[[snippets]]\nname = \"r\"\ncommand = \"x\"\nscope = \"host\"\nhost = \"web\"\n",
        );
        assert_eq!(s.fixed_hosts(), ["web"]);
        assert!(s.host_tags().is_empty());
    }

    #[test]
    fn a_single_host_is_written_as_before() {
        let mut s = host_snippet();
        s.set_targets([String::from(" web ")], []);
        let text = to_toml(&s);
        assert!(text.contains("host = \"web\""), "{text}");
        assert!(
            !text.contains("hosts") && !text.contains("host_tags"),
            "{text}"
        );
    }

    #[test]
    fn several_hosts_and_tags_round_trip() {
        let mut s = host_snippet();
        s.set_targets(
            ["web".into(), "db".into(), "web".into()],
            ["prod".into(), "".into()],
        );
        let back = from_toml(&to_toml(&s));
        assert_eq!(back.host, None);
        assert_eq!(back.fixed_hosts(), ["web", "db"]);
        assert_eq!(back.host_tags(), ["prod"]);
    }

    #[test]
    fn targets_resolve_named_hosts_then_tagged_ones_once_each() {
        let mut s = host_snippet();
        s.set_targets(["db".into(), "gone".into()], ["prod".into()]);
        let known = [
            host("web", &["prod"]),
            host("db", &["prod"]),
            host("dev", &["test"]),
        ];
        // `gone` no longer exists; `db` is both named and tagged.
        assert_eq!(s.target_hosts(&known), ["db", "web"]);
    }

    #[test]
    fn a_global_snippet_names_no_targets() {
        let mut s = host_snippet();
        s.set_targets(["web".into()], []);
        s.scope = SnippetScope::Global;
        assert!(s.target_hosts(&[host("web", &[])]).is_empty());
    }

    #[test]
    fn the_targets_label_is_short() {
        let mut s = host_snippet();
        assert_eq!(s.targets_label(), "?");
        s.set_targets(["web".into()], []);
        assert_eq!(s.targets_label(), "web");
        s.set_targets(["web".into(), "db".into(), "dev".into()], ["prod".into()]);
        assert_eq!(s.targets_label(), "web +2 #prod");
    }
}
