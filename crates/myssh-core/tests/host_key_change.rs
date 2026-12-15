//! End-to-end host key change verification and reconnect integration tests
//! against in-process loopback `russh` servers using an isolated temporary HOME.
//!
//! Covers K01, K02, K03, K16, K17, K18, and single-host `PollManager::refresh_one`.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use russh::keys::ssh_key::private::RsaKeypair;
use russh::keys::{Algorithm, HashAlg, PrivateKey};
use russh::server::{self, Auth, ChannelOpenHandle, Msg, Session};
use russh::Channel;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio::time;

use myssh_core::event::{CoreEvent, HostKeyChangeSource};
use myssh_core::ssh::client::{ConnectionStatus, Host};
use myssh_core::ssh::host_key_change::{
    self, ChangeSourceKind, ConfirmRequest, HostKeyAction, HostKeyChangeStore, UpdateOutcome,
};
use myssh_core::ssh::pool::PollManager;
use myssh_core::ssh::session::SshSession;

const TEST_USER: &str = "ops";
const TEST_PASS: &str = "s3cr3t-test-pass";

struct IsolatedEnv {
    home: PathBuf,
    /// Serializes tests that touch the shared isolated `~/.ssh/known_hosts` / `hosts.toml`.
    lock: tokio::sync::Mutex<()>,
}

fn isolated_env() -> &'static IsolatedEnv {
    static ENV: OnceLock<IsolatedEnv> = OnceLock::new();
    ENV.get_or_init(|| {
        let dir = tempfile::tempdir().expect("tempdir").keep();
        let home = dir.join("home");
        // The Windows known-folder lookup checks that Roaming exists in the
        // temporary profile before returning a config path.
        #[cfg(windows)]
        let cfg = home.join("AppData").join("Roaming");
        #[cfg(not(windows))]
        let cfg = dir.join("config");
        std::fs::create_dir_all(home.join(".ssh")).expect("create .ssh");
        std::fs::create_dir_all(&cfg).expect("create config");
        std::env::set_var("HOME", &home);
        std::env::set_var("USERPROFILE", &home);
        std::env::set_var("XDG_CONFIG_HOME", &cfg);
        #[cfg(windows)]
        std::env::set_var("APPDATA", &cfg);
        std::env::remove_var("SSH_AUTH_SOCK");
        let path = myssh_core::utils::platform::hosts_config_path().expect("test hosts path");
        assert!(path.starts_with(&dir), "refusing to use a real hosts file");
        assert_eq!(std::env::home_dir().as_ref(), Some(&home));
        IsolatedEnv {
            home,
            lock: tokio::sync::Mutex::new(()),
        }
    })
}

fn known_hosts_path() -> PathBuf {
    isolated_env().home.join(".ssh").join("known_hosts")
}

fn write_hosts_toml(hosts: &[Host]) {
    let list = hosts.to_vec();
    myssh_core::config::update_hosts_file(move |file| {
        file.hosts = list;
        Ok(())
    })
    .expect("write hosts.toml");
}

#[derive(Default)]
struct AuthCounters {
    password: AtomicUsize,
    publickey: AtomicUsize,
    keyboard_interactive: AtomicUsize,
    connections: AtomicUsize,
}

#[derive(Clone)]
struct CountingServer {
    counters: Arc<AuthCounters>,
}

impl server::Handler for CountingServer {
    type Error = russh::Error;

