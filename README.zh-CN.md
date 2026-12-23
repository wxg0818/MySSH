<div align="center">

[English](README.md) · **简体中文**

# MySSH

### 你管理的每台服务器，都在一个窗口里：主机总览、终端、SFTP、命令片段。

<img src="assets/gui.webp" alt="显示主机状态、延迟和运行时长的 MySSH 主机总览" width="900">

<sub>示例主机和数据。</sub>

[![Downloads](https://img.shields.io/github/downloads/wxg0818/MySSH/total?label=total%20installs&color=2ea44f)](https://github.com/wxg0818/MySSH/releases)
[![Latest release](https://img.shields.io/github/v/release/wxg0818/MySSH?label=latest)](https://github.com/wxg0818/MySSH/releases/latest)
[![Stars](https://img.shields.io/github/stars/wxg0818/MySSH?style=flat)](https://github.com/wxg0818/MySSH/stargazers)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Build](https://img.shields.io/github/actions/workflow/status/wxg0818/MySSH/ci.yml?branch=main)](https://github.com/wxg0818/MySSH/actions)

**[安装](#安装)** •
**[功能](#功能)** •
**[快捷键](#快捷键)** •
**[SSH 密钥](#一键配置-ssh-密钥)** •
**[对比](#对比)** •
**[TUI 版本](#tui-版本)**

</div>

---

## 安装

从 [**Releases**](https://github.com/wxg0818/MySSH/releases/latest) 下载桌面安装包。终端版见 [TUI 版本](#tui-版本)。

| 平台 | 文件 |
|------|------|
| macOS Apple Silicon | `MySSH-aarch64-apple-darwin-v1.0.1.dmg` |
| macOS Intel | `MySSH-x86_64-apple-darwin-v1.0.1.dmg` |
| Linux x86_64 | `MySSH-x86_64-v1.0.1.AppImage` / `.deb` / `.rpm` |
| Windows x86_64 | `MySSH-x86_64-setup-v1.0.1.exe` |

### macOS 上用 Homebrew 安装

从本仓库的 Homebrew tap 安装桌面版。

```bash
brew tap wxg0818/myssh https://github.com/wxg0818/MySSH.git
brew install --cask wxg0818/myssh/myssh
```

tap 发布新版本后，运行 `brew update` 和 `brew upgrade --cask wxg0818/myssh/myssh` 升级；卸载用 `brew uninstall --cask wxg0818/myssh/myssh`。

如果 `/Applications` 里已经有同一个发布包装的 `MySSH.app`，安装命令加上 `--adopt`。如果 macOS 阻止首次启动，按 [Apple 的说明打开应用](https://support.apple.com/zh-cn/102445)。

MySSH 本身不需要注册账号，直接读取现有的 `~/.ssh/config`（包括经跳板机 `ProxyJump` 访问的主机），并支持从 Xshell 与 OpenSSH Config 批量导入主机。

---

## 功能

添加一次服务器，主机总览就能看到它是否在线、响应多快、运行了多久、跑的什么系统。点「快速连接」打开真正的终端，旁边是这台服务器的 CPU、内存、磁盘占用，以及可调宽度的远程文件浏览器。

### 主机总览
主机卡片显示连接状态、可复制的地址和延迟，有数据时还会显示运行时长和操作系统。顶部统计全部、在线、告警和离线的主机数。可以直接在卡片上修改分组和标签，也可以按分组筛选、按标签分组、排序，或拖动卡片自定义顺序。SSH 监控复用现有连接测延迟，端口检测测量 TCP 握手耗时。

### 批量导入主机（Xshell / OpenSSH Config）
在主机总览「添加主机」旁点击「导入」，通过两步向导即可迁移已有会话：先选择来源（**自动识别（默认）** / **Xshell** / **OpenSSH Config**），再选择或拖入 `.xts` 导出包、`.xsh` 文件、包含 `.xsh` 的文件夹或标准 OpenSSH `config` 文件。落盘前可预览识别来源、预计导入数、新建分组（多层目录自动映射为扁平分组如 `生产 / 华东`，且不创建空分组）及告警/跳过详情，并按行勾选；同名冲突默认「跳过冲突」（绝不覆盖已有主机），也可切换为「自动重命名」。Xshell 加密密码仅告警不落盘明文；OpenSSH 导入完整保留 `IdentityFile`、`ProxyJump`、`LocalForward` 与 `ForwardAgent`。

### 终端与分屏
完整的 PTY 终端，以标签页打开，可以左右或上下分屏。每个窗格顶部显示主机名和 `user@地址`。分屏时，接收键盘输入的窗格是蓝色外框、实心光标，其余窗格是空心光标。用 ⌘[ / ⌘]（Windows 和 Linux 上是 Ctrl+Alt+← / →）切换窗格，这两组按键不会发给 shell。同一台主机开第二个会话时，标签显示为 `web-01 #2`，编号打开后固定不变。侧边栏显示已连接的终端数，底部状态栏显示当前焦点窗格和它的延迟。

<img src="assets/terminal.webp" alt="显示高亮日志的 MySSH 分屏终端" width="900">

### 多终端同步输入
支持将键盘输入和快捷指令同步广播到多个分屏终端（macOS 按 `⌘⇧Y`，Windows / Linux 按 `Ctrl+Shift+Y`）。参与同步的终端会在标签栏、窗格顶部与状态栏显示醒目标识；遇到密码/验证码提示或全屏程序自动暂停同步，执行高风险命令或多行粘贴前弹出二次确认。默认仅在分屏状态下启用同步输入，防止误向后台标签页发送命令（可在设置中经高危确认关闭）。

<img src="assets/sync-input.gif" alt="MySSH 多终端同步输入与高危命令二次确认演示" width="900">

### 终端内容搜索
macOS 按 `⌘F`（Windows / Linux 按 `Ctrl+Shift+F`）打开终端搜索框，支持大小写/正则选项、实时匹配计数与高亮跳转（含备用屏幕覆盖高亮），分屏终端各自独立搜索。历史滚动行数可在设置中自定义（500 – 100,000 行）。

<img src="assets/terminal-search.gif" alt="MySSH 终端内容搜索与匹配高亮演示" width="900">

出现历史命令提示时，直接按 `Tab` 仍可使用远程 Shell 的补全功能。要填入历史命令，先用上下方向键选中一条，再按 `Tab`。

如果服务器或跳板机的主机密钥发生变化，MySSH 会暂停连接并展示新旧指纹。请通过可信的服务器控制台或管理员核实新指纹。确认一致后，点击「更新密钥并重连」即可恢复受影响的会话。替换 `known_hosts` 中的密钥前会先备份原文件。

### 输出高亮
服务器上的纯文本日志，在你的屏幕上会自动着色：日志级别、时间戳、UUID、IP 地址、网址、Java 堆栈、异常，以及 `failed`、`ok` 这类结果关键词。每类内置规则都可以单独关闭，关闭总开关时会平滑收起规则与预览区并完整保留配置。也可以在设置里添加自己的规则：一个正则表达式、一种颜色、加粗或下划线、只给匹配文字上色或整行上色，保存前可以拿自己的日志试效果。复制出来的仍是服务器发送的原文；vim、top、less 等全屏程序不受影响。规则可以以 JSON 导出、导入，方便在多台电脑之间同步。

<img src="assets/highlight.webp" alt="MySSH 设置中的终端输出高亮规则和预览" width="900">

### 双栏 SFTP
左边本地，右边远程。可以勾选文件和文件夹批量传输，从一侧拖到另一侧，或从系统文件管理器拖到远程窗格上传。列表显示修改时间，进度条显示传输进度。可以直接编辑不超过 1 MiB 的本地或远程 UTF-8 文本文件。删除远程文件前，MySSH 会列出待删除项并请你确认。

单击目录进入下一层，或通过顶部可点击面包屑快速跳转；支持按名称、大小、修改时间排序。双击文本文件直接在线编辑（支持 `⌘F` / `Ctrl+F` 页内搜索与保存前乐观锁冲突检测），双击二进制文件展示文件信息与下载入口。远程上传前会实时核对服务器目标路径是否存在再决定是否提示覆盖，写入 `.filepart` 临时文件并在校验后原子替换，中断后支持校验续传。可在设置中配置「默认下载目录」（默认跟随系统下载目录并开启「下载时直接保存到默认目录」），也可开启「终端与 SFTP 目录联动」，让展开的 SFTP 面板自动跟随终端目录切换。

<img src="assets/demo.gif" alt="MySSH 从主机总览打开终端，再在侧边 SFTP 面板编辑远程文件的演示" width="900">

点击状态栏「传输」，可以查看当前会话最近 200 条记录、实时速度与预计剩余时间（ETA），支持单任务暂停、继续、取消、单独筛选已取消任务、复制目标路径、跳转远程目录或在系统文件管理器中定位已下载文件。关闭会话后记录会清除。

下载时仍可浏览远程目录。大文件上传和下载支持并发分块传输。可在 MySSH 配置目录的 `config.toml` 中设置新会话的参数。

```toml
[sftp]
download_chunk_kib = 128
download_concurrency = 16
upload_chunk_kib = 128
upload_concurrency = 16
```

分块大小可设为 32–256 KiB，实际大小还受服务器限制。服务器未报告相应读写上限时，每次请求最多 64 KiB。每个文件允许 1–32 个并发请求。

### 命令片段与内置模板
把每周都要粘贴的命令存下来。片段支持参数，比如 `sudo systemctl restart {{service}}` 运行时会让你填服务名。一个片段可以同时在多台主机上运行：逐台勾选、按主机总览里的分组选，或者按标签选（之后打上同样标签的主机也会包含进来），在结果面板里查看每台主机的输出。

MySSH 内置 26 个模板，涵盖系统查询、服务管理、日志排查、网络查询和容器运维。模板参数会做 shell 转义，标记为会修改主机的模板在运行前会提示。容器滚动日志会为每台选中的主机打开一个终端标签，一次最多 5 台。想自定义模板，可以复制成自己的片段再改。

在终端里，标签栏右侧的「快捷指令」会列出你的片段和内置模板。选中后，命令会填到当前焦点窗格的提示符后面，确认后按回车执行。

<img src="assets/snippets.webp" alt="内置命令模板" width="900">

### 全局搜索
macOS 按 ⌘K，Windows 和 Linux 按 Ctrl+K，搜索主机和已打开的会话。按回车连接所选主机，或切换到所选会话。

### 隐藏主机
可以把连接失败的主机（比如 `~/.ssh/config` 里过时的别名）从主机总览、全局搜索和分屏主机列表中隐藏，需要时在「隐藏主机」页恢复。也可以在设置里隐藏该页面及主机卡片上的隐藏操作。

### 演示模式
录制演示或共享屏幕时，可以用演示模式遮盖界面上的主机地址（macOS 用 ⌘⇧S，Windows 和 Linux 用 Ctrl+Shift+S）。

### 主题与语言
浅色和深色主题，在侧边栏切换。界面语言默认跟随系统（英文或简体中文），也可以在设置里指定。

### 轻量
之前在 M4 Mac 上的对比显示，MySSH 占用约 130 MB 内存，Termius 约 649 MB。这些数据没有针对当前版本重新测量，见[对比](#对比)。

---

## 快捷键

| 操作 | macOS | Windows / Linux |
|---|---|---|
| 搜索主机和会话 | ⌘K | Ctrl+K |
| 搜索终端内容 | ⌘F | Ctrl+Shift+F |
| 开启或退出多终端同步输入 | ⌘⇧Y | Ctrl+Shift+Y |
| 收起或展开侧边栏 | ⌘B | Ctrl+B |
| 关闭当前标签 | ⌘W | —（Ctrl+W 留给 shell 删除单词） |
| 分屏时切换到上一个 / 下一个窗格 | ⌘[ / ⌘] | Ctrl+Alt+← / → |
| 复制终端中选中的文字 | ⌘C | Ctrl+Shift+C |
| 演示模式 | ⌘⇧S | Ctrl+Shift+S |
| 刷新指标（主机总览） | R | R |
| 按标签分组（主机总览） | G | G |

---

## 一键配置 SSH 密钥

新 VPS 上的密码登录，总是想着要改、却一直没改。MySSH 一键搞定。

从自己添加的主机菜单打开 SSH 密钥配置，查看变更并确认。MySSH 会生成或复用 Ed25519 密钥，把公钥加入 `authorized_keys`，并新建连接验证密钥登录。账号具备免密 `sudo` 时，应用才会尝试关闭 SSH 密码登录。

MySSH 会先备份 `sshd_config`。如果服务器配置修改失败，应用会尝试恢复备份并显示结果。私钥保存在本机。

代码在 [`crates/myssh-core/src/ssh/key_setup.rs`](crates/myssh-core/src/ssh/key_setup.rs)。用在生产环境之前，建议先读一遍——这正是开源发布它的意义。

带口令的密钥也可以用。密钥加密时，MySSH 只问一次口令，在退出前一直保存在内存里，从不写入磁盘。在 macOS 和 Linux 上，已经加载到 `ssh-agent` 的密钥会直接使用，不再询问。主机设置里的「密码」是服务器登录密码，不是密钥口令。

---

## 对比

下表是之前在 M4 Mac 上、两个应用都打开并空闲时的测量数据，没有针对当前版本重新测量。

| | MySSH | Termius | tmux + ssh |
|---|---|---|---|
| 空闲内存 | ~130 MB | ~649 MB | 极小 |
| 进程数 | 4 | 9 | 1 |
| 实时指标总览 | ✅ | ✅ | ❌ |
| 双栏 SFTP | ✅ | ✅ | ❌ |
| 批量导入主机（Xshell / OpenSSH） | ✅ | ✅ | ❌ |
| 片段多主机运行 | ✅ | ✅ | ❌ |
| 一键配置密钥 | ✅ | ❌ | ❌ |
| 需要账号 | ❌ | ✅ | ❌ |
| 遥测 | ❌ | ✅ | ❌ |
| 开源 | ✅ | ❌ | ✅ |
| 价格 | 免费 | 💰 | 免费 |

tmux 留在表里，是因为大多数人实际上用的就是它。论体积它赢，论可视化它全输。

---

## TUI 版本

用 Cargo 或 Nix 从本仓库构建终端版。

![MySSH TUI 主机总览（示例主机）](assets/tui.webp)

底层是同一套引擎：仓库是一个 cargo workspace，`crates/myssh-core` 放核心逻辑，各前端在它之上。TUI 提供主机总览、SFTP、命令片段、多会话标签、模糊搜索，四套主题（`default`、`dracula`、`nord`、`gruvbox`），按键可在 `config.toml` 里重新映射。分屏、多终端同步输入、终端搜索、批量导入主机、快捷指令、输出高亮和隐藏主机目前只在桌面版中提供。

```bash
# 在已认证的仓库副本中
cargo install --locked --path crates/myssh-tui
nix run .
```

用 Cargo 安装后运行 `myssh-tui`。Cargo 也会安装 `omny`，供现有脚本使用；如果已有别的软件包提供了 `omny`，加上 `--bin myssh-tui` 只安装新命令。

按 `a` 添加主机，`/` 搜索，`g` 按标签分组，`?` 查看帮助，`Shift+K` 为选中的主机配置密钥。

新安装的 GUI 和 TUI 共用配置，存放在 `~/.config/myssh/`（Linux）、`~/Library/Application Support/myssh/`（macOS）或 `%APPDATA%\myssh\`（Windows）。新目录不存在时，MySSH 会使用已有的 `omnyssh` 目录。启动时读取 `~/.ssh/config`。

命令选项见 `myssh-tui --help`。通过 Nix 或安装脚本安装时，可以用 `man myssh-tui` 查看手册。

---

## 常见问题

**macOS：局域网里的主机连接失败，提示 "No route to host"。** macOS 只有在你允许之后，才让应用访问本地网络设备。在「系统设置 → 隐私与安全性 → 本地网络」里打开 MySSH（已经打开的话，先关再开），然后重新打开应用。运行 `myssh-tui` 的终端也需要本地网络权限。

**群晖：输入密码后终端立即结束，提示 "Permission denied, please try again."。** DSM 只给 administrators 组的成员提供 shell，而且要在「控制面板 → 终端机和 SNMP → 启动 SSH 功能」打开的情况下。其他账号仍然可以使用 SFTP。

---

## 参与贡献

欢迎提交 Pull Request。[CONTRIBUTING.md](CONTRIBUTING.md) 里有环境搭建、约定和检查清单。如果打算做比较大的改动，请先开 issue，免得我们重复开发。

仓库结构：

```
crates/myssh-core   核心引擎，与前端无关
crates/myssh-tui    TUI 应用（可执行文件：myssh-tui）
crates/myssh-gui    Tauri 桌面应用
```

## 贡献者

- **[@wxg0818](https://github.com/wxg0818)** — 项目维护者
- **Claude Code** — AI 协作贡献者
- **ChatGPT** — AI 协作贡献者
- **Gemini** — AI 协作贡献者

## 许可证

Apache 2.0，见 [LICENSE](LICENSE)。

<div align="center">

### ⭐ 如果 MySSH 帮你省了一个终端标签，欢迎点个 Star

[报告问题](https://github.com/wxg0818/MySSH/issues) •
[功能建议](https://github.com/wxg0818/MySSH/issues) •
[讨论区](https://github.com/wxg0818/MySSH/discussions)

</div>
