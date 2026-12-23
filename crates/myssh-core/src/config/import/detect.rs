//! Auto-detection of host import file formats.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use zip::ZipArchive;

use super::xshell::decode_text_bytes;
use super::ImportSource;

const ZIP_MAGIC: &[u8] = b"PK\x03\x04";
const SNIFF_BYTES: usize = 16 * 1024;

/// Inspect a file's magic bytes and content to determine its import source.
///
/// Returns `Ok(None)` when the file cannot be confidently matched to any
/// supported format.
pub fn detect_file_source(path: &Path) -> anyhow::Result<Option<ImportSource>> {
    let mut file = File::open(path)?;
    let mut buf = vec![0u8; SNIFF_BYTES];
    let n = file.read(&mut buf)?;
    buf.truncate(n);

    if buf.starts_with(ZIP_MAGIC) {
        if zip_contains_xsh(path)? {
            return Ok(Some(ImportSource::Xshell));
        }
        return Ok(None);
    }

    let text = match decode_text_bytes(&buf) {
        Ok(t) => t,
        Err(_) => return Ok(None),
    };

    if looks_like_xshell_ini(&text) {
        return Ok(Some(ImportSource::Xshell));
    }

    if looks_like_ssh_config(&text) {
        return Ok(Some(ImportSource::SshConfig));
    }

    Ok(None)
}

fn zip_contains_xsh(path: &Path) -> anyhow::Result<bool> {
    let file = File::open(path)?;
    let mut archive = match ZipArchive::new(file) {
        Ok(a) => a,
        Err(_) => return Ok(false),
    };
    let limit = archive.len().min(512);
    for idx in 0..limit {
        if let Ok(entry) = archive.by_index_raw(idx) {
            let name = entry.name().replace('\\', "/");
            if name.to_ascii_lowercase().ends_with(".xsh") {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

pub(crate) fn looks_like_xshell_ini(text: &str) -> bool {
    let mut has_connection_section = false;
    let mut has_connection_key = false;
    for raw in text.lines() {
        let line = raw.trim();
        if line.eq_ignore_ascii_case("[CONNECTION]") {
            has_connection_section = true;
        }
        if let Some((k, _)) = line.split_once('=') {
            let key = k.trim();
            if key.eq_ignore_ascii_case("Protocol") || key.eq_ignore_ascii_case("Host") {
                has_connection_key = true;
            }
        }
        if has_connection_section && has_connection_key {
            return true;
        }
    }
    false
}

pub(crate) fn looks_like_ssh_config(text: &str) -> bool {
    let mut has_host = false;
    let mut has_hostname = false;
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("host ") || lower.starts_with("host\t") || lower.starts_with("host=") {
            has_host = true;
        } else if lower.starts_with("hostname ")
            || lower.starts_with("hostname\t")
            || lower.starts_with("hostname=")
        {
            has_hostname = true;
        }
        if has_host && has_hostname {
            return true;
        }
    }
    false
}