    async fn auth_password(&mut self, _user: &str, password: &str) -> Result<Auth, Self::Error> {
        self.counters.password.fetch_add(1, Ordering::SeqCst);
        Ok(if password == TEST_PASS {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }

    async fn auth_publickey(
        &mut self,
        _user: &str,
        _key: &russh::keys::PublicKey,
    ) -> Result<Auth, Self::Error> {
        self.counters.publickey.fetch_add(1, Ordering::SeqCst);
        Ok(Auth::reject())
    }

    async fn auth_keyboard_interactive<'a>(
        &'a mut self,
        _user: &str,
        _submethods: &str,
        _response: Option<server::Response<'a>>,
    ) -> Result<Auth, Self::Error> {
        self.counters
            .keyboard_interactive
            .fetch_add(1, Ordering::SeqCst);
        Ok(Auth::reject())
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<Msg>,
        host_to_connect: &str,
        port_to_connect: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        let target = format!("{host_to_connect}:{port_to_connect}");
        let Ok(mut socket) = TcpStream::connect(target).await else {
            return Ok(());
        };
        reply.accept().await;
        tokio::spawn(async move {
            let mut stream = channel.into_stream();
            let _ = tokio::io::copy_bidirectional(&mut socket, &mut stream).await;
        });
        Ok(())
    }
}

struct SwappableSshServer {
    addr: SocketAddr,
    key_slot: Arc<Mutex<PrivateKey>>,
    counters: Arc<AuthCounters>,
}

impl SwappableSshServer {
    async fn start(initial_key: PrivateKey) -> Self {
        let key_slot = Arc::new(Mutex::new(initial_key));
        let counters = Arc::new(AuthCounters::default());
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");

        let accept_key = Arc::clone(&key_slot);
        let accept_counters = Arc::clone(&counters);
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                accept_counters.connections.fetch_add(1, Ordering::SeqCst);
                let key = accept_key.lock().unwrap().clone();
                let config = Arc::new(server::Config {
                    keys: vec![key],
                    auth_rejection_time: Duration::ZERO,
                    auth_rejection_time_initial: Some(Duration::ZERO),
                    ..Default::default()
                });
                let handler = CountingServer {
                    counters: Arc::clone(&accept_counters),
                };
                tokio::spawn(async move {
                    let _ = server::run_stream(config, socket, handler).await;
                });
            }
        });

        Self {
            addr,
            key_slot,
            counters,
        }
    }

    fn swap_key(&self, new_key: PrivateKey) {
        *self.key_slot.lock().unwrap() = new_key;
    }

    fn reset_counters(&self) {
        self.counters.password.store(0, Ordering::SeqCst);
        self.counters.publickey.store(0, Ordering::SeqCst);
        self.counters
            .keyboard_interactive
            .store(0, Ordering::SeqCst);
        self.counters.connections.store(0, Ordering::SeqCst);
    }

    fn total_auth_attempts(&self) -> usize {
        self.counters.password.load(Ordering::SeqCst)
            + self.counters.publickey.load(Ordering::SeqCst)
            + self.counters.keyboard_interactive.load(Ordering::SeqCst)
    }
}

fn rsa_key() -> PrivateKey {
    let mut rng = russh::keys::key::safe_rng();
    let pair = RsaKeypair::random(&mut rng, 2048).expect("rsa");
    PrivateKey::from(pair)
}

fn ed25519_key() -> PrivateKey {
    let mut rng = russh::keys::key::safe_rng();
    PrivateKey::random(&mut rng, Algorithm::Ed25519).expect("ed25519")
}

fn make_host(name: &str, addr: SocketAddr, proxy_jump: Option<String>) -> Host {
    Host {
        name: name.to_string(),
        hostname: addr.ip().to_string(),
        port: addr.port(),
        user: TEST_USER.to_string(),
        password: Some(TEST_PASS.to_string()),
        proxy_jump,
        ..Host::default()
    }
}

