<div align="center">

# MySSH

### Every server you manage, in one window. Dashboard, terminal, SFTP, snippets.

<img src="assets/gui.webp" alt="MySSH GUI dashboard" width="900">

<sub>Example hosts and data.</sub>

[![Downloads](https://img.shields.io/github/downloads/wxg0818/MySSH/total?label=total%20installs&color=2ea44f)](https://github.com/wxg0818/MySSH/releases)
[![Latest release](https://img.shields.io/github/v/release/wxg0818/MySSH?label=latest)](https://github.com/wxg0818/MySSH/releases/latest)
[![Stars](https://img.shields.io/github/stars/wxg0818/MySSH?style=flat)](https://github.com/wxg0818/MySSH/stargazers)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Build](https://img.shields.io/github/actions/workflow/status/wxg0818/MySSH/ci.yml?branch=main)](https://github.com/wxg0818/MySSH/actions)

**[Install](#install)** •
**[Features](#what-it-does)** •
**[SSH keys](#ssh-key-setup)** •
**[Comparison](#comparison)** •
**[TUI version](#the-tui-version)**

</div>

---

## Install

Sign in to GitHub with an account that can access this repository and download your desktop installer from [**Releases**](https://github.com/wxg0818/MySSH/releases/latest). For the terminal app, see [The TUI version](#the-tui-version).

| Platform | File |
|----------|------|
| macOS Apple Silicon | `MySSH-aarch64-apple-darwin.dmg` |
| macOS Intel | `MySSH-x86_64-apple-darwin.dmg` |
| Linux x86_64 | `MySSH-x86_64.AppImage` / `.deb` / `.rpm` |
| Windows x86_64 | `MySSH-x86_64-setup.exe` |

### Homebrew on macOS

Install the MySSH desktop app from this repository's Homebrew tap. GitHub CLI uses an account with access to `wxg0818/MySSH` to clone the tap and download the release.

```bash
brew install gh
gh auth login --hostname github.com --git-protocol https
gh auth setup-git --hostname github.com
brew tap wxg0818/myssh https://github.com/wxg0818/MySSH.git
brew install --cask wxg0818/myssh/myssh
```

Run `brew update` and `brew upgrade --cask wxg0818/myssh/myssh` when the tap publishes a new cask version. Use `brew uninstall --cask wxg0818/myssh/myssh` to remove the app.

If the same copy of `MySSH.app` from the release is already in `/Applications`, add `--adopt` to the install command. If macOS blocks the first launch, follow [Apple's instructions for opening the app](https://support.apple.com/en-us/102445).

MySSH itself runs without an account and reads your existing `~/.ssh/config`, including hosts behind a bastion (`ProxyJump`).

---

## What it does

Add a server once and see its connection status, address, uptime and system on the dashboard. Quick connect opens a PTY terminal with a resizable remote file browser and live CPU, memory and disk usage. The card menu also provides editing, cloning and file management.

### Live dashboard
Cards show each host's connection status, address, uptime and operating system. Group the grid by tag, sort it, or drag a server name to set your own order. CPU, memory and disk usage appear beside the terminal after connecting.

### Real terminals
Full PTY sessions in tabs. Open as many servers as you need, switch between them from the sidebar, and keep them running while you work in the dashboard.

<img src="assets/terminal.webp" alt="MySSH terminal with resource usage and remote file browser" width="900">

### Two panel SFTP
Local on the left, remote on the right. Tick the files and folders you want and move them across, or just drag them from one side to the other, or straight from your file manager onto the server. Watch the progress bar, select many at once, see when each file was last changed. Nobody remembers `scp -r` syntax anyway.

You can browse remote directories while a file downloads. Large files use concurrent SFTP reads. To tune a new SFTP session, add these values to `config.toml` in your MySSH config directory:

```toml
[sftp]
download_chunk_kib = 128
download_concurrency = 16
```

The chunk size is clamped to 32–256 KiB and further reduced to the server's reported limits. Servers that do not report a read limit use requests of at most 64 KiB. Concurrency is clamped to 1–32 simultaneous reads per file.

### Snippets
Save the commands you paste every week. Pick a snippet, tick the hosts to send it to, and it runs on all of them at once. Snippets take parameters, so `sudo systemctl restart {{service}}` asks you for the name.

### Search everything
Hit ⌘K and start typing. Every host you have, plus every session already open. Enter drops you into a terminal on the host you picked, or back into the session you left.

### Streamer mode
Swaps every real IP on screen for a fake one. Record a demo or share your screen without leaking client infrastructure.

### Light and dark themes
Both ship in the app. Switch from the sidebar.

### Small
An earlier M4 Mac comparison reported around 130 MB of RAM for MySSH and 649 MB for Termius. These figures have not been remeasured for the current version; see the [comparison](#comparison).

---

## SSH key setup

Password auth on a fresh VPS is the thing you always mean to fix and never do. MySSH does it in one click.

Pick a host you added yourself that has no key configured, hit **Set up SSH key**, and the app generates an Ed25519 key, appends the public half to `authorized_keys`, and switches the host over to key auth. It then opens a fresh connection with the new key to prove the key works, and only after that does it turn password login off. There is no confirmation step in between: starting the flow means going through with it.

Before touching `sshd_config` it saves a backup on the server. If any step fails, it restores the backup and leaves your access exactly as it was. Your private key never leaves your machine, and nothing gets sent anywhere except the server you chose.

The code lives in [`crates/myssh-core/src/ssh/key_setup.rs`](crates/myssh-core/src/ssh/key_setup.rs). Read it before you point this at production. That is the whole point of shipping it open source.

Keys with a passphrase work too. When a key is encrypted, MySSH asks for its passphrase once and keeps it in memory until you quit; it is never written to disk. On macOS and Linux a key already loaded in `ssh-agent` is used without asking. The host **Password** field is the server login password, not a key passphrase.

---

## Comparison

The figures below are previously documented measurements on an M4 Mac with both apps open and idle. They have not been remeasured for the current version.

| | MySSH | Termius | tmux + ssh |
|---|---|---|---|
| RAM at idle | ~130 MB | ~649 MB | tiny |
| Processes | 4 | 9 | 1 |
| Live metrics dashboard | ✅ | ✅ | ❌ |
| Two panel SFTP | ✅ | ✅ | ❌ |
| Snippets and broadcast | ✅ | ✅ | ❌ |
| One click key setup | ✅ | ❌ | ❌ |
| Account required | ❌ | ✅ | ❌ |
| Telemetry | ❌ | ✅ | ❌ |
| Open source | ✅ | ❌ | ✅ |
| Price | free | 💰 | free |

tmux stays in the table because it is what most of us actually use. It wins on weight and loses on everything visual.

---

## The TUI version

Build the terminal version from this repository with Cargo or Nix.

![MySSH TUI dashboard with example hosts](assets/tui.webp)

Same engine underneath: the repo is a cargo workspace where `crates/myssh-core` holds the logic and the frontends sit on top. Dashboard, SFTP, snippets, multi session tabs, fuzzy search, plus four themes (`default`, `dracula`, `nord`, `gruvbox`) and remappable keys in `config.toml`.

```bash
# From an authenticated checkout
cargo install --locked --path crates/myssh-tui
nix run .
```

Run `myssh-tui` after installing with Cargo. Cargo also installs `omny` for existing scripts. If another package already provides `omny`, add `--bin myssh-tui` to install just the new command.

Press `a` to add a host, `/` to search, `g` to group by tag, `?` for help, and `Shift+K` to set up keys on the selected host.

New installations store shared GUI and TUI configuration in `~/.config/myssh/` on Linux, `~/Library/Application Support/myssh/` on macOS, or `%APPDATA%\myssh\` on Windows. MySSH uses the existing `omnyssh` directory when the new directory is absent. It reads `~/.ssh/config` at startup.

Use `myssh-tui --help` for command options. The manual is available as `man myssh-tui` when installed with Nix or the installer script.

---

## Troubleshooting

**macOS: hosts on your network fail with "No route to host".** macOS lets an app reach devices on the local network only once you allow it. Turn MySSH on in System Settings → Privacy & Security → Local Network (off and on again if it already is), then reopen the app. The terminal running `myssh-tui` also needs local network access.

**Synology: the terminal ends with "Permission denied, please try again." right after the password.** DSM gives a shell only to members of the administrators group, and only while Control Panel → Terminal & SNMP → Enable SSH service is on. Other accounts can still use SFTP.

---

## Contributing

Pull requests welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has the setup, the conventions and the checklist. Open an issue first if you plan something big, so we do not both build it.

Workspace layout:

```
crates/myssh-core   engine, frontend agnostic
crates/myssh-tui    TUI application (binary: myssh-tui)
crates/myssh-gui    Tauri desktop application
```

## License

Apache 2.0. See [LICENSE](LICENSE).

<div align="center">

### ⭐ Star the repo if MySSH saved you a terminal tab

[Report a bug](https://github.com/wxg0818/MySSH/issues) •
[Request a feature](https://github.com/wxg0818/MySSH/issues) •
[Discussions](https://github.com/wxg0818/MySSH/discussions)

</div>
