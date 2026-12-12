//! The latency readout of the dashboard poller, driven through `PollManager`.
//!
//! A reachability host times the TCP handshake of its probe, so a local
//! listener is enough to exercise it without an SSH server.

use std::time::Duration;

use tokio::net::TcpListener;
use tokio::sync::mpsc;

use myssh_core::event::CoreEvent;
use myssh_core::ssh::client::{Host, MonitorMode};
use myssh_core::ssh::pool::PollManager;

fn port_check_host(port: u16) -> Host {
    Host {
        name: String::from("probe"),
        hostname: String::from("127.0.0.1"),
        port,
        monitoring: MonitorMode::TcpPort,
        ..Host::default()
    }
}

/// The first latency reading the poller reports, or `None` if none arrives in time.
async fn first_latency(rx: &mut mpsc::Receiver<CoreEvent>) -> Option<Option<Duration>> {
    tokio::time::timeout(Duration::from_secs(10), async {
        while let Some(event) = rx.recv().await {
            if let CoreEvent::HostLatency(_, latency) = event {
                return Some(latency);
            }
        }
        None
    })
    .await
    .ok()
    .flatten()
}

#[tokio::test]
async fn a_reachable_port_reports_its_handshake_time() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().expect("local addr").port();
    tokio::spawn(async move { while listener.accept().await.is_ok() {} });

    let (tx, mut rx) = mpsc::channel(64);
    let manager = PollManager::start(vec![port_check_host(port)], tx, Duration::from_secs(30));
    let latency = first_latency(&mut rx).await;
    manager.shutdown();

    let latency = latency
        .expect("the poller never reported a latency")
        .expect("a listening port must report a time, not a timeout");
    assert!(
        latency < Duration::from_secs(1),
        "loopback took {latency:?}"
    );
}

#[tokio::test]
async fn a_closed_port_reports_no_latency() {
    // Bind and drop: the port is free, so a dial is refused at once.
    let port = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind")
        .local_addr()
        .expect("local addr")
        .port();

    let (tx, mut rx) = mpsc::channel(64);
    let manager = PollManager::start(vec![port_check_host(port)], tx, Duration::from_secs(30));
    let latency = first_latency(&mut rx).await;
    manager.shutdown();

    assert_eq!(
        latency.expect("the poller never reported a latency"),
        None,
        "a refused dial must not read as a time"
    );
}