#[tokio::test]
async fn k01_k02_k03_k17_full_rsa_key_change_verify_reconnect_and_subsequent_c() {
    let _guard = isolated_env().lock.lock().await;
    let kh = known_hosts_path();
    let _ = std::fs::remove_file(&kh);

    let key_a = rsa_key();
    let key_b = rsa_key();
    let key_c = rsa_key();
    let fp_a = key_a.public_key().fingerprint(HashAlg::Sha256).to_string();
    let fp_b = key_b.public_key().fingerprint(HashAlg::Sha256).to_string();
    let fp_c = key_c.public_key().fingerprint(HashAlg::Sha256).to_string();

    let server = SwappableSshServer::start(key_a.clone()).await;
    let host = make_host("vm-a", server.addr, None);
    write_hosts_toml(std::slice::from_ref(&host));

    // K01: Empty known_hosts -> first connect records A; second connect trusts A.
    let s1 = SshSession::connect(&host)
        .await
        .expect("first TOFU connect");
    s1.disconnect().await;
    let kh_after_first = std::fs::read_to_string(&kh).expect("known_hosts created");
    assert!(kh_after_first.contains(&key_a.public_key().to_openssh().unwrap()));

    let s2 = SshSession::connect(&host)
        .await
        .expect("second connect with A");
    s2.disconnect().await;
    assert_eq!(std::fs::read_to_string(&kh).unwrap(), kh_after_first);

    // K02: Server switches A -> B. Handshake must fail BEFORE any credentials are sent!
    server.swap_key(key_b.clone());
    server.reset_counters();
    let err = match SshSession::connect(&host).await {
        Ok(_) => panic!("must refuse changed host key B"),
        Err(e) => e,
    };
    assert_eq!(
        server.total_auth_attempts(),
        0,
        "no credentials may be sent when host key changed"
    );
    assert_eq!(
        std::fs::read_to_string(&kh).unwrap(),
        kh_after_first,
        "known_hosts must remain unchanged before confirmation"
    );

    let change = host_key_change::from_error(&err).expect("structured HostKeyChange");
    assert_eq!(change.action(), HostKeyAction::Replace);
    assert_eq!(change.old_fingerprint(), Some(fp_a.as_str()));
    assert_eq!(change.new_fingerprint(), fp_b);
    assert_eq!(change.new_key_type(), "RSA");
    assert_eq!(change.route().unwrap().target_name(), "vm-a");
    assert!(!change.route().unwrap().is_jump());

    // K03: Register & confirm B with pasted ssh-keygen -lf output -> atomic replace + backup + reconnect.
    let store = HostKeyChangeStore::new();
    let reg = store.register(change, ChangeSourceKind::Interactive);
    let change_id = reg.view.change_id.clone().expect("change_id");
    let pasted = format!("2048 {fp_b} root@vm-a (RSA)");

    let res = store
        .confirm(ConfirmRequest {
            change_id: change_id.clone(),
            target_name: "vm-a".into(),
            old_fingerprint: fp_a.clone(),
            new_fingerprint: fp_b.clone(),
            manual_confirmed: false,
            verification_text: pasted,
        })
        .expect("confirm B");
    assert_eq!(res.outcome, UpdateOutcome::Applied);
    assert!(res.first_settlement);
    let backup = res.backup_path.expect("backup created");
    assert_eq!(std::fs::read_to_string(&backup).unwrap(), kh_after_first);

    let kh_after_b = std::fs::read_to_string(&kh).unwrap();
    assert!(kh_after_b.contains(&key_b.public_key().to_openssh().unwrap()));
    assert!(!kh_after_b.contains(&key_a.public_key().to_openssh().unwrap()));

    // Reconnect with original host config succeeds!
    let s3 = SshSession::connect(&host).await.expect("reconnect with B");
    s3.disconnect().await;

    // K17: Server now switches B -> C. Must refuse again, 0 credentials, B stays on disk!
    server.swap_key(key_c.clone());
    server.reset_counters();
    let err_c = match SshSession::connect(&host).await {
        Ok(_) => panic!("must refuse changed host key C"),
        Err(e) => e,
    };
    assert_eq!(server.total_auth_attempts(), 0);
    assert_eq!(std::fs::read_to_string(&kh).unwrap(), kh_after_b);
    let change_c = host_key_change::from_error(&err_c).expect("structured C change");
    assert_eq!(change_c.old_fingerprint(), Some(fp_b.as_str()));
    assert_eq!(change_c.new_fingerprint(), fp_c);

    // Old confirmation ID cannot approve C!
    let replay_wrong = store.confirm(ConfirmRequest {
        change_id,
        target_name: "vm-a".into(),
        old_fingerprint: fp_b,
        new_fingerprint: fp_c,
        manual_confirmed: true,
        verification_text: String::new(),
    });
    assert!(replay_wrong.is_err());
}

