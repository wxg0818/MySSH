//! Built-in snippet templates, never written to `snippets.toml`.
//!
//! The list lives in `assets/snippet_templates.toml`, compiled in with
//! `include_str!`, so it ships as data rather than code. The list is read-only in
//! every build (2026-12-11): to change it, edit the file and rebuild — the tests
//! hold it to [`validate`].
//!
//! Commands target a POSIX `sh` on Linux (systemd, journalctl, docker). Frontends
//! run them as `sh -c '…'` with every parameter value single-quoted, so a value is
//! always exactly one shell word. A `{{token}}` that is not a declared parameter —
//! docker's `{{.Names}}`, for one — is left as written.

use std::collections::HashSet;
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};

/// Prefix that keys a template on the wire, so it can never collide with a user
/// snippet name (saving a snippet whose name carries it is refused).
pub const TEMPLATE_PREFIX: &str = "builtin:";

/// The shipped list.
const SHIPPED: &str = include_str!("../../assets/snippet_templates.toml");

/// The sidebar group a template is listed under.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TemplateCategory {
    System,
    Service,
    Logs,
    Network,
    Container,
}

/// How a template runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunMode {
    /// One-shot over a fresh SSH session; the output shows once the command exits.
    #[default]
    Exec,
    /// Typed into a new terminal tab, for commands that keep running, such as a
    /// log follow; the user stops it with Ctrl+C.
    Terminal,
}

impl RunMode {
    fn is_exec(&self) -> bool {
        *self == Self::Exec
    }
}

/// One `{{name}}` placeholder of a template.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TemplateParam {
    pub name: String,
    /// What the run dialog shows next to the placeholder (Chinese / English).
    pub label: String,
    pub label_en: String,
    /// Used when the value is left blank; `None` makes the parameter required.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<String>,
}

/// A command template. Field order is the file's key order; `params` comes last
/// because it is written as tables.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SnippetTemplate {
    /// Stable id; the wire key is `TEMPLATE_PREFIX` + `id`.
    pub id: String,
    pub category: TemplateCategory,
    /// Display name and one-line description, Chinese and English; the frontend
    /// picks one by its interface language. The command itself is never translated.
    pub name: String,
    pub name_en: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub description_en: String,
    pub command: String,
    /// Changes the host: the run dialog warns first, and a non-zero exit status
    /// reads as a failure.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub mutating: bool,
    #[serde(default, skip_serializing_if = "RunMode::is_exec")]
    pub run_mode: RunMode,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub params: Vec<TemplateParam>,
}

#[derive(Deserialize)]
struct TemplatesFile {
    #[serde(default)]
    templates: Vec<SnippetTemplate>,
}

/// The shipped list, parsed once.
static TEMPLATES: LazyLock<Vec<SnippetTemplate>> = LazyLock::new(|| {
    parse(SHIPPED).unwrap_or_else(|errors| {
        // The tests hold the shipped file to `validate`, so this only fires on a
        // hand edit that was never tested; a missing list beats a crash.
        tracing::error!(errors = %errors.join("; "), "built-in snippet templates unreadable");
        Vec::new()
    })
});

/// Every built-in template, in display order.
pub fn templates() -> Vec<SnippetTemplate> {
    TEMPLATES.clone()
}

/// The template behind a wire key such as `builtin:svc.restart`.
pub fn find_template(key: &str) -> Option<SnippetTemplate> {
    let id = key.strip_prefix(TEMPLATE_PREFIX)?;
    TEMPLATES.iter().find(|t| t.id == id).cloned()
}

/// Reads and validates a templates file.
///
/// # Errors
/// The text is not valid TOML of this shape, or the list fails [`validate`].
pub fn parse(text: &str) -> Result<Vec<SnippetTemplate>, Vec<String>> {
    let file: TemplatesFile = toml::from_str(text).map_err(|e| vec![e.to_string()])?;
    validate(&file.templates)?;
    Ok(file.templates)
}

