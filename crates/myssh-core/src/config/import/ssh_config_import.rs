//! OpenSSH config file import adapter.

use std::path::Path;

use anyhow::Context;

use crate::config::ssh_config;
use crate::ssh::client::HostSource;

use super::{ImportWarning, ParsedFileOutput, ParsedHostEntry, SkippedEntry};

/// Parse an OpenSSH config file for one-time manual import into `hosts.toml`.
pub fn parse_ssh_config_file(path: &Path) -> anyhow::Result<ParsedFileOutput> {
    let origin = path.display().to_string();
    let content = std::fs::read_to_string(path)
        .with_context(|| format!("无法读取 OpenSSH 配置文件: {}", path.display()))?;
    let parsed_hosts = ssh_config::load_from_file(path)?;

    let mut out = ParsedFileOutput::default();
    collect_skipped_blocks(&content, &origin, &mut out.skipped);

    for mut host in parsed_hosts {
        host.source = HostSource::Manual;
        host.original_ssh_host = None;

        if let Some(ref key_path) = host.identity_file {
            if !Path::new(key_path).exists() {
                out.warnings.push(ImportWarning {
                    origin: origin.clone(),
                    message: format!(
                        "主机 \"{}\" 引用的私钥文件在本机不存在（{}），导入后请核对密钥路径",
                        host.name, key_path
                    ),
                });
            }
        }

        out.entries.push(ParsedHostEntry {
            host,
            origin: origin.clone(),
            group_name: None,
        });
    }

    Ok(out)
}

/// Lightweight diagnostic pass to report wildcard `Host`, `Match`, and
/// hostname-less blocks that `ssh_config::load_from_file` intentionally skips.
fn collect_skipped_blocks(content: &str, origin: &str, skipped: &mut Vec<SkippedEntry>) {
    let mut current_host: Option<(String, bool)> = None;

    for raw in content.lines() {
        let stripped = raw.split('#').next().unwrap_or("").trim();
        if stripped.is_empty() {
            continue;
        }
        let Some((keyword, value)) = split_kv(stripped) else {
            continue;
        };
        match keyword.to_ascii_lowercase().as_str() {
            "host" => {
                if let Some((name, has_hostname)) = current_host.take() {
                    if !has_hostname {
                        skipped.push(SkippedEntry {
                            origin: origin.to_string(),
                            reason: format!("Host \"{name}\" 缺少 HostName，已跳过"),
                        });
                    }
                }
                if value.contains('*') || value.contains('?') {
                    skipped.push(SkippedEntry {
                        origin: origin.to_string(),
                        reason: format!("Host \"{value}\" 为通配符配置块，已跳过"),
                    });
                } else {
                    current_host = Some((value.to_string(), false));
                }
            }
            "hostname" => {
                if let Some((_, ref mut has_hostname)) = current_host {
                    if !value.is_empty() {
                        *has_hostname = true;
                    }
                }
            }
            "match" => {
                if let Some((name, has_hostname)) = current_host.take() {
                    if !has_hostname {
                        skipped.push(SkippedEntry {
                            origin: origin.to_string(),
                            reason: format!("Host \"{name}\" 缺少 HostName，已跳过"),
                        });
                    }
                }
                skipped.push(SkippedEntry {
                    origin: origin.to_string(),
                    reason: format!("Match \"{value}\" 条件块不作为主机导入，已跳过"),
                });
            }
            _ => {}
        }
    }

    if let Some((name, has_hostname)) = current_host {
        if !has_hostname {
            skipped.push(SkippedEntry {
                origin: origin.to_string(),
                reason: format!("Host \"{name}\" 缺少 HostName，已跳过"),
            });
        }
    }
}

fn split_kv(line: &str) -> Option<(&str, &str)> {
    let idx = line.find(|c: char| c.is_ascii_whitespace() || c == '=')?;
    let key = line[..idx].trim();
    let rest = line[idx..].trim_start_matches(|c: char| c.is_ascii_whitespace() || c == '=');
    if key.is_empty() || rest.is_empty() {
        return None;
    }
    Some((key, rest.trim()))
}
