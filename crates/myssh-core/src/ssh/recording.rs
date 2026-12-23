//! Terminal session recording to the asciicast v2 format, with optional GIF
//! export.
//!
//! [`SessionRecorder`] listens alongside a PTY session's output (see
//! [`crate::ssh::pty`]) and appends each chunk of remote bytes to a
//! `.cast` file as it arrives, tagged with its time offset from the start of
//! the recording. Output is the default; raw keystrokes are only written when
//! the caller explicitly opts in (see [`RecordingOptions::include_input`]),
//! since they can carry passwords typed at a prompt that isn't recognised as
//! one.
//!
//! A `.cast` file is a JSON-Lines stream: a header object on the first line,
//! then one `[time, kind, data]` array per event, exactly as `asciinema`
//! writes and plays them (<https://docs.asciinema.org/manual/asciicast/v2/>).
//! Keeping that format, rather than inventing one, means any `.cast` MySSH
//! writes already plays with `asciinema play` and converts with `agg`
//! (<https://github.com/asciinema/agg>) without a custom player.
//!
//! GIF export shells out to `agg` because asciicast-to-GIF rendering (text
//! shaping, a terminal color scheme, frame timing) is exactly what that tool
//! already does well; MySSH does not vendor a second implementation of it.
//! [`agg_available`] lets a frontend grey out the export action instead of
//! failing after the fact when `agg` is not on `PATH`.

use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Instant;

use anyhow::{bail, Context, Result};
use serde::Serialize;
use tokio::process::Command;

/// What a recording captures, chosen when it starts.
#[derive(Debug, Clone, Copy, Default)]
pub struct RecordingOptions {
    /// Record keystrokes sent to the remote shell, not just its output.
    /// Off by default: a password typed at a prompt MySSH doesn't recognise
    /// (see [`crate::ssh::pty::TerminalAutoLogin`]) would otherwise land in
    /// the file verbatim.
    pub include_input: bool,
}

/// One line of an asciicast v2 file: `[time, "o" | "i", data]`.
///
/// Serializes as a bare JSON array (asciicast v2 doesn't tag these fields),
/// so this type never derives `Deserialize` — nothing in MySSH reads a
/// `.cast` back in; playback is left to `asciinema`/`agg`.
struct Event {
    /// Seconds since the recording started.
    time: f64,
    kind: EventKind,
    data: String,
}

#[derive(Clone, Copy)]
enum EventKind {
    Output,
    Input,
    Resize,
}

impl EventKind {
    fn code(self) -> &'static str {
        match self {
            EventKind::Output => "o",
            EventKind::Input => "i",
            EventKind::Resize => "r",
        }
    }
}

impl Serialize for Event {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        use serde::ser::SerializeSeq;
        let mut seq = serializer.serialize_seq(Some(3))?;
        seq.serialize_element(&self.time)?;
        seq.serialize_element(self.kind.code())?;
        seq.serialize_element(&self.data)?;
        seq.end()
    }
}

/// The asciicast v2 header: the first line of the file, width/height so a
/// player can size its terminal before the first byte, and a few identifying
/// fields a human reading the raw file would want.
#[derive(Serialize)]
struct Header {
    version: u8,
    width: u16,
    height: u16,
    timestamp: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    env: HeaderEnv,
}

#[derive(Serialize)]
struct HeaderEnv {
    #[serde(rename = "TERM")]
    term: &'static str,
}

/// Appends one PTY session's output (and, if enabled, input) to a `.cast`
/// file as it is produced.
///
/// Created already recording; there is no separate "start" step; building one
/// at the right scope *is* starting (see [`SessionRecorder::start`]). Buffers
/// writes and never blocks the read loop on disk I/O beyond a `BufWriter`
/// flush, since a stall here would stall the PTY session's whole read path.
pub struct SessionRecorder {
    writer: BufWriter<File>,
    started: Instant,
    options: RecordingOptions,
    path: PathBuf,
}

