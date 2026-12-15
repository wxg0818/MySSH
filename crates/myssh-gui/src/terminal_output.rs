//! Loopback WebSocket bridge and per-terminal batching for xterm.js I/O.
//!
//! Replaces Tauri `Channel` push streaming (`webview.eval` + `ChannelDataIpcQueue`)
//! with a per-app loopback WebSocket (`127.0.0.1:0`, authenticated per-session via
//! a one-time random token). WebKit's native networking thread handles binary frames
//! with zero `eval` overhead and zero index-ordering deadlocks.

use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::hash::BuildHasher;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use myssh_core::event::SessionId;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot};
use tokio::time::{timeout_at, Instant};
use tokio_tungstenite::accept_hdr_async;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::Message;

use crate::events::TerminalExited;
use crate::state::GuiState;

pub(crate) const RAW_OUTPUT_SLOTS: usize = 64;
const BATCH_BYTES: usize = 64 * 1024;
const BATCH_DELAY: Duration = Duration::from_millis(4);

/// Hide the cursor and turn off mouse reporting so a drag selects the last output.
const END_LINE: &[u8] = b"\r\n\x1b[2m[Connection closed. Press Enter to close this tab.]\x1b[0m\
    \x1b[?25l\x1b[?9;1000;1002;1003l";

/// Lives with the session mapping in `GuiState`. Removing it releases the
/// exit waiter if the tab closes before the remote side exits.
pub(crate) struct OutputControl {
    exited: Option<oneshot::Sender<()>>,
}

impl OutputControl {
    pub(crate) fn exited(&mut self) {
        if let Some(exited) = self.exited.take() {
            let _ = exited.send(());
        }
    }
}

pub(crate) struct TerminalOutput {
    inner: SessionId,
    raw: mpsc::Receiver<Vec<u8>>,
    remainder: Vec<u8>,
    exited: oneshot::Receiver<()>,
}

impl TerminalOutput {
    pub(crate) fn new(inner: SessionId, raw: mpsc::Receiver<Vec<u8>>) -> (Self, OutputControl) {
        let (exit_tx, exited) = oneshot::channel();
        let control = OutputControl {
            exited: Some(exit_tx),
        };
        (
            Self {
                inner,
                raw,
                remainder: Vec::new(),
                exited,
            },
            control,
        )
    }

    async fn next_batch(&mut self) -> Option<Vec<u8>> {
        let mut batch = std::mem::take(&mut self.remainder);
        while batch.is_empty() {
            batch = self.raw.recv().await?;
        }
        if batch.len() > BATCH_BYTES {
            self.remainder = batch.split_off(BATCH_BYTES);
        }

        let deadline = Instant::now() + BATCH_DELAY;
        while batch.len() < BATCH_BYTES && Instant::now() < deadline {
            let Ok(Some(mut chunk)) = timeout_at(deadline, self.raw.recv()).await else {
                break;
            };
            let space = BATCH_BYTES - batch.len();
            if chunk.len() > space {
                self.remainder = chunk.split_off(space);
            }
            batch.append(&mut chunk);
        }
        Some(batch)
    }
}

struct PendingWsSession {
    public_id: SessionId,
    token: String,
    output: TerminalOutput,
}

/// Shared loopback WebSocket server for all terminal tabs in this GUI instance.
pub(crate) struct TerminalWsServer {
    port: u16,
    pending: Arc<Mutex<HashMap<SessionId, PendingWsSession>>>,
    next_nonce: AtomicU64,
}

