//! Unified one-time host import from external clients (Xshell, OpenSSH Config, ...).
//!
//! Imported hosts are persisted as `HostSource::Manual` with `original_ssh_host = None`.
//! Conflicts are handled non-destructively via `ConflictPolicy::Skip` (default) or
//! `ConflictPolicy::Rename`.

pub mod detect;
pub mod ssh_config_import;
pub mod xshell;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use anyhow::bail;
use serde::{Deserialize, Serialize};

use crate::config::{update_hosts_file, HostGroup, HostsFile};
use crate::ssh::client::{Host, HostSource};

const DEFAULT_GROUP_ICON: &str = "folder";
const DEFAULT_GROUP_COLOR: &str = "slate";
const MAX_GROUP_NAME_CHARS: usize = 60;
const MAX_SCAN_DEPTH: usize = 10;
const MAX_SCANNED_FILES: usize = 2000;
const RESERVED_GROUP_NAMES: &[&str] = &["全部主机", "不指定分组"];
const STRIP_TOP_LEVEL_DIRS: &[&str] = &["sessions", "xmanager", "xshell"];

/// Format selector for host import.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportSource {
    Auto,
    Xshell,
    SshConfig,
}

/// Non-destructive policy for resolving host name conflicts during import.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictPolicy {
    /// Skip conflicting entries and continue importing the remaining ones.
    #[default]
    Skip,
    /// Append a numeric suffix (`name (2)`, `name (3)`, ...) avoiding all occupied names.
    Rename,
}

/// Reason a candidate host conflicts with an existing or earlier entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictKind {
    None,
    ExistingManual,
    ExistingSshConfig,
    DuplicateInBatch,
}

