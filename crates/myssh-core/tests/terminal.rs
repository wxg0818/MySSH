//! The terminal's byte stream end to end, against an in-process SSH server that
//! takes input through a small window and echoes it back in small writes, the
//! way a tty does.

use std::net::SocketAddr;
use std::sync::{Arc, Once};
use std::time::Duration;

use russh::keys::{Algorithm, PrivateKey};
use russh::server::{self, Auth, ChannelOpenHandle, Msg, Session};
use russh::{Channel, ChannelId};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio::time::timeout;

use myssh_core::event::CoreEvent;
use myssh_core::ssh::client::Host;
use myssh_core::ssh::pty::PtyManager;

const PASSWORD: &str = "terminal-test";

/// Keeps trust-on-first-use off the real `~/.ssh`, and the local agent's keys
/// out of the login.
fn isolate_home() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let home = tempfile::tempdir().expect("tempdir").keep();
        std::env::set_var("HOME", &home);
        std::env::set_var("USERPROFILE", &home);
        std::env::remove_var("SSH_AUTH_SOCK");
    });
}

#[derive(Clone)]
struct Echo {
    stream_input: Option<mpsc::UnboundedSender<Vec<u8>>>,
}

const LOG_LINE: &[u8] = b"following log\r\n";
const LOG_LINES: usize = 128;
const NEXT_LOG: &[u8] = b"\r\nlog after Enter\r\n";
const PROMPT: &[u8] = b"\r\nshell> ";

impl server::Handler for Echo {
    type Error = russh::Error;

    async fn auth_password(&mut self, _user: &str, password: &str) -> Result<Auth, Self::Error> {
        Ok(if password == PASSWORD {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }

    async fn channel_open_session(
        &mut self,
        _channel: Channel<Msg>,
        reply: ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        reply.accept().await;
        Ok(())
    }

    async fn shell_request(
        &mut self,
        channel: ChannelId,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        if self.stream_input.is_some() {
            for _ in 0..LOG_LINES {
                session.data(channel, LOG_LINE.to_vec())?;
            }
        }
        Ok(())
    }

    async fn data(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        if let Some(input) = &self.stream_input {
            let _ = input.send(data.to_vec());
            match data {
                b"\r" => session.data(channel, NEXT_LOG.to_vec())?,
                b"\x03" => session.data(channel, PROMPT.to_vec())?,
                _ => {}
            }
            return Ok(());
        }
        for piece in data.chunks(64) {
            session.data(channel, piece.to_vec())?;
        }
        Ok(())
    }
}

/// Serves on a loopback port with a Dropbear-sized receive window.
async fn serve(handler: Echo) -> SocketAddr {
    let key = PrivateKey::random(&mut russh::keys::key::safe_rng(), Algorithm::Ed25519)
        .expect("host key");
    let config = Arc::new(server::Config {
        keys: vec![key],
        window_size: 24 * 1024,
        auth_rejection_time: Duration::ZERO,
        auth_rejection_time_initial: Some(Duration::ZERO),
        ..Default::default()
    });
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            let _ = server::run_stream(Arc::clone(&config), socket, handler.clone()).await;
        }
    });
    addr
}

/// A paste far larger than the server's window comes back whole while the
/// terminal is still writing it, and the tab can still be closed. The pump
/// waits for window space on each write; were the echo queued behind it, the
/// window update would never be read.
#[tokio::test]
async fn a_paste_larger_than_the_window_is_echoed_back() {
    isolate_home();
    let addr = serve(Echo { stream_input: None }).await;
    let host = Host {
        name: String::from("echo"),
        hostname: addr.ip().to_string(),
        port: addr.port(),
        user: String::from("tester"),
        password: Some(PASSWORD.to_string()),
        ..Host::default()
    };

    let (raw_tx, mut raw_rx) = mpsc::channel(256);
    let (tx, mut events) = mpsc::channel(64);
    let (exited_tx, mut exited) = mpsc::unbounded_channel();
    // Drain the output nudges the way a frontend does, keeping the exits.
    tokio::spawn(async move {
        while let Some(event) = events.recv().await {
            if let CoreEvent::PtyExited(id) = event {
                let _ = exited_tx.send(id);
            }
        }
    });

    let mut ptys = PtyManager::new();
    let id = ptys
        .open_pending(&host, 80, 24, tx, Some(raw_tx))
        .expect("open");
    ptys.start(id);
    // Both ways a paste arrives: the desktop app's 8 KiB pieces, and one write.
    let paste = vec![b'p'; 256 * 1024];
    for piece in paste.chunks(8 * 1024) {
        ptys.write(id, piece).expect("write");
    }
    ptys.write(id, &paste).expect("write");

    let mut echoed = 0;
    while echoed < 2 * paste.len() {
        let bytes = timeout(Duration::from_secs(20), raw_rx.recv())
            .await
            .unwrap_or_else(|_| panic!("echo stalled at {echoed} bytes"))
            .expect("the session is alive");
        echoed += bytes.iter().filter(|&&b| b == b'p').count();
    }

    ptys.close(id);
    let ended = timeout(Duration::from_secs(10), exited.recv())
        .await
        .expect("the session ends when closed");
    assert_eq!(ended, Some(id));
}

#[tokio::test]
async fn control_input_reaches_ssh_while_terminal_output_is_backpressured() {
    isolate_home();
    let (input_tx, mut input_rx) = mpsc::unbounded_channel();
    let addr = serve(Echo {
        stream_input: Some(input_tx),
    })
    .await;
    let host = Host {
        name: String::from("stream"),
        hostname: addr.ip().to_string(),
        port: addr.port(),
        user: String::from("tester"),
        password: Some(PASSWORD.to_string()),
        ..Host::default()
    };
    let (raw_tx, mut raw_rx) = mpsc::channel(1);
    let (events, _event_rx) = mpsc::channel(64);
    let mut ptys = PtyManager::new();
    let id = ptys
        .open_pending(&host, 80, 24, events, Some(raw_tx))
        .expect("open");
    ptys.start(id);

    timeout(Duration::from_secs(5), async {
        while raw_rx.is_empty() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("log reached the full output queue");
    // Give the pump another turn while the burst is still waiting and the
    // display has yet to consume a single packet.
    tokio::time::sleep(Duration::from_millis(25)).await;
    for key in [b"\r", b"\x03"] {
        ptys.write(id, key).expect("enqueue terminal input");
        let received = timeout(Duration::from_secs(2), input_rx.recv())
            .await
            .expect("input reached SSH with the output queue full")
            .expect("server is alive");
        assert_eq!(received, key);
    }

    let expected = [
        LOG_LINE.repeat(LOG_LINES),
        NEXT_LOG.to_vec(),
        PROMPT.to_vec(),
    ]
    .concat();
    let mut received = Vec::new();
    timeout(Duration::from_secs(5), async {
        while received.len() < expected.len() {
            received.extend(raw_rx.recv().await.expect("raw output"));
        }
    })
    .await
    .expect("drained logs through the next shell prompt");
    assert_eq!(received, expected);
    ptys.close(id);
}
