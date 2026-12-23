//! Xshell `.xsh` single-session and `.xts` ZIP archive parser.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use anyhow::{bail, Context};
use zip::result::ZipError;
use zip::ZipArchive;

use crate::ssh::client::{Host, HostSource};

use super::{normalize_group_name, ImportWarning, ParsedFileOutput, ParsedHostEntry, SkippedEntry};

const MAX_SINGLE_FILE_BYTES: u64 = 2 * 1024 * 1024; // 2 MiB
const MAX_TOTAL_UNCOMPRESSED_BYTES: u64 = 32 * 1024 * 1024; // 32 MiB
const MAX_ARCHIVE_ENTRIES: usize = 2000;
const ZIP_MAGIC: &[u8] = b"PK\x03\x04";

/// Parse either an `.xts` ZIP archive or a single `.xsh` session file.
pub fn parse_xshell_path(path: &Path) -> anyhow::Result<ParsedFileOutput> {
    let mut file = File::open(path).with_context(|| format!("无法打开文件: {}", path.display()))?;
    let mut magic = [0u8; 4];
    let n = file.read(&mut magic)?;
    if n == 4 && magic == ZIP_MAGIC {
        parse_xts_archive(path)
    } else {
        parse_xsh_file(path, None)
    }
}

/// Parse a single `.xsh` file on disk, optionally assigning a group derived from
/// a scanned directory hierarchy.
pub fn parse_xsh_file(
    path: &Path,
    group_override: Option<String>,
) -> anyhow::Result<ParsedFileOutput> {
    let meta =
        std::fs::metadata(path).with_context(|| format!("无法读取文件信息: {}", path.display()))?;
    if meta.len() > MAX_SINGLE_FILE_BYTES {
        bail!("文件 {} 超过单文件大小上限（2 MB）", path.display());
    }
    let bytes = std::fs::read(path).with_context(|| format!("无法读取文件: {}", path.display()))?;
    let session_name = path
        .file_stem()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("unnamed")
        .to_string();
    let origin = path.display().to_string();

    let mut out = ParsedFileOutput::default();
    parse_xsh_bytes(&bytes, &session_name, &origin, group_override, &mut out)?;
    Ok(out)
}

/// Parse an `.xts` ZIP archive exported by Xshell.
pub fn parse_xts_archive(path: &Path) -> anyhow::Result<ParsedFileOutput> {
    let file = File::open(path).with_context(|| format!("无法打开压缩包: {}", path.display()))?;
    let mut archive = ZipArchive::new(file)
        .with_context(|| format!("{} 不是有效的 Xshell .xts 压缩包", path.display()))?;

    if archive.len() > MAX_ARCHIVE_ENTRIES {
        bail!(
            "压缩包条目数（{}）超过安全上限（{}）",
            archive.len(),
            MAX_ARCHIVE_ENTRIES
        );
    }

    let mut out = ParsedFileOutput::default();
    let mut total_uncompressed: u64 = 0;
    let mut saw_any_xsh = false;

    for idx in 0..archive.len() {
        let entry = match archive.by_index(idx) {
            Ok(e) => e,
            Err(ZipError::UnsupportedArchive(msg)) => {
                bail!(
                    "压缩包 {} 中包含不支持的 ZIP 压缩方式或加密条目（{}）",
                    path.display(),
                    msg
                );
            }
            Err(e) => {
                return Err(e).with_context(|| {
                    format!("读取压缩包 {} 第 {} 项失败", path.display(), idx + 1)
                });
            }
        };

        // Guard against ZipSlip path traversal.
        let raw_name = entry.name().replace('\\', "/");
        if raw_name.starts_with('/')
            || raw_name.split('/').any(|seg| seg == "..")
            || entry.enclosed_name().is_none()
        {
            bail!("压缩包包含不安全的路径条目: {}", entry.name());
        }

        if entry.is_dir() || raw_name.ends_with('/') {
            continue;
        }

        if !raw_name.to_ascii_lowercase().ends_with(".xsh") {
            continue;
        }

        saw_any_xsh = true;
        if entry.size() > MAX_SINGLE_FILE_BYTES {
            bail!("压缩包内文件 {} 超过单文件大小上限（2 MB）", raw_name);
        }

        let mut buf = Vec::with_capacity(entry.size().min(MAX_SINGLE_FILE_BYTES) as usize);
        let mut limited = entry.take(MAX_SINGLE_FILE_BYTES + 1);
        limited.read_to_end(&mut buf)?;
        if buf.len() as u64 > MAX_SINGLE_FILE_BYTES {
            bail!("压缩包内文件 {} 解压后超过单文件大小上限（2 MB）", raw_name);
        }
        total_uncompressed = total_uncompressed.saturating_add(buf.len() as u64);
        if total_uncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES {
            bail!("压缩包解压总大小超过安全上限（32 MB）");
        }

        let (group_name, session_name) = extract_archive_group_and_name(&raw_name, &mut out);
        parse_xsh_bytes(&buf, &session_name, &raw_name, group_name, &mut out)?;
    }

    if !saw_any_xsh {
        bail!("压缩包 {} 中未找到任何 .xsh 会话文件", path.display());
    }

    Ok(out)
}