#[tokio::test]
async fn k16_proxy_jump_bastion_and_target_key_changes_only_replace_failing_hop() {
    let _guard = isolated_env().lock.lock().await;
    let kh = known_hosts_path();
    let _ = std::fs::remove_file(&kh);

    let bastion_a = ed25519_key();
    let bastion_b = ed25519_key();
    let target_a = ed25519_key();
    let target_b = ed25519_key();

    let bastion_srv = SwappableSshServer::start(bastion_a.clone()).await;
    let target_srv = SwappableSshServer::start(target_a.clone()).await;

    let bastion_host = make_host("bastion", bastion_srv.addr, None);
    let target_host = make_host("internal", target_srv.addr, Some("bastion".into()));
    write_hosts_toml(&[bastion_host.clone(), target_host.clone()]);

    // Initial TOFU through bastion -> target records both keys.
    let s = SshSession::connect(&target_host)
        .await
        .expect("initial jump connect");
    s.disconnect().await;

    // Case 1: Bastion changes key -> hop 0 fails, 0 creds sent to bastion, target NEVER dialed!
    bastion_srv.swap_key(bastion_b.clone());
    bastion_srv.reset_counters();
    target_srv.reset_counters();

    let err = match SshSession::connect(&target_host).await {
        Ok(_) => panic!("bastion key change must fail"),
        Err(e) => e,
    };
    assert_eq!(bastion_srv.total_auth_attempts(), 0);
    assert_eq!(
        target_srv.counters.connections.load(Ordering::SeqCst),
        0,
        "target must not be dialed when bastion key fails"
    );

    let ch = host_key_change::from_error(&err).expect("structured bastion change");
    let route = ch.route().expect("route present");
    assert_eq!(route.target_name(), "internal");
    assert!(route.is_jump());
    assert_eq!(route.failed_hop(), 0);
    assert_eq!(ch.endpoint().port(), bastion_srv.addr.port());

    let store = HostKeyChangeStore::new();
    let reg = store.register(ch.clone(), ChangeSourceKind::Interactive);
    store
        .confirm(ConfirmRequest {
            change_id: reg.view.change_id.unwrap(),
            target_name: "internal".into(),
            old_fingerprint: ch.old_fingerprint().unwrap().into(),
            new_fingerprint: ch.new_fingerprint().into(),
            manual_confirmed: true,
            verification_text: String::new(),
        })
        .expect("update bastion key");

    // Case 2: Now target changes key -> bastion authenticates, target fails at hop 1 with 0 creds!
    target_srv.swap_key(target_b.clone());
    bastion_srv.reset_counters();
    target_srv.reset_counters();

    let err2 = match SshSession::connect(&target_host).await {
        Ok(_) => panic!("target key change must fail"),
        Err(e) => e,
    };
    assert!(
        bastion_srv.total_auth_attempts() > 0,
        "bastion should have authenticated normally"
    );
    assert_eq!(
        target_srv.total_auth_attempts(),
        0,
        "target must not receive credentials on key mismatch"
    );

    let ch2 = host_key_change::from_error(&err2).expect("structured target change");
    let route2 = ch2.route().expect("route present");
    assert_eq!(route2.target_name(), "internal");
    assert!(!route2.is_jump());
    assert_eq!(route2.failed_hop(), 1);
    assert_eq!(ch2.endpoint().port(), target_srv.addr.port());

    let reg2 = store.register(ch2.clone(), ChangeSourceKind::Interactive);
    store
        .confirm(ConfirmRequest {
            change_id: reg2.view.change_id.unwrap(),
            target_name: "internal".into(),
            old_fingerprint: ch2.old_fingerprint().unwrap().into(),
            new_fingerprint: ch2.new_fingerprint().into(),
            manual_confirmed: true,
            verification_text: String::new(),
        })
        .expect("update target key");

    // Whole chain now connects cleanly!
    let s2 = SshSession::connect(&target_host)
        .await
        .expect("jump connect after both updates");
    s2.disconnect().await;
}