#[derive(Debug, Clone)]
pub struct ImportedHostCandidate {
    pub host: Host,
    pub origin: String,
    pub group_name: Option<String>,
    pub conflict: ConflictKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportWarning {
    pub origin: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkippedEntry {
    pub origin: String,
    pub reason: String,
}

#[derive(Debug, Clone)]
pub struct ImportPreview {
    pub detected_sources: Vec<ImportSource>,
    pub candidates: Vec<ImportedHostCandidate>,
    pub groups_to_create: Vec<String>,
    pub warnings: Vec<ImportWarning>,
    pub skipped: Vec<SkippedEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportResult {
    pub added: usize,
    pub renamed: usize,
    pub skipped: usize,
    pub created_groups: usize,
}

#[derive(Debug, Default)]
pub struct ParsedFileOutput {
    pub entries: Vec<ParsedHostEntry>,
    pub warnings: Vec<ImportWarning>,
    pub skipped: Vec<SkippedEntry>,
}

#[derive(Debug, Clone)]
pub struct ParsedHostEntry {
    pub host: Host,
    pub origin: String,
    pub group_name: Option<String>,
}

/// Parse one or more files / directories and build a non-mutating import preview.
pub fn preview_import(
    paths: &[PathBuf],
    source: ImportSource,
    existing_hosts: &[Host],
    existing_groups: &[HostGroup],
) -> anyhow::Result<ImportPreview> {
    if paths.is_empty() {
        bail!("请至少选择一个要导入的文件或文件夹");
    }

    let mut detected_sources: Vec<ImportSource> = Vec::new();
    let mut parsed_entries: Vec<ParsedHostEntry> = Vec::new();
    let mut warnings: Vec<ImportWarning> = Vec::new();
    let mut skipped: Vec<SkippedEntry> = Vec::new();
    let mut recognized_any_file = false;

    for path in paths {
        if !path.exists() {
            bail!("路径不存在: {}", path.display());
        }

        if path.is_dir() {
            if source == ImportSource::SshConfig {
                skipped.push(SkippedEntry {
                    origin: path.display().to_string(),
                    reason: "OpenSSH Config 来源不支持直接导入文件夹，请选择具体配置文件"
                        .to_string(),
                });
                continue;
            }
            let dir_out = scan_xshell_directory(path)?;
            if !dir_out.entries.is_empty()
                || !dir_out.warnings.is_empty()
                || !dir_out.skipped.is_empty()
            {
                recognized_any_file = true;
                push_unique_source(&mut detected_sources, ImportSource::Xshell);
            }
            parsed_entries.extend(dir_out.entries);
            warnings.extend(dir_out.warnings);
            skipped.extend(dir_out.skipped);
            continue;
        }

        let effective_source = match source {
            ImportSource::Auto => match detect::detect_file_source(path)? {
                Some(detected) => detected,
                None => {
                    skipped.push(SkippedEntry {
                        origin: path.display().to_string(),
                        reason: "无法自动识别文件格式，已跳过（可尝试手动指定来源）".to_string(),
                    });
                    continue;
                }
            },
            explicit => explicit,
        };

        let out = match effective_source {
            ImportSource::Xshell => xshell::parse_xshell_path(path)?,
            ImportSource::SshConfig => ssh_config_import::parse_ssh_config_file(path)?,
            ImportSource::Auto => unreachable!(),
        };

        recognized_any_file = true;
        push_unique_source(&mut detected_sources, effective_source);
        parsed_entries.extend(out.entries);
        warnings.extend(out.warnings);
        skipped.extend(out.skipped);
    }

    if !recognized_any_file && parsed_entries.is_empty() {
        bail!("未能识别任何支持的导入文件，请确认文件格式或手动选择来源软件");
    }

    let existing_manual: HashSet<&str> = existing_hosts
        .iter()
        .filter(|h| h.source == HostSource::Manual)
        .map(|h| h.name.as_str())
        .collect();
    let existing_ssh: HashSet<&str> = existing_hosts
        .iter()
        .filter(|h| h.source == HostSource::SshConfig)
        .map(|h| h.name.as_str())
        .collect();

    let mut seen_in_batch: HashSet<String> = HashSet::new();
    let mut candidates: Vec<ImportedHostCandidate> = Vec::with_capacity(parsed_entries.len());

    for mut entry in parsed_entries {
        entry.host.name = entry.host.name.trim().to_string();
        if entry.host.name.is_empty() {
            entry.host.name = entry.host.hostname.clone();
        }
        entry.host.source = HostSource::Manual;
        entry.host.original_ssh_host = None;

        let conflict = if existing_manual.contains(entry.host.name.as_str()) {
            ConflictKind::ExistingManual
        } else if existing_ssh.contains(entry.host.name.as_str()) {
            ConflictKind::ExistingSshConfig
        } else if seen_in_batch.contains(&entry.host.name) {
            ConflictKind::DuplicateInBatch
        } else {
            ConflictKind::None
        };
        seen_in_batch.insert(entry.host.name.clone());

        candidates.push(ImportedHostCandidate {
            host: entry.host,
            origin: entry.origin,
            group_name: entry.group_name,
            conflict,
        });
    }

    let existing_group_lower: HashSet<String> = existing_groups
        .iter()
        .map(|g| g.name.to_lowercase())
        .collect();
    let mut seen_new_groups: HashSet<String> = HashSet::new();
    let mut groups_to_create: Vec<String> = Vec::new();

    for c in &candidates {
        if let Some(ref gname) = c.group_name {
            let key = gname.to_lowercase();
            if !existing_group_lower.contains(&key) && seen_new_groups.insert(key) {
                groups_to_create.push(gname.clone());
            }
        }
    }

    Ok(ImportPreview {
        detected_sources,
        candidates,
        groups_to_create,
        warnings,
        skipped,
    })
}

/// Apply selected entries from an `ImportPreview` directly to `hosts.toml` in a
/// single atomic write.
pub fn apply_import(
    preview: &ImportPreview,
    selected_indices: &[usize],
    conflict_policy: ConflictPolicy,
    existing_ssh_names: &HashSet<String>,
) -> anyhow::Result<ImportResult> {
    update_hosts_file(|file| {
        apply_import_to_file(
            file,
            preview,
            selected_indices,
            conflict_policy,
            existing_ssh_names,
        )
        .map_err(|e| e.to_string())
    })
}

/// Pure in-memory import settlement operating on a `HostsFile`.
///
/// Re-checks live host names against `file.hosts` and `existing_ssh_names` so
/// concurrent edits between preview and confirm can never overwrite an existing host.
/// Only creates groups that are referenced by at least one actually imported host.
pub fn apply_import_to_file(
    file: &mut HostsFile,
    preview: &ImportPreview,
    selected_indices: &[usize],
    conflict_policy: ConflictPolicy,
    existing_ssh_names: &HashSet<String>,
) -> anyhow::Result<ImportResult> {
    let selected_set: HashSet<usize> = selected_indices.iter().copied().collect();

    let mut occupied_names: HashSet<String> = file.hosts.iter().map(|h| h.name.clone()).collect();
    for ssh_name in existing_ssh_names {
        occupied_names.insert(ssh_name.clone());
    }

    let mut group_id_by_lower: HashMap<String, String> = file
        .groups
        .iter()
        .map(|g| (g.name.to_lowercase(), g.id.clone()))
        .collect();

    let mut added = 0usize;
    let mut renamed = 0usize;
    let mut skipped = preview.skipped.len();
    let mut created_groups = 0usize;

    for (idx, candidate) in preview.candidates.iter().enumerate() {
        if !selected_set.contains(&idx) {
            skipped += 1;
            continue;
        }

        let mut host = candidate.host.clone();
        host.source = HostSource::Manual;
        host.original_ssh_host = None;

        let is_conflict = occupied_names.contains(&host.name);
        if is_conflict {
            match conflict_policy {
                ConflictPolicy::Skip => {
                    skipped += 1;
                    continue;
                }
                ConflictPolicy::Rename => {
                    let unique = next_unique_name(&host.name, &occupied_names);
                    host.name = unique;
                    renamed += 1;
                }
            }
        } else {
            added += 1;
        }

        occupied_names.insert(host.name.clone());

        if let Some(ref group_name) = candidate.group_name {
            let key = group_name.to_lowercase();
            let group_id = if let Some(existing_id) = group_id_by_lower.get(&key) {
                existing_id.clone()
            } else {
                let new_id = generate_group_id()?;
                let new_group = HostGroup {
                    id: new_id.clone(),
                    name: group_name.clone(),
                    icon: DEFAULT_GROUP_ICON.to_string(),
                    color: DEFAULT_GROUP_COLOR.to_string(),
                };
                file.upsert_group(new_group)
                    .map_err(|e| anyhow::anyhow!("创建分组 \"{group_name}\" 失败: {e}"))?;
                group_id_by_lower.insert(key, new_id.clone());
                created_groups += 1;
                new_id
            };
            host.group_id = Some(group_id);
        } else {
            host.group_id = None;
        }

        file.hosts.push(host);
    }

    Ok(ImportResult {
        added,
        renamed,
        skipped,
        created_groups,
    })
}

fn next_unique_name(base: &str, occupied: &HashSet<String>) -> String {
    let mut n = 2usize;
    loop {
        let candidate = format!("{base} ({n})");
        if !occupied.contains(&candidate) {
            return candidate;
        }
        n += 1;
    }
}

fn generate_group_id() -> anyhow::Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|e| anyhow::anyhow!("无法生成分组 ID: {e}"))?;
    let mut hex = String::with_capacity(32);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    Ok(hex)
}

fn push_unique_source(list: &mut Vec<ImportSource>, source: ImportSource) {
    if !list.contains(&source) {
        list.push(source);
    }
}

/// Normalize directory segments from an archive or scanned folder into a flat
/// `HostGroup` name (1..=60 chars, avoiding reserved UI names).
pub(crate) fn normalize_group_name(
    raw_segments: &[&str],
    origin: &str,
    warnings: &mut Vec<ImportWarning>,
) -> Option<String> {
    let mut segments: Vec<&str> = raw_segments
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && *s != ".")
        .collect();