/// Every problem with `list`, all at once so one test run names them all: ids that are
/// missing, malformed or repeated; a blank name or command; a parameter that is
/// malformed, repeated, unlabelled or not used by its command.
///
/// # Errors
/// One message per problem, each naming the template it is about.
pub fn validate(list: &[SnippetTemplate]) -> Result<(), Vec<String>> {
    let mut errors = Vec::new();
    let mut ids = HashSet::new();
    for t in list {
        let who = if t.id.is_empty() {
            "(no id)"
        } else {
            t.id.as_str()
        };
        if !valid_id(&t.id) {
            errors.push(format!(
                "{who}: the id must look like `group.name` (lowercase letters, digits, `_`)"
            ));
        }
        if !ids.insert(t.id.as_str()) {
            errors.push(format!("{who}: another template already has this id"));
        }
        if t.name.trim().is_empty() || t.name_en.trim().is_empty() {
            errors.push(format!(
                "{who}: both names, Chinese and English, are required"
            ));
        }
        if t.command.trim().is_empty() {
            errors.push(format!("{who}: the command is required"));
        }
        let mut names = HashSet::new();
        for p in &t.params {
            if !valid_param(&p.name) {
                errors.push(format!(
                    "{who}: parameter `{}` may use only letters, digits and `_`",
                    p.name
                ));
            } else if !names.insert(p.name.as_str()) {
                errors.push(format!("{who}: parameter `{}` is declared twice", p.name));
            } else if !t.command.contains(&format!("{{{{{}}}}}", p.name)) {
                errors.push(format!(
                    "{who}: parameter `{}` is declared but the command never uses {{{{{}}}}}",
                    p.name, p.name
                ));
            }
            if p.label.trim().is_empty() || p.label_en.trim().is_empty() {
                errors.push(format!("{who}: parameter `{}` needs both labels", p.name));
            }
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

fn valid_id(id: &str) -> bool {
    let part = |s: &str| {
        !s.is_empty()
            && s.chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
    };
    matches!(id.split_once('.'), Some((group, name)) if part(group) && part(name))
}

fn valid_param(name: &str) -> bool {
    !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shipped() -> Vec<SnippetTemplate> {
        parse(SHIPPED)
            .unwrap_or_else(|errors| panic!("shipped templates invalid:\n{}", errors.join("\n")))
    }

    fn sample(id: &str, category: TemplateCategory) -> SnippetTemplate {
        SnippetTemplate {
            id: id.to_string(),
            category,
            name: String::from("示例"),
            name_en: String::from("Sample"),
            description: String::new(),
            description_en: String::new(),
            command: String::from("echo {{x}}"),
            mutating: false,
            run_mode: RunMode::Exec,
            params: vec![TemplateParam {
                name: String::from("x"),
                label: String::from("值"),
                label_en: String::from("Value"),
                default: None,
            }],
        }
    }

    #[test]
    fn the_shipped_file_is_valid() {
        assert!(!shipped().is_empty());
    }

    #[test]
    fn every_category_has_a_template() {
        let list = shipped();
        for c in [
            TemplateCategory::System,
            TemplateCategory::Service,
            TemplateCategory::Logs,
            TemplateCategory::Network,
            TemplateCategory::Container,
        ] {
            assert!(list.iter().any(|t| t.category == c), "{c:?} is empty");
        }
    }

    #[test]
    fn service_changes_never_wait_on_a_sudo_password() {
        for t in shipped()
            .iter()
            .filter(|t| t.mutating && t.category == TemplateCategory::Service)
        {
            assert!(t.command.contains("sudo -n"), "{}", t.id);
        }
    }

    #[test]
    fn a_streaming_command_runs_in_a_terminal() {
        for t in shipped() {
            if t.command.contains(" -f ") || t.command.contains(" --follow") {
                assert_eq!(t.run_mode, RunMode::Terminal, "{}", t.id);
            }
        }
        assert_eq!(
            find_template("builtin:ctr.follow").map(|t| t.run_mode),
            Some(RunMode::Terminal)
        );
    }

    #[test]
    fn a_template_is_found_only_by_its_prefixed_key() {
        assert_eq!(
            find_template("builtin:svc.restart").map(|t| t.id),
            Some(String::from("svc.restart"))
        );
        assert!(find_template("svc.restart").is_none());
        assert!(find_template("builtin:nope").is_none());
    }

    #[test]
    fn validation_names_every_problem() {
        let mut bad = sample("Bad Id", TemplateCategory::System);
        bad.name_en.clear();
        bad.params.push(TemplateParam {
            name: String::from("unused"),
            label: String::from("未用"),
            label_en: String::new(),
            default: None,
        });
        let twin = sample("sys.twin", TemplateCategory::System);
        let errors = validate(&[bad, twin.clone(), twin]).expect_err("invalid");
        let all = errors.join("\n");
        for needle in [
            "group.name",
            "both names",
            "never uses {{unused}}",
            "needs both labels",
            "already has this id",
        ] {
            assert!(all.contains(needle), "missing `{needle}` in:\n{all}");
        }
    }
}
