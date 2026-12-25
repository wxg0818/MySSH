<div align="center">

**English** · [简体中文](README.zh-CN.md)

# MySSH

### Every server you manage, in one window. Dashboard, terminal, SFTP, snippets.

<img src="assets/gui.webp" alt="MySSH dashboard with host status, latency and uptime" width="900">

<sub>Example hosts and data.</sub>

[![Downloads](https://img.shields.io/github/downloads/wxg0818/MySSH/total?label=total%20installs&color=2ea44f)](https://github.com/wxg0818/MySSH/releases)
[![Latest release](https://img.shields.io/github/v/release/wxg0818/MySSH?label=latest)](https://github.com/wxg0818/MySSH/releases/latest)
[![Stars](https://img.shields.io/github/stars/wxg0818/MySSH?style=flat)](https://github.com/wxg0818/MySSH/stargazers)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Build](https://img.shields.io/github/actions/workflow/status/wxg0818/MySSH/ci.yml?branch=main)](https://github.com/wxg0818/MySSH/actions)

**[Install](#install)** •
**[Features](#what-it-does)** •
**[Shortcuts](#shortcuts)** •
**[SSH keys](#ssh-key-setup)** •
**[Comparison](#comparison)** •
**[TUI version](#the-tui-version)**

</div>

---

## Install

Download your desktop installer from [**Releases**](https://github.com/wxg0818/MySSH/releases/latest). For the terminal app, see [The TUI version](#the-tui-version).

| Platform | File |
|----------|------|
| macOS Apple Silicon | `MySSH-aarch64-apple-darwin-v1.0.2.dmg` |
| macOS Intel | `MySSH-x86_64-apple-darwin-v1.0.2.dmg` |
| Linux x86_64 | `MySSH-x86_64-v1.0.2.AppImage` / `.deb` / `.rpm` |
| Windows x86_64 | `MySSH-x86_64-setup-v1.0.2.exe` |

### Homebrew on macOS

Install the MySSH desktop app from this repository's Homebrew tap.

```bash
brew tap wxg0818/myssh https://github.com/wxg0818/MySSH.git
brew install --cask wxg0818/myssh/myssh
```

Run `brew update` and `brew upgrade --cask wxg0818/myssh/myssh` when the tap publishes a new cask version. Use `brew uninstall --cask wxg0818/myssh/myssh` to remove the app.

If the same copy of `MySSH.app` from the release is already in `/Applications`, add `--adopt` to the install command. If macOS blocks the first launch, follow [Apple's instructions for opening the app](https://support.apple.com/en-us/102445).

MySSH itself runs without an account, reads your existing `~/.ssh/config` (including hosts behind a bastion via `ProxyJump`), and can bulk-import hosts from Xshell and external OpenSSH config files.

---

## What it does

Add a server once and the dashboard shows whether it is up, how quickly it answers, how long it has been running and what it runs. Quick connect opens a real terminal with the server's CPU, memory and disk beside it and a remote file browser you can resize.

### Live dashboard
Host cards show connection status, a copyable address and latency, plus uptime and the operating system when available. The header counts all, online, alerting and offline hosts. Set a host's group and tags straight from its card, filter by group, group by tag, sort, or drag a name to set your own order. MySSH measures SSH latency on the monitoring connection it already holds. For a port check, it measures the TCP handshake.

### Host import (Xshell & OpenSSH Config)
Click **Import** next to **Add host** on the dashboard to migrate existing sessions in two steps — pick a source (**Auto-detect**, **Xshell**, or **OpenSSH Config**) and drop or browse `.xts` archives, `.xsh` files, folders of `.xsh` sessions, or standard SSH `config` files. Before writing to `hosts.toml`, MySSH previews detected sources, hosts, new groups (nested folders map to flat groups such as `Prod / East`, without creating empty groups), warnings and skipped entries. Name conflicts default to **Skip** (never overwriting existing hosts) with an optional **Auto-rename** mode. Encrypted Xshell passwords are never written in plaintext and are flagged as warnings; OpenSSH imports preserve `IdentityFile`, `ProxyJump`, `LocalForward` and `ForwardAgent`.

### Terminals and split panes
Full PTY sessions in tabs, split side by side or top to bottom. Each pane has a header with its host and `user@address`. In a split, the pane that takes your keystrokes has a blue frame and a solid cursor; the others show a hollow one. Move between panes with ⌘[ / ⌘] (Ctrl+Alt+← / → on Windows and Linux); those keys never reach the shell. A second session to the same host is numbered `web-01 #2` and keeps its number. The sidebar counts connected terminals, and the status bar names the focused pane and its latency.

<img src="assets/terminal.webp" alt="MySSH split terminal panes with highlighted log output" width="900">

### Multi-terminal synchronized input
Broadcast keystrokes and quick commands across multiple split panes at once (⌘⇧Y on macOS, Ctrl+Shift+Y on Windows and Linux). Synced panes show clear status badges in the tab bar, pane header and status bar. MySSH automatically pauses sync on password/OTP prompts or full-screen apps, and pops a confirmation dialog before running high-risk commands or multi-line pastes. By default sync is restricted to split panes so you never broadcast to hidden background tabs by mistake (configurable in Settings with a high-risk confirmation).

<img src="assets/sync-input.gif" alt="MySSH multi-terminal synchronized input and high-risk command confirmation" width="900">

### Terminal search
Press ⌘F on macOS or Ctrl+Shift+F on Windows and Linux to search terminal scrollback with live match counts, case/regex toggles and highlighted matches (including in alternate-screen buffers). Each split pane keeps its own independent search state. Scrollback depth is configurable from 500 to 100,000 lines in Settings.

<img src="assets/terminal-search.gif" alt="MySSH terminal content search and match highlighting" width="900">

When history suggestions appear, press `Tab` for the remote shell's usual completion. To fill in a past command, select it with the up or down arrow first, then press `Tab`.

If a server or jump host changes its host key, MySSH stops the connection and shows the saved and new fingerprints. Verify the new fingerprint through a trusted server console or administrator. If it matches, choose **Update key and reconnect** to recover the affected sessions. MySSH backs up `known_hosts` before replacing a key.

### Output highlighting
Logs that are plain text on the server get colour on your screen: log levels, timestamps, UUIDs, IP addresses, URLs, Java stack frames, exceptions and words such as `failed` or `ok`. Each built-in group can be switched off, and toggling the master switch off collapses the rule editor while keeping your configuration intact. Add your own rules in Settings — a regular expression, a colour, bold or underline, the matched text or the whole line — and try them on a log of your own before saving. Copying gives back the text exactly as the server sent it, and full-screen programs such as vim, top and less are left alone. Rules export and import as JSON, so they move between machines.

<img src="assets/highlight.webp" alt="Terminal output highlighting rules and preview in MySSH settings" width="900">

### Two panel SFTP
Local on the left, remote on the right. Select files and folders to transfer them in batches, drag them from one side to the other, or drop files from your file manager onto the remote pane. The file list shows modification times, and a progress bar tracks transfers. Edit local or remote UTF-8 text files up to 1 MiB in place. When you delete remote files, MySSH lists the items for confirmation.

Click a folder to open it, or jump via the clickable breadcrumb bar. Sort entries by name, size or modification time. Double-click a text file to edit it inline (with ⌘F / Ctrl+F in-file search and optimistic conflict detection on save), or double-click a binary file to inspect and download it. Remote uploads verify live target existence on the server before prompting to overwrite, write to a `.filepart` temporary file before atomic replacement, and verify digests when resuming interrupted transfers. In Settings you can configure a **Default download folder** (defaults to your OS Downloads folder, with **Save directly to default folder** enabled by default) and optionally mirror terminal `cd` changes into the expanded SFTP panel.

<img src="assets/demo.gif" alt="MySSH demo opening a terminal from the dashboard, then editing a remote file in the docked SFTP browser" width="900">

Choose **Transfers** in the status bar to view the last 200 transfers with live transfer speed and ETA, pause/resume/cancel individual tasks, filter cancelled items, copy target paths, jump to remote folders or reveal downloaded files in your OS file manager. Closing the session clears its history.

You can browse remote directories while a file downloads. Large files use concurrent SFTP reads and writes. Configure new sessions in `config.toml` in your MySSH config directory.

```toml
[sftp]
download_chunk_kib = 128
download_concurrency = 16
upload_chunk_kib = 128
upload_concurrency = 16
```

The chunk size is clamped to 32–256 KiB and further reduced to the server's reported limits. If the server does not report a read or write limit, requests in that direction use at most 64 KiB. Each file supports 1–32 concurrent requests.

### Snippets and templates
Save the commands you paste every week. Snippets take parameters, so `sudo systemctl restart {{service}}` asks you for the name. Run one on many hosts at once — pick them one by one, by dashboard group, or by tag, so hosts you tag later are included — and read each host's output in the results panel.

MySSH ships 26 templates for system checks, services, logs, networking and containers. Template parameters are shell-quoted. Templates marked as changing the host show a warning before they run. The live container log template opens a terminal tab for each selected host, up to five at a time. To customize a built-in template, copy it to your snippets.

In a terminal, **Quick commands** in the tab bar lists your snippets and the built-in templates. Pick a command to fill the focused pane's prompt, then press Enter when you are ready to run it.

<img src="assets/snippets.webp" alt="Built-in snippet templates" width="900">

### Search everything
Press ⌘K on macOS or Ctrl+K on Windows and Linux to search hosts and open sessions. Press Enter to connect to the selected host or switch to the selected session.

### Hidden hosts
Hide a host that keeps failing to connect, such as an old alias in `~/.ssh/config`, from the dashboard, global search and split-pane picker. Restore it from Hidden hosts. You can hide the Hidden hosts page and the dashboard action in Settings.

### Streamer mode
Masks host addresses in the interface while you record a demo or share your screen (⌘⇧S on macOS, Ctrl+Shift+S on Windows and Linux).

### Themes and languages
Light and dark themes, switched from the sidebar. The interface follows your system language, English or Simplified Chinese, unless you pick one in Settings.

### Small
An earlier M4 Mac comparison reported around 130 MB of RAM for MySSH and 649 MB for Termius. These figures have not been remeasured for the current version; see the [comparison](#comparison).

---

## Shortcuts

| Action | macOS | Windows / Linux |
|---|---|---|
| Search hosts and sessions | ⌘K | Ctrl+K |
| Search terminal output | ⌘F | Ctrl+Shift+F |
| Toggle synchronized input | ⌘⇧Y | Ctrl+Shift+Y |
| Collapse or expand the sidebar | ⌘B | Ctrl+B |
| Close the current tab | ⌘W | — (Ctrl+W stays the shell's delete-word) |
| Previous / next pane in a split | ⌘[ / ⌘] | Ctrl+Alt+← / → |
| Copy the terminal selection | ⌘C | Ctrl+Shift+C |
| Streamer mode | ⌘⇧S | Ctrl+Shift+S |
| Refresh metrics (dashboard) | R | R |
| Group by tag (dashboard) | G | G |

---

## SSH key setup

Password auth on a fresh VPS is the thing you always mean to fix and never do. MySSH does it in one click.

Open the key setup action for a host you added, review the changes, and confirm with **Set up key login**. MySSH generates or reuses an Ed25519 key, adds the public key to `authorized_keys`, and verifies key authentication with a fresh connection. It then attempts to disable SSH password login when the account has passwordless `sudo`.

MySSH backs up `sshd_config` before editing it. If the server configuration change fails, MySSH attempts to restore the backup and reports the result. Your private key stays on your machine.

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
| Bulk host import (Xshell / OpenSSH) | ✅ | ✅ | ❌ |
| Snippets on many hosts | ✅ | ✅ | ❌ |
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

Same engine underneath: the repo is a cargo workspace where `crates/myssh-core` holds the logic and the frontends sit on top. Dashboard, SFTP, snippets, multi session tabs, fuzzy search, plus four themes (`default`, `dracula`, `nord`, `gruvbox`) and remappable keys in `config.toml`. Split panes, synchronized input, terminal search, bulk host import, Quick commands, output highlighting and hidden hosts are in the desktop app only.

```bash
# From a local checkout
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

## Contributors

- **[@wxg0818](https://github.com/wxg0818)** — Maintainer
- **Claude Code** — AI coding contributor
- **ChatGPT** — AI coding contributor
- **Gemini** — AI coding contributor

## License

Apache 2.0. See [LICENSE](LICENSE).

<div align="center">

### ⭐ Star the repo if MySSH saved you a terminal tab

[Report a bug](https://github.com/wxg0818/MySSH/issues) •
[Request a feature](https://github.com/wxg0818/MySSH/issues) •
[Discussions](https://github.com/wxg0818/MySSH/discussions)

</div>