fn extract_archive_group_and_name(
    normalized_path: &str,
    out: &mut ParsedFileOutput,
) -> (Option<String>, String) {
    let parts: Vec<&str> = normalized_path
        .split('/')
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != ".")
        .collect();
    let file_part = parts.last().copied().unwrap_or("unnamed.xsh");
    let session_name = file_part
        .strip_suffix(".xsh")
        .or_else(|| file_part.strip_suffix(".XSH"))
        .unwrap_or(file_part)
        .trim()
        .to_string();
    let session_name = if session_name.is_empty() {
        "unnamed".to_string()
    } else {
        session_name
    };

    let dir_segments = if parts.len() > 1 {
        &parts[..parts.len() - 1]
    } else {
        &[]
    };
    let group_name = normalize_group_name(dir_segments, normalized_path, &mut out.warnings);
    (group_name, session_name)
}

fn parse_xsh_bytes(
    bytes: &[u8],
    session_name: &str,
    origin: &str,
    group_name: Option<String>,
    out: &mut ParsedFileOutput,
) -> anyhow::Result<()> {
    let text =
        decode_text_bytes(bytes).with_context(|| format!("无法解码 Xshell 会话文件 {}", origin))?;

    let mut section = String::new();
    let mut protocol: Option<String> = None;
    let mut host_addr: Option<String> = None;
    let mut port_raw: Option<String> = None;
    let mut username: Option<String> = None;
    let mut has_password = false;
    let mut description: Option<String> = None;
    let mut saw_connection_section = false;

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            section = line[1..line.len() - 1].trim().to_ascii_uppercase();
            if section == "CONNECTION" {
                saw_connection_section = true;
            }
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let key = k.trim();
        let val = v.trim();
        match section.as_str() {
            "CONNECTION" => {
                if key.eq_ignore_ascii_case("Protocol") {
                    protocol = Some(val.to_string());
                } else if key.eq_ignore_ascii_case("Host") {
                    host_addr = Some(val.to_string());
                } else if key.eq_ignore_ascii_case("Port") {
                    port_raw = Some(val.to_string());
                }
            }
            "CONNECTION:AUTHENTICATION" => {
                if key.eq_ignore_ascii_case("UserName") {
                    username = Some(val.to_string());
                } else if key.eq_ignore_ascii_case("Password") && !val.is_empty() {
                    has_password = true;
                }
            }
            "SESSIONINFO" if key.eq_ignore_ascii_case("Description") && !val.is_empty() => {
                description = Some(val.to_string());
            }
            _ => {}
        }
    }

    if !saw_connection_section {
        out.skipped.push(SkippedEntry {
            origin: origin.to_string(),
            reason: "缺少 [CONNECTION] 配置段，不是有效的 Xshell 会话文件".to_string(),
        });
        return Ok(());
    }

    let proto = protocol.as_deref().unwrap_or("").trim();
    if !proto.eq_ignore_ascii_case("SSH") {
        let label = if proto.is_empty() { "未指定" } else { proto };
        out.skipped.push(SkippedEntry {
            origin: origin.to_string(),
            reason: format!("协议为 {label}（仅导入 SSH 会话）"),
        });
        return Ok(());
    }

    let hostname = host_addr.as_deref().unwrap_or("").trim().to_string();
    if hostname.is_empty() {
        out.skipped.push(SkippedEntry {
            origin: origin.to_string(),
            reason: "缺少 Host 地址（可能是模板会话）".to_string(),
        });
        return Ok(());
    }

    let port = match port_raw.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => match raw.parse::<u16>() {
            Ok(p) if p > 0 => p,
            _ => {
                out.warnings.push(ImportWarning {
                    origin: origin.to_string(),
                    message: format!("端口 \"{raw}\" 无效，已回退为默认端口 22"),
                });
                22
            }
        },
        None => 22,
    };

    if has_password {
        out.warnings.push(ImportWarning {
            origin: origin.to_string(),
            message: format!(
                "会话 \"{session_name}\" 在 Xshell 中保存了加密密码，已忽略密码字段，导入后请使用密钥或首次连接时输入密码"
            ),
        });
    }

    let mut host = Host {
        name: session_name.to_string(),
        hostname,
        port,
        notes: description,
        source: HostSource::Manual,
        original_ssh_host: None,
        ..Host::default()
    };

    if let Some(user) = username
        .map(|u| u.trim().to_string())
        .filter(|u| !u.is_empty())
    {
        host.user = user;
    }

    out.entries.push(ParsedHostEntry {
        host,
        origin: origin.to_string(),
        group_name,
    });
    Ok(())
}