    while let Some(first) = segments.first() {
        if STRIP_TOP_LEVEL_DIRS
            .iter()
            .any(|strip| first.eq_ignore_ascii_case(strip))
        {
            segments.remove(0);
        } else {
            break;
        }
    }

    if segments.is_empty() {
        return None;
    }

    let mut joined = segments.join(" / ");
    if joined.chars().count() > MAX_GROUP_NAME_CHARS {
        joined = joined
            .chars()
            .take(MAX_GROUP_NAME_CHARS)
            .collect::<String>();
        joined = joined.trim().to_string();
    }

    if joined.is_empty() {
        return None;
    }

    if RESERVED_GROUP_NAMES.iter().any(|&r| r == joined) {
        warnings.push(ImportWarning {
            origin: origin.to_string(),
            message: format!("目录名 \"{joined}\" 为系统保留分组名称，已导入为无分组"),
        });
        return None;
    }

    Some(joined)
}

fn scan_xshell_directory(root: &Path) -> anyhow::Result<ParsedFileOutput> {
    let mut out = ParsedFileOutput::default();
    let mut xsh_files: Vec<(PathBuf, Vec<String>)> = Vec::new();
    let mut visited_dirs: HashSet<PathBuf> = HashSet::new();

    collect_xsh_in_dir(root, root, 0, &mut visited_dirs, &mut xsh_files)?;

    xsh_files.sort_by(|a, b| a.0.cmp(&b.0));

    for (file_path, dir_parts) in xsh_files {
        let refs: Vec<&str> = dir_parts.iter().map(String::as_str).collect();
        let origin = file_path.display().to_string();
        let group_name = normalize_group_name(&refs, &origin, &mut out.warnings);
        let parsed = xshell::parse_xsh_file(&file_path, group_name)?;
        out.entries.extend(parsed.entries);
        out.warnings.extend(parsed.warnings);
        out.skipped.extend(parsed.skipped);
    }

    Ok(out)
}