impl TerminalWsServer {
    pub(crate) async fn start(app: AppHandle) -> std::io::Result<Arc<Self>> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        let server = Arc::new(Self {
            port,
            pending: Arc::new(Mutex::new(HashMap::new())),
            next_nonce: AtomicU64::new(1),
        });
        let accept_server = Arc::clone(&server);
        tauri::async_runtime::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let conn_server = Arc::clone(&accept_server);
                let conn_app = app.clone();
                tauri::async_runtime::spawn(async move {
                    conn_server.handle_connection(conn_app, stream).await;
                });
            }
        });
        Ok(server)
    }

    pub(crate) fn register(&self, public_id: SessionId, output: TerminalOutput) -> String {
        let token = self.generate_token(public_id);
        let url = format!(
            "ws://127.0.0.1:{}/?session={}&token={}",
            self.port, public_id, token
        );
        self.pending
            .lock()
            .expect("pending ws lock poisoned")
            .insert(
                public_id,
                PendingWsSession {
                    public_id,
                    token,
                    output,
                },
            );
        url
    }

    pub(crate) fn unregister(&self, public_id: SessionId) {
        self.pending
            .lock()
            .expect("pending ws lock poisoned")
            .remove(&public_id);
    }

    fn generate_token(&self, public_id: SessionId) -> String {
        let nonce = self.next_nonce.fetch_add(1, Ordering::Relaxed);
        let a = RandomState::new().hash_one((public_id, nonce, 1u8));
        let b = RandomState::new().hash_one((public_id, nonce, 2u8));
        format!("{a:016x}{b:016x}")
    }

    fn take_authenticated(&self, session_id: SessionId, token: &str) -> Option<PendingWsSession> {
        let mut pending = self.pending.lock().expect("pending ws lock poisoned");
        let matches = pending
            .get(&session_id)
            .is_some_and(|entry| entry.token == token);
        if matches {
            pending.remove(&session_id)
        } else {
            None
        }
    }

    async fn handle_connection(&self, app: AppHandle, stream: TcpStream) {
        let _ = stream.set_nodelay(true);
        let mut claimed: Option<PendingWsSession> = None;

        // Tungstenite fixes the callback's error response type.
        #[allow(clippy::result_large_err)]
        let ws_result = accept_hdr_async(stream, |req: &Request, response: Response| {
            let Some((session_id, token)) = parse_query(req.uri().query()) else {
                return Err(forbidden_response("missing session or token"));
            };
            let Some(session) = self.take_authenticated(session_id, &token) else {
                return Err(forbidden_response("invalid session or token"));
            };
            claimed = Some(session);
            Ok(response)
        })
        .await;

        let Some(session) = claimed else {
            return;
        };
        let PendingWsSession {
            public_id,
            mut output,
            ..
        } = session;
        let Ok(ws_stream) = ws_result else {
            if let Some(event) = terminal_exit_event(&app, output.inner, false, true) {
                let _ = event.emit(&app);
            }
            return;
        };

        let (mut ws_tx, mut ws_rx) = ws_stream.split();

        let mut had_output = false;
        let outbound = async {
            while let Some(batch) = output.next_batch().await {
                if ws_tx.send(Message::Binary(batch.into())).await.is_err() {
                    return false;
                }
                had_output = true;
            }
            (&mut output.exited).await.is_ok()
        };

        let inbound = async {
            let state = app.state::<GuiState>();
            while let Some(Ok(msg)) = ws_rx.next().await {
                match msg {
                    Message::Binary(data) => {
                        state.write_terminal(public_id, &data);
                    }
                    Message::Text(text) => {
                        state.write_terminal(public_id, text.as_bytes());
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
        };

        let drained = tokio::select! {
            result = outbound => result,
            _ = inbound => false,
        };
        // A broken socket must release the SSH session, even if the server
        // remains idle. A tab closed via IPC has already removed its mapping.
        let Some(event) = terminal_exit_event(&app, output.inner, had_output, !drained) else {
            return;
        };
        if drained {
            if had_output {
                let _ = ws_tx.send(Message::Binary(END_LINE.to_vec().into())).await;
            }
            let _ = ws_tx.send(Message::Close(None)).await;
            let _ = ws_tx.flush().await;
        }
        let _ = event.emit(&app);
    }
}

fn terminal_exit_event(
    app: &AppHandle,
    inner: SessionId,
    had_output: bool,
    disconnected: bool,
) -> Option<TerminalExited> {
    let (session_id, connect_error, host_key) = app.state::<GuiState>().terminal_exited(inner)?;
    Some(TerminalExited {
        session_id,
        had_output,
        connect_error: connect_error
            .or_else(|| disconnected.then(|| "The local terminal connection was lost.".into())),
        host_key,
    })
}

fn parse_query(query: Option<&str>) -> Option<(SessionId, String)> {
    let query = query?;
    let mut session_id = None;
    let mut token = None;
    for pair in query.split('&') {
        let (key, value) = pair.split_once('=')?;
        match key {
            "session" => session_id = value.parse::<SessionId>().ok(),
            "token" => token = Some(value.to_string()),
            _ => {}
        }
    }
    Some((session_id?, token?))
}

fn forbidden_response(message: &'static str) -> ErrorResponse {
    tokio_tungstenite::tungstenite::http::Response::builder()
        .status(403)
        .body(Some(message.to_string()))
        .expect("valid error response")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn batches_preserve_bytes_and_split_above_batch_bytes() {
        let (raw_tx, raw_rx) = mpsc::channel(RAW_OUTPUT_SLOTS);
        let (mut output, _control) = TerminalOutput::new(1, raw_rx);
        raw_tx.send(vec![b'a'; BATCH_BYTES - 2]).await.unwrap();
        raw_tx.send(vec![b'b'; BATCH_BYTES + 5]).await.unwrap();
        drop(raw_tx);

        let first = output.next_batch().await.unwrap();
        assert_eq!(first.len(), BATCH_BYTES);
        assert_eq!(&first[BATCH_BYTES - 2..], b"bb");
        assert_eq!(output.next_batch().await.unwrap(), vec![b'b'; BATCH_BYTES]);
        assert_eq!(output.next_batch().await.unwrap(), b"bbb");
        assert!(output.next_batch().await.is_none());
    }

    #[test]
    fn parse_query_extracts_session_and_token() {
        assert_eq!(
            parse_query(Some("session=42&token=deadbeef")),
            Some((42, "deadbeef".to_string()))
        );
        assert_eq!(parse_query(Some("session=bad&token=x")), None);
        assert_eq!(parse_query(None), None);
    }
}