#[tokio::test]
async fn g05_poller_emits_host_key_changed_and_wakes_only_on_refresh_one() {
    let _guard = isolated_env().lock.lock().await;
    let kh = known_hosts_path();
    let _ = std::fs::remove_file(&kh);

    let key_a = ed25519_key();
    let key_b = ed25519_key();
    let srv = SwappableSshServer::start(key_a.clone()).await;
    let host = make_host("mon-a", srv.addr, None);
    write_hosts_toml(std::slice::from_ref(&host));

    // Seed known_hosts with A.
    let s = SshSession::connect(&host).await.expect("seed A");
    s.disconnect().await;

    // Switch to B and start poller.
    srv.swap_key(key_b.clone());
    let (tx, mut rx) = mpsc::channel::<CoreEvent>(64);
    let poll = PollManager::start(vec![host.clone()], tx, Duration::from_secs(30));

    // Wait for Monitor HostKeyChanged event.
    let change = time::timeout(Duration::from_secs(5), async {
        loop {
            match rx.recv().await {
                Some(CoreEvent::HostKeyChanged {
                    source: HostKeyChangeSource::Monitor(name),
                    change,
                }) if name == "mon-a" => return change,
                Some(_) => continue,
                None => panic!("channel closed"),
            }
        }
    })
    .await
    .expect("monitor HostKeyChanged event");

    // Confirm update in store.
    let store = HostKeyChangeStore::new();
    let reg = store.register(change.clone(), ChangeSourceKind::Monitor);
    store
        .confirm(ConfirmRequest {
            change_id: reg.view.change_id.unwrap(),
            target_name: "mon-a".into(),
            old_fingerprint: change.old_fingerprint().unwrap().into(),
            new_fingerprint: change.new_fingerprint().into(),
            manual_confirmed: true,
            verification_text: String::new(),
        })
        .expect("confirm monitor key");

    // Wake ONLY mon-a via refresh_one -> should connect immediately without waiting 30s backoff!
    assert!(poll.refresh_one("mon-a"));
    assert!(!poll.refresh_one("non-existent-host"));

    time::timeout(Duration::from_secs(5), async {
        loop {
            match rx.recv().await {
                Some(CoreEvent::HostStatusChanged(name, ConnectionStatus::Connected))
                    if name == "mon-a" =>
                {
                    return;
                }
                Some(_) => continue,
                None => panic!("channel closed"),
            }
        }
    })
    .await
    .expect("poller reconnected immediately after refresh_one");

    poll.shutdown();
}

#[tokio::test]
async fn k18_concurrent_tofu_learn_and_confirmed_replace_preserve_both_hosts() {
    let _guard = isolated_env().lock.lock().await;
    let kh = known_hosts_path();
    let _ = std::fs::remove_file(&kh);

    let key1_a = ed25519_key();
    let key1_b = ed25519_key();
    let key2_a = ed25519_key();

    let srv1 = SwappableSshServer::start(key1_a.clone()).await;
    let srv2 = SwappableSshServer::start(key2_a.clone()).await;
    let host1 = make_host("host-1", srv1.addr, None);
    let host2 = make_host("host-2", srv2.addr, None);
    write_hosts_toml(&[host1.clone(), host2.clone()]);

    // Seed host-1 with key1_a.
    SshSession::connect(&host1)
        .await
        .unwrap()
        .disconnect()
        .await;

    // Switch host-1 to key1_b and capture change.
    srv1.swap_key(key1_b.clone());
    let err = match SshSession::connect(&host1).await {
        Ok(_) => panic!("expected host-1 change"),
        Err(e) => e,
    };
    let ch = host_key_change::from_error(&err).unwrap();
    let store = Arc::new(HostKeyChangeStore::new());
    let reg = store.register(ch.clone(), ChangeSourceKind::Interactive);

    // Run confirmed replace on host-1 concurrently with first-use TOFU connect on host-2!
    let store_clone = Arc::clone(&store);
    let req = ConfirmRequest {
        change_id: reg.view.change_id.unwrap(),
        target_name: "host-1".into(),
        old_fingerprint: ch.old_fingerprint().unwrap().into(),
        new_fingerprint: ch.new_fingerprint().into(),
        manual_confirmed: true,
        verification_text: String::new(),
    };

    let (replace_res, tofu_res) = tokio::join!(
        tokio::task::spawn_blocking(move || store_clone.confirm(req)),
        SshSession::connect(&host2)
    );
    replace_res.unwrap().expect("replace host-1 succeeded");
    tofu_res.expect("tofu host-2 succeeded").disconnect().await;

    // Both keys must be present and valid!
    let final_kh = std::fs::read_to_string(&kh).unwrap();
    assert!(final_kh.contains(&key1_b.public_key().to_openssh().unwrap()));
    assert!(!final_kh.contains(&key1_a.public_key().to_openssh().unwrap()));
    assert!(final_kh.contains(&key2_a.public_key().to_openssh().unwrap()));

    // Both hosts connect cleanly!
    SshSession::connect(&host1)
        .await
        .unwrap()
        .disconnect()
        .await;
    SshSession::connect(&host2)
        .await
        .unwrap()
        .disconnect()
        .await;
}