/// Decode UTF-16LE (with or without BOM), UTF-16BE (with BOM), or UTF-8 (with or without BOM).
pub(crate) fn decode_text_bytes(bytes: &[u8]) -> anyhow::Result<String> {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return decode_utf16(&bytes[2..], false);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return decode_utf16(&bytes[2..], true);
    }
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8(bytes[3..].to_vec())
            .map_err(|e| anyhow::anyhow!("UTF-8 解码失败: {e}"));
    }

    // Heuristic for BOM-less UTF-16LE (common on some Windows exports):
    // even length and many NUL bytes in odd positions.
    if bytes.len() >= 4 && (bytes.len() & 1) == 0 {
        let sample_len = bytes.len().min(64);
        let odd_zeros = bytes[..sample_len]
            .iter()
            .skip(1)
            .step_by(2)
            .filter(|&&b| b == 0)
            .count();
        if odd_zeros * 4 >= sample_len {
            if let Ok(decoded) = decode_utf16(bytes, false) {
                return Ok(decoded);
            }
        }
    }

    String::from_utf8(bytes.to_vec())
        .map_err(|e| anyhow::anyhow!("文本编码不是有效的 UTF-8/UTF-16: {e}"))
}

fn decode_utf16(bytes: &[u8], big_endian: bool) -> anyhow::Result<String> {
    let usable = bytes.len() - (bytes.len() % 2);
    let mut units = Vec::with_capacity(usable / 2);
    for chunk in bytes[..usable].as_chunks::<2>().0 {
        let u = if big_endian {
            u16::from_be_bytes([chunk[0], chunk[1]])
        } else {
            u16::from_le_bytes([chunk[0], chunk[1]])
        };
        units.push(u);
    }
    String::from_utf16(&units).map_err(|e| anyhow::anyhow!("UTF-16 解码失败: {e}"))
}