fn collect_xsh_in_dir(
    root: &Path,
    current: &Path,
    depth: usize,
    visited_dirs: &mut HashSet<PathBuf>,
    acc: &mut Vec<(PathBuf, Vec<String>)>,
) -> anyhow::Result<()> {
    if depth > MAX_SCAN_DEPTH || acc.len() >= MAX_SCANNED_FILES {
        return Ok(());
    }
    let canonical = current
        .canonicalize()
        .unwrap_or_else(|_| current.to_path_buf());
    if !visited_dirs.insert(canonical) {
        return Ok(());
    }

    for entry in std::fs::read_dir(current)? {
        let entry = entry?;
        let path = entry.path();
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            collect_xsh_in_dir(root, &path, depth + 1, visited_dirs, acc)?;
        } else if file_type.is_file() {
            let is_xsh = path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("xsh"));
            if is_xsh {
                if acc.len() >= MAX_SCANNED_FILES {
                    break;
                }
                let rel_parent = path
                    .parent()
                    .and_then(|p| p.strip_prefix(root).ok())
                    .map(|p| {
                        p.components()
                            .filter_map(|c| c.as_os_str().to_str().map(String::from))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                acc.push((path, rel_parent));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::TempDir;
    use zip::write::SimpleFileOptions;
    use zip::CompressionMethod;

    fn utf16le_with_bom(s: &str) -> Vec<u8> {
        let mut out = vec![0xFF, 0xFE];
        for u in s.encode_utf16() {
            out.extend_from_slice(&u.to_le_bytes());
        }
        out
    }

    fn write_xts(path: &Path, entries: &[(&str, Vec<u8>, CompressionMethod)]) {
        let file = std::fs::File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        for (name, data, method) in entries {
            let opts = SimpleFileOptions::default().compression_method(*method);
            writer.start_file(*name, opts).unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
    }

    #[test]
    fn parses_utf16le_and_utf8_xsh_files() {
        let dir = TempDir::new().unwrap();
        let xsh_utf16 = dir.path().join("web-prod.xsh");
        let content16 = "[SessionInfo]\r\nDescription=Core Web\r\n[CONNECTION]\r\nProtocol=SSH\r\nHost=10.0.1.10\r\nPort=2222\r\n[CONNECTION:AUTHENTICATION]\r\nUserName=deploy\r\nPassword=encrypted_blob\r\n";
        std::fs::write(&xsh_utf16, utf16le_with_bom(content16)).unwrap();

        let xsh_telnet = dir.path().join("switch.xsh");
        std::fs::write(
            &xsh_telnet,
            "[CONNECTION]\nProtocol=TELNET\nHost=10.0.1.20\n",
        )
        .unwrap();

        let preview =
            preview_import(&[xsh_utf16, xsh_telnet], ImportSource::Auto, &[], &[]).unwrap();

        assert_eq!(preview.detected_sources, vec![ImportSource::Xshell]);
        assert_eq!(preview.candidates.len(), 1);
        let c = &preview.candidates[0];
        assert_eq!(c.host.name, "web-prod");
        assert_eq!(c.host.hostname, "10.0.1.10");
        assert_eq!(c.host.port, 2222);
        assert_eq!(c.host.user, "deploy");
        assert_eq!(c.host.notes.as_deref(), Some("Core Web"));
        assert_eq!(c.host.password, None);
        assert_eq!(c.host.source, HostSource::Manual);
        assert_eq!(c.host.original_ssh_host, None);
        assert_eq!(preview.warnings.len(), 1);
        assert_eq!(preview.skipped.len(), 1);
    }

    #[test]
    fn parses_xts_archive_with_nested_groups_and_both_compressions() {
        let dir = TempDir::new().unwrap();
        let xts = dir.path().join("backup.xts");
        let xsh_a = "[CONNECTION]\nProtocol=ssh\nHost=10.0.2.1\n[CONNECTION:AUTHENTICATION]\nUserName=ops\n";
        let xsh_b = "[CONNECTION]\nProtocol=SSH\nHost=10.0.2.2\nPort=badport\n";
        write_xts(
            &xts,
            &[
                (
                    "Sessions/生产/华东/api-1.xsh",
                    utf16le_with_bom(xsh_a),
                    CompressionMethod::Deflated,
                ),
                (
                    "Sessions/测试环境/qa-1.xsh",
                    xsh_b.as_bytes().to_vec(),
                    CompressionMethod::Stored,
                ),
            ],
        );

        let preview = preview_import(&[xts], ImportSource::Auto, &[], &[]).unwrap();
        assert_eq!(preview.candidates.len(), 2);
        assert_eq!(
            preview.candidates[0].group_name.as_deref(),
            Some("生产 / 华东")
        );
        assert_eq!(
            preview.candidates[1].group_name.as_deref(),
            Some("测试环境")
        );
        assert_eq!(preview.candidates[1].host.port, 22);
        assert_eq!(preview.groups_to_create, vec!["生产 / 华东", "测试环境"]);
        assert_eq!(preview.warnings.len(), 1); // badport fallback warning
    }

    #[test]
    fn rejects_zip_slip_archive() {
        let dir = TempDir::new().unwrap();
        let xts = dir.path().join("evil.xts");
        let xsh = "[CONNECTION]\nProtocol=SSH\nHost=1.2.3.4\n";
        write_xts(
            &xts,
            &[(
                "../../evil.xsh",
                xsh.as_bytes().to_vec(),
                CompressionMethod::Stored,
            )],
        );

        let err = preview_import(&[xts], ImportSource::Xshell, &[], &[]).unwrap_err();
        assert!(err.to_string().contains("不安全的路径"), "{err}");
    }

    #[test]
    fn imports_ssh_config_as_manual_and_reports_skipped_and_missing_key() {
        let dir = TempDir::new().unwrap();
        let cfg = dir.path().join("config");
        std::fs::write(
            &cfg,
            "Host *\n  ServerAliveInterval 30\n\nHost k8s-1\n  HostName 172.16.0.10\n  User k8s\n  Port 2200\n  IdentityFile /nonexistent/path/id_ed25519\n  ProxyJump bastion\n  ForwardAgent yes\n",
        )
        .unwrap();

        let preview = preview_import(&[cfg], ImportSource::Auto, &[], &[]).unwrap();
        assert_eq!(preview.detected_sources, vec![ImportSource::SshConfig]);
        assert_eq!(preview.candidates.len(), 1);
        let h = &preview.candidates[0].host;
        assert_eq!(h.name, "k8s-1");
        assert_eq!(h.hostname, "172.16.0.10");
        assert_eq!(h.port, 2200);
        assert_eq!(h.source, HostSource::Manual);
        assert_eq!(h.original_ssh_host, None);
        assert_eq!(h.proxy_jump.as_deref(), Some("bastion"));
        assert!(h.forward_agent);
        assert_eq!(preview.warnings.len(), 1);
        assert_eq!(preview.skipped.len(), 1);
    }

    #[test]
    fn conflict_skip_and_rename_with_no_empty_groups() {
        let dir = TempDir::new().unwrap();
        let xts = dir.path().join("mix.xts");
        let a = "[CONNECTION]\nProtocol=SSH\nHost=10.0.0.1\n";
        let b = "[CONNECTION]\nProtocol=SSH\nHost=10.0.0.2\n";
        let c = "[CONNECTION]\nProtocol=SSH\nHost=10.0.0.3\n";
        write_xts(
            &xts,
            &[
                (
                    "OnlySkippedGroup/existing.xsh",
                    a.as_bytes().to_vec(),
                    CompressionMethod::Stored,
                ),
                (
                    "Prod/dup.xsh",
                    b.as_bytes().to_vec(),
                    CompressionMethod::Stored,
                ),
                (
                    "NewGroup/dup.xsh",
                    c.as_bytes().to_vec(),
                    CompressionMethod::Stored,
                ),
            ],
        );

        let existing_manual = Host {
            name: "existing".into(),
            hostname: "1.1.1.1".into(),
            source: HostSource::Manual,
            ..Host::default()
        };
        let existing_group = HostGroup {
            id: "g1".into(),
            name: "prod".into(),
            icon: "folder".into(),
            color: "slate".into(),
        };

        let preview = preview_import(
            &[xts],
            ImportSource::Auto,
            std::slice::from_ref(&existing_manual),
            std::slice::from_ref(&existing_group),
        )
        .unwrap();

        assert_eq!(preview.candidates[0].conflict, ConflictKind::ExistingManual);
        assert_eq!(preview.candidates[1].conflict, ConflictKind::None);
        assert_eq!(
            preview.candidates[2].conflict,
            ConflictKind::DuplicateInBatch
        );

        // 1) Skip policy: only `dup` (index 1) is added, reusing `prod` group;
        //    `OnlySkippedGroup` and `NewGroup` must NOT be created!
        let mut file_skip = HostsFile {
            hosts: vec![existing_manual.clone()],
            groups: vec![existing_group.clone()],
        };
        let res_skip = apply_import_to_file(
            &mut file_skip,
            &preview,
            &[0, 1, 2],
            ConflictPolicy::Skip,
            &HashSet::new(),
        )
        .unwrap();
        assert_eq!(res_skip.added, 1);
        assert_eq!(res_skip.renamed, 0);
        assert_eq!(res_skip.skipped, 2);
        assert_eq!(res_skip.created_groups, 0);
        assert_eq!(file_skip.groups.len(), 1);
        assert_eq!(file_skip.hosts.len(), 2);
        assert_eq!(file_skip.hosts[1].group_id.as_deref(), Some("g1"));

        // 2) Rename policy: all 3 imported, `existing (2)` & `dup (2)` created,
        //    and 2 new groups created.
        let mut file_rename = HostsFile {
            hosts: vec![existing_manual],
            groups: vec![existing_group],
        };
        let res_rename = apply_import_to_file(
            &mut file_rename,
            &preview,
            &[0, 1, 2],
            ConflictPolicy::Rename,
            &HashSet::new(),
        )
        .unwrap();
        assert_eq!(res_rename.added, 1);
        assert_eq!(res_rename.renamed, 2);
        assert_eq!(res_rename.created_groups, 2);
        assert_eq!(file_rename.groups.len(), 3);
        let names: Vec<&str> = file_rename.hosts.iter().map(|h| h.name.as_str()).collect();
        assert_eq!(names, vec!["existing", "existing (2)", "dup", "dup (2)"]);
    }

    #[test]
    fn mixed_auto_files_skips_unrecognized_and_imports_valid() {
        let dir = TempDir::new().unwrap();
        let good = dir.path().join("app.xsh");
        std::fs::write(&good, "[CONNECTION]\nProtocol=SSH\nHost=10.1.1.1\n").unwrap();
        let noise = dir.path().join("readme.txt");
        std::fs::write(&noise, "hello world nothing here").unwrap();

        let preview = preview_import(&[good, noise], ImportSource::Auto, &[], &[]).unwrap();
        assert_eq!(preview.candidates.len(), 1);
        assert_eq!(preview.skipped.len(), 1);
    }

    #[test]
    fn scans_directory_recursively_for_xsh() {
        let dir = TempDir::new().unwrap();
        let nested = dir.path().join("Sessions").join("后端").join("北京");
        std::fs::create_dir_all(&nested).unwrap();
        std::fs::write(
            nested.join("node-1.xsh"),
            "[CONNECTION]\nProtocol=SSH\nHost=10.9.9.9\n",
        )
        .unwrap();

        let preview =
            preview_import(&[dir.path().to_path_buf()], ImportSource::Auto, &[], &[]).unwrap();
        assert_eq!(preview.candidates.len(), 1);
        assert_eq!(
            preview.candidates[0].group_name.as_deref(),
            Some("后端 / 北京")
        );
    }
}