impl SessionRecorder {
    /// Starts recording `host_label` (e.g. `"web-01"`, shown nowhere but the
    /// filename) into `dir`, creating `dir` if needed. The file is named
    /// `{host_label}_{local timestamp}.cast`; a label with path separators or
    /// other characters unsafe in a filename is sanitised first.
    ///
    /// `cols`/`rows` seed the header so a player can size its terminal before
    /// the first byte arrives; they should match the PTY's current size.
    pub fn start(
        dir: &Path,
        host_label: &str,
        cols: u16,
        rows: u16,
        options: RecordingOptions,
    ) -> Result<Self> {
        std::fs::create_dir_all(dir)
            .with_context(|| format!("create recordings directory {}", dir.display()))?;
        let safe_label = sanitize_label(host_label);
        let stamp = chrono::Local::now().format("%Y-%m-%d_%H%M%S");
        let path = dir.join(format!("{safe_label}_{stamp}.cast"));
        let file = File::create(&path)
            .with_context(|| format!("create recording file {}", path.display()))?;
        let mut writer = BufWriter::new(file);
        let header = Header {
            version: 2,
            width: cols,
            height: rows,
            timestamp: chrono::Local::now().timestamp(),
            title: Some(host_label.to_string()),
            env: HeaderEnv {
                term: "xterm-256color",
            },
        };
        serde_json::to_writer(&mut writer, &header).context("write recording header")?;
        writer.write_all(b"\n").context("write recording header")?;
        writer.flush().context("flush recording header")?;
        Ok(Self {
            writer,
            started: Instant::now(),
            options,
            path,
        })
    }

    /// The file this recorder is writing to.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Appends a chunk of remote output. Invalid UTF-8 is replaced
    /// losslessly-enough for a terminal recording (same approach the PTY
    /// session already takes for prompt scanning): asciicast data is a JSON
    /// string, which cannot carry raw non-UTF-8 bytes.
    pub fn record_output(&mut self, data: &[u8]) {
        self.write_event(EventKind::Output, data);
    }

    /// Appends a chunk of local keystrokes, if [`RecordingOptions::include_input`]
    /// was set when this recorder was started; otherwise a no-op.
    pub fn record_input(&mut self, data: &[u8]) {
        if self.options.include_input {
            self.write_event(EventKind::Input, data);
        }
    }

    /// Window resize mid-recording. `agg`/`asciinema` take this as a `"r"`
    /// event (`"{cols}x{rows}"` payload); without it a player keeps the
    /// header's initial size for the whole replay, so a resized session looks
    /// reflowed wrong from that point on.
    pub fn record_resize(&mut self, cols: u16, rows: u16) {
        self.write_event(EventKind::Resize, format!("{cols}x{rows}").as_bytes());
    }

    fn write_event(&mut self, kind: EventKind, data: &[u8]) {
        if data.is_empty() && !matches!(kind, EventKind::Resize) {
            return;
        }
        let event = Event {
            time: self.started.elapsed().as_secs_f64(),
            kind,
            data: String::from_utf8_lossy(data).into_owned(),
        };
        // Best-effort: a write failure (disk full, permissions revoked mid-
        // session) should not interrupt the terminal session it is recording.
        // The next successful flush, or `finish`, surfaces nothing either way
        // today; callers that care can `fs::metadata` the path afterwards.
        if let Ok(line) = serde_json::to_string(&event) {
            let _ = writeln!(self.writer, "{line}");
        }
    }

    /// Flushes buffered output and returns the finished file's path.
    pub fn finish(mut self) -> Result<PathBuf> {
        self.writer.flush().context("flush recording")?;
        Ok(self.path)
    }
}

/// Replaces characters a filename can't safely carry (path separators, and on
/// Windows `: * ? " < > |` too) with `_`, and falls back to `host` for a label
/// that is empty or only such characters.
fn sanitize_label(label: &str) -> String {
    let cleaned: String = label
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() || trimmed.chars().all(|c| c == '_') {
        "host".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Whether `agg` (<https://github.com/asciinema/agg>) is on `PATH`, so a
/// frontend can grey out "Export GIF" instead of offering it and failing.
pub async fn agg_available() -> bool {
    Command::new("agg")
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await
        .is_ok_and(|status| status.success())
}

/// Renders a `.cast` recording to a GIF at `output` by shelling out to `agg`.
///
/// MySSH does not reimplement asciicast-to-GIF rendering; `agg` already does
/// text shaping, theming and frame timing correctly, and is the tool the
/// asciicast ecosystem (and this crate's own `.cast` files) is built around.
/// Returns an error naming the missing dependency, with where to get it, if
/// `agg` isn't installed, rather than a bare "command not found".
pub async fn export_gif(cast_path: &Path, output: &Path) -> Result<PathBuf> {
    if !agg_available().await {
        bail!(
            "GIF export needs the 'agg' tool, which isn't on PATH. \
             Install it from https://github.com/asciinema/agg \
             (e.g. `cargo install --locked agg`) and try again."
        );
    }
    let status = Command::new("agg")
        .arg(cast_path)
        .arg(output)
        .stdin(Stdio::null())
        .status()
        .await
        .context("run agg")?;
    if !status.success() {
        bail!("agg exited with {status}");
    }
    Ok(output.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::BufRead;

    #[test]
    fn sanitize_label_keeps_plain_names() {
        assert_eq!(sanitize_label("web-01"), "web-01");
        assert_eq!(sanitize_label("  jump/host:22  "), "jump_host_22");
        assert_eq!(sanitize_label(""), "host");
        assert_eq!(sanitize_label("///"), "host");
    }

    #[test]
    fn start_writes_a_valid_header_line() {
        let dir = tempfile::tempdir().unwrap();
        let rec = SessionRecorder::start(dir.path(), "web-01", 80, 24, RecordingOptions::default())
            .unwrap();
        let path = rec.finish().unwrap();
        let file = File::open(&path).unwrap();
        let mut lines = std::io::BufReader::new(file).lines();
        let header_line = lines.next().unwrap().unwrap();
        let header: serde_json::Value = serde_json::from_str(&header_line).unwrap();
        assert_eq!(header["version"], 2);
        assert_eq!(header["width"], 80);
        assert_eq!(header["height"], 24);
        assert_eq!(header["title"], "web-01");
        assert!(lines.next().is_none(), "no events were recorded");
    }

    #[test]
    fn record_output_appends_an_event_line() {
        let dir = tempfile::tempdir().unwrap();
        let mut rec =
            SessionRecorder::start(dir.path(), "web-01", 80, 24, RecordingOptions::default())
                .unwrap();
        rec.record_output(b"hello\r\n");
        let path = rec.finish().unwrap();
        let file = File::open(&path).unwrap();
        let lines: Vec<String> = std::io::BufReader::new(file)
            .lines()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(lines.len(), 2, "header + one event");
        let event: serde_json::Value = serde_json::from_str(&lines[1]).unwrap();
        assert_eq!(event[1], "o");
        assert_eq!(event[2], "hello\r\n");
    }

    #[test]
    fn record_input_is_dropped_unless_enabled() {
        let dir = tempfile::tempdir().unwrap();
        let mut rec =
            SessionRecorder::start(dir.path(), "web-01", 80, 24, RecordingOptions::default())
                .unwrap();
        rec.record_input(b"super secret password\r");
        let path = rec.finish().unwrap();
        let file = File::open(&path).unwrap();
        let lines: Vec<String> = std::io::BufReader::new(file)
            .lines()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(
            lines.len(),
            1,
            "header only \u{2014} input was not recorded"
        );
    }

    #[test]
    fn record_input_is_kept_when_enabled() {
        let dir = tempfile::tempdir().unwrap();
        let mut rec = SessionRecorder::start(
            dir.path(),
            "web-01",
            80,
            24,
            RecordingOptions {
                include_input: true,
            },
        )
        .unwrap();
        rec.record_input(b"ls -la\r");
        let path = rec.finish().unwrap();
        let file = File::open(&path).unwrap();
        let lines: Vec<String> = std::io::BufReader::new(file)
            .lines()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(lines.len(), 2);
        let event: serde_json::Value = serde_json::from_str(&lines[1]).unwrap();
        assert_eq!(event[1], "i");
        assert_eq!(event[2], "ls -la\r");
    }

    #[test]
    fn empty_chunks_write_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let mut rec =
            SessionRecorder::start(dir.path(), "web-01", 80, 24, RecordingOptions::default())
                .unwrap();
        rec.record_output(b"");
        let path = rec.finish().unwrap();
        let file = File::open(&path).unwrap();
        let lines: Vec<String> = std::io::BufReader::new(file)
            .lines()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(lines.len(), 1, "header only");
    }
}
