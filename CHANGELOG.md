# Changelog

All notable changes to MySSH and its OmnySSH upstream are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).
Versions follow [Semantic Versioning](https://semver.org/).

---

## 1.0.3 — 2026-12-28

对比 `v1.0.2`（2026-12-25）与当前版本，本次更新主要围绕 **主机总览多视图与全局流体动效、GUI 自定义快捷键与分级冲突检测以及服务器资源监控可配置化** 展开。

### ✨ 新增

- **主机总览多视图布局（卡片 / 图标 / 列表）**：仪表盘新增卡片、图标、列表三种展示视图并支持快捷键 `1` / `2` / `3` 切换，图标视图配备缩放滑块（`LiquidSlider`）实时调节尺寸，布局与缩放偏好自动持久化。
- **GUI 自定义快捷键与分级冲突检测**：在「设置 → 快捷键」（默认折叠摘要，支持一键展开）中支持对全局、终端、仪表盘及文件编辑/预览共 18 项动作进行按键录制、清空禁用、单项重置与全部恢复默认；内置三级冲突检测（系统/原生菜单保留键硬阻止、应用内冲突支持「替换并清空」或「互换」、终端 Shell `Ctrl+` 控制键预警），界面各处快捷键提示实时联动更新。（*注：统一单键模型后，macOS 终端搜索导航默认仅保留 `⌘G` / `⌘⇧G`，移除默认 `F3` / `Shift+F3`，可在设置中自行改绑。*）
- **「服务器资源」独立设置分组与 Top 1–6 配置**：后端将远端高占用进程采集与解析上限从 `3` 条放宽至 `6` 条（TUI 详情视图保持 `3` 条排版不变）；设置页新增独立「服务器资源」分组，支持配置「默认展开资源详情」开关及 `1–6` 档位高占用进程展示数量（默认 `3`）。

### 🚀 优化

- **全局流体药丸动效与分组导航视觉统一**：引入通用 `FluidPillTrack` 流体滑块，统一升级侧边栏、分组导航、滚轮选择器及设置页分段控件的弹性切换动效；将分组导航中的「全部主机」与自定义分组收拢到同一轨道与样式体系，切换时药丸无缝连续滑移，消除视觉割裂感。
- **服务器资源负载展示强化**：将资源卡片中的系统平均负载独立成行，以带 `1m` / `5m` / `15m` 周期标签的微胶囊突出展示过去 1 分钟、5 分钟、15 分钟平均负载，并补充完整悬停说明。

### 🐛 修复

- **修复 SFTP 停靠壳层阴影样式不一致**：将 `SftpView` 停靠容器阴影统一替换为语义 token `var(--shadow-soft)`，保持明暗主题视觉一致。
- **修复弹层与终端快捷键拦截边界隐患**：统一收拢弹窗/命令面板的键盘占用守卫（`isKeyboardFree`），确保自定义全局快捷键在终端聚焦时不被 xterm 吞掉，同时移除文件编辑/预览弹层内多余的 `stopPropagation`，避免阻断全局快捷键正常冒泡。
- **修复终端含中文字符时编辑/退格光标错位**：调整 SSH PTY locale 转发策略（`pty.rs`），当本地无 `LANG`/`LC_*`（如 macOS 桌面启动）时不再强行注入远端可能缺失的 `LC_CTYPE=C.UTF-8` 覆盖远端默认 UTF-8，解决中文命令左移或退格后光标错位与残留字符问题。

---

## 1.0.2 — 2026-12-25

对比 `v1.0.1`（2026-12-23）与当前版本，本次更新主要围绕 **SSH 跳板机配置与历史记忆、SFTP 侧边栏交互与传输稳定性以及界面细节修复** 展开。

### ✨ 新增

- **SSH 跳板机（ProxyJump）配置与历史记忆**：支持在 GUI 和 TUI 主机表单中直接配置跳板机（选择已有主机、手动输入 `user@host:port` 或逗号分隔多跳），保存前通过 `resolve_chain` 校验语法、自引用与环路，并在 `~/.config/myssh/jump_history.toml` 共享最近使用的 20 条记录；测试连接支持跳板机交互式密码认证。

### 🚀 优化

- **SFTP 侧边栏「原位展开」动效与贴边微拉手**：取消悬浮圆钮，改为右边缘贴边微拉手 + 分割线悬停药丸 + 顶栏轻量开关；展开/收缩改为原位连续过渡与内容错峰淡入，保留目录滚动位置并支持 `Esc` 收起。
- **SFTP 传输稳定性优化**：SSH 通道流控窗口调大至 `8 MiB`，大文件慢通道（`< 5 MiB/s`）自动淘汰，辅助通道失败短重试，长连接切换独立新连接阈值调整为 10 分钟并增加免交互认证失败熔断。

### 🐛 修复

- **修复更新提示弹窗位置偏左**：将更新横幅移入主内容区底部水平居中，不再受左侧栏宽度偏移影响。
- **修复切回「终端」总是跳回第一个标签页**：引入 MRU 最近访问会话记忆，从 Dashboard 等页面切回「终端」时准确恢复上次激活的终端标签页。
- **修复编辑主机时无法清空跳板机**：移除编辑保存时自动回填旧 `proxy_jump` 的兜底逻辑，清空即可切回直连。

---

## 1.0.1 — 2026-12-23

对比 `v1.0.0`（2026-12-21）与当前版本，本次更新主要围绕 **主机批量导入、SFTP 下载与传输体验、界面交互细节以及终端内存优化** 展开。

### ✨ 新增

- **主机批量导入（Xshell / OpenSSH Config）**：在主机总览「添加主机」旁新增「导入」入口，支持「自动识别（默认）」、「Xshell」与「OpenSSH Config」三种来源；支持导入 `.xts` 导出包、`.xsh` 会话文件、包含 `.xsh` 的文件夹以及标准 OpenSSH `config` 文件，支持文件选择与拖放两种方式。
- **两步式导入预览与安全冲突处理**：导入前先展示识别来源、预计导入数、新建分组数及告警/跳过详情，支持按行勾选；同名冲突默认「跳过冲突」（绝不覆盖已有连接、监控与隧道配置），也可切换为「自动重命名」保留双方；多层目录自动映射为扁平分组（如 `生产 / 华东`），且不创建空分组。
- **导入隐私保护与格式容错**：Xshell 加密密码仅记录告警而不落盘明文，自动跳过非 SSH 协议及通配符/模板条目；OpenSSH Config 导入完整保留 `IdentityFile`、`ProxyJump`、`LocalForward` 与 `ForwardAgent`，并对本机缺失的私钥路径给出提示。
- **SFTP 默认下载目录设置**：在「设置 → 文件浏览」中新增「默认下载目录」（默认跟随系统下载目录，如 macOS `~/Downloads`、Windows `%USERPROFILE%\Downloads`，支持自定义与一键恢复默认）及「下载时直接保存到默认目录」开关（默认开启）；右键或预览下载时直接保存到该目录并保留本地覆盖校验，关闭开关后改为弹出目录选择器并默认定位到该目录，目录失效时自动回退重新选择。

### 🚀 优化

- **SFTP 长连接大文件传输性能**：当主 SFTP 会话存活超过 30 分钟后，对 ≥ `1 MiB` 的大文件传输自动建立全新独立的辅助传输通道并在空闲后释放，缓解长时间运行或系统休眠后的传输速率退化；大文件传输速率低于 `5 MiB/s` 时记录诊断日志便于排查。
- **GUI 终端内存分配优化**：GUI 终端会话不再在后端预分配仅 TUI 使用的 `vt100` 屏幕网格与 1000 行回滚缓冲，按需创建以降低多标签页 / 多分屏场景下的后端内存占用与初始化开销。
- **侧边栏收缩 / 展开过渡动画**：保持原有展开态与收缩态布局不变，升级为轻弹性跟手过渡曲线，包含双箭头错峰 180° 翻转形变、导航图标沿水平轨道平滑滑移以及文字先退后进错峰淡入，并兼容系统减少动态效果设置。
- **输出高亮设置交互与示例日志**：关闭「输出高亮」总开关时平滑折叠收起下方内置规则、自定义规则与预览区域（保留原有规则配置，重新开启时完整恢复）；替换预览示例为通用标准日志，清晰覆盖全部 8 类内置高亮规则。
- **设置页开关微动效**：为设置项开关引入弹性胶囊拉伸过渡动画，提升切换手感与视觉反馈。

### 🐛 修复

- **修复 SFTP 上传时文件已重命名仍误弹「是否覆盖」提示的问题**：上传前改为通过独立浏览通道实时核对远端路径是否存在（不阻塞当前传输队列），若远端文件已在终端或外部被重命名/删除则不再误报并自动同步刷新列表；同时在 SFTP 面板内重命名完成后立即乐观更新前端目录缓存，消除刷新延迟导致的覆盖误判。
- **对齐单元测试断言**：更新 SFTP 与终端搜索相关单元测试，与 `v1.0.0` 实际行为保持一致。

---

## 1.0.0 — 2026-12-21

对比 `v0.9.0`（2026-12-17）与当前版本，本次更新主要围绕 **多终端同步输入、终端内容搜索、SFTP 安全传输与编辑、目录联动以及交互体验** 展开。

### ✨ 新增

- **多终端同步输入**：支持自由选择参与同步的终端（快捷键 `⌘⇧Y` / `Ctrl+Shift+Y`），在标签栏、窗格头部与状态栏统一展示同步数量和状态，并支持一键暂停、恢复与退出同步。
- **同步安全防护**：遇到密码/验证码等敏感提示或进入全屏程序时自动暂停同步；执行高风险命令、多行粘贴或未确认命令行时弹出二次确认，支持仅发送到当前终端或全部同步终端。
- **分屏同步限制设置**：新增「仅在分屏状态下支持同步输入」设置项（默认开启），非分屏时顶部同步入口置灰禁用；关闭此限制需经高危二次确认，避免误向后台标签页发送输入。
- **终端内容搜索**：支持独立搜索框与匹配高亮（含全屏备用屏幕高亮），通过后台异步检索避免卡顿，分屏终端支持各自独立搜索。
- **SFTP 安全覆盖与断点续传**：上传文件先写入 `.filepart` 临时文件，校验大小后原子替换目标文件，防止网络中断导致原文件丢失；中断后保留临时文件并在续传前校验首尾数据指纹。
- **在线编辑冲突检测**：打开文件时记录版本指纹（大小、修改时间与内容摘要），保存前检测是否被外部修改，发生冲突时提示重新加载或强制覆盖。
- **单任务传输控制与速度显示**：传输列表支持针对单个任务暂停、继续和取消，新增「已取消」独立筛选与统计，并展示实时传输速度、预计剩余时间（ETA）、一键复制目标路径、跳转远程目录及在系统文件管理器中定位已下载文件。
- **终端与 SFTP 目录联动**：新增「终端与 SFTP 目录联动」开关（默认关闭），在 SFTP 面板展开时自动跟随终端目录切换，重新展开时自动追平最新目录。
- **SFTP 浏览与查找增强**：路径栏支持可点击面包屑导航、一键复制路径与手动编辑；文件列表支持按名称、大小、修改时间排序；双击文本文件直接在线编辑，双击二进制文件展示信息与下载入口；文件预览与在线编辑器支持 `⌘F` / `Ctrl+F` 页内搜索高亮跳转。
- **终端历史滚动行数设置**：支持自定义终端 scrollback 行数（500 – 100,000，默认 5,000），修改后立即生效；采用与分屏上限一致的三列横向滚轮（默认展示 `3k | 5k | 10k`），滑至最后「自定义」可展开数字输入框。
- **统一高危操作确认弹窗**：采用浅红警示头部、红色三角图标、强制勾选风险确认与红色「仍要继续」按钮，已应用于「复制密码」和「关闭分屏同步限制」场景。
- **窄窗口单视图切换**：窗口较窄时终端与停靠 SFTP 自动切换为分段单视图模式，并记忆侧边栏的展开状态与宽度。

### 🚀 优化

- **SFTP 文件预览能力**：预览读取上限由 `4 KiB` 提升至 `512 KiB`，支持分块读取并按 UTF-8 字符边界安全截断，避免中文等字符乱码。
- **SFTP 通道资源管理**：辅助传输与保存通道支持按需复用，空闲 60 秒后自动释放，更好地兼容低 `MaxSessions` 限制的服务器。
- **资源监控面板布局**：将 SFTP 顶部主机资源监控整合为统一卡片，支持折叠摘要，并补充高占用进程及系统详情展示。
- **终端搜索与补全体验**：搜索输入防抖期间显示搜索中状态，避免闪烁「无结果」；隐藏标签页自动释放搜索缓存与后台资源；历史建议未选中时按 `Tab` 直接交由远端 Shell 执行原生补全。
- **设置项滚轮样式**：统一滚轮选项防折行与长文案字号适配，保证「自定义」在单列内完整显示。

### 🐛 修复

- **修复同步输入「等待密码」后无法恢复的问题**：解除敏感态不再强依赖含绝对路径的提示符，补齐 Shell 集成标记与回车/`Ctrl+C` 后的状态清理，修复同步状态机敏感集合粘滞问题，并支持在弹窗中单独移出受限成员。
- **修复高危确认弹窗头部及装饰波纹显示为黑块的问题**：改用标准 `color-mix` 与透明度样式，兼容浅色和深色主题。
- **修复终端快速退出时快捷键失效的问题**：将键盘事件监听提前挂载，确保连接失败退出后仍支持搜索、复制及 `Esc` / `Enter` 关闭标签。
- **修复终端断开后仍残留在同步组的问题**：会话断开时立即移出同步组，即使保留输出未关闭标签页也不会阻塞其他终端。
- **修复取消单个传输任务会清空排队任务的问题**：改为按任务 ID 精确取消，不影响队列中其他等待任务。
- **修复窄窗口与停靠侧边栏下的点击遮挡问题**：修正面板聚焦状态与事件拦截条件，避免覆盖层拦截终端输入。

---

## 0.9.0 — 2026-12-17

### 新增

- **SFTP 传输通道复用**。同一会话内连续上传、下载大文件时，可共用一个并发传输通道，减少重复建立通道的开销。
- **传输诊断日志**。日志记录通道建立时的读写分块大小、上传和下载并发数，以及通道打开超时或回退到串行传输的原因。

### 优化

- **文件操作**。单击目录仍会进入目录，单击普通文件不再弹出预览。右键点击本地或远程文件，可选择「在线预览」，支持编辑的文件还可选择「在线编辑」。
- **在线编辑器**。行号、语法高亮和输入内容在同一区域滚动。长行可横向滚动，行号固定在左侧。
- **右键菜单与弹窗**。会话栏和文件列表保留专用菜单，输入框和预览中选中的文本仍可使用系统菜单。其他区域不再弹出浏览器默认菜单。通用弹窗改为在窗口中央显示。

### 修复

- 修复历史命令提示抢占 `Tab` 键的问题。直接按 `Tab` 可使用远程 Shell 的文件和目录补全，用方向键选中历史命令后再按 `Tab` 才会填入该命令。
- 修复含 CRLF 或 CR 换行符的文件在语法高亮时可能多出空行的问题，改善空文件和末尾带换行的文件在编辑时的光标与行号对齐。
- 减少连续传输触发服务器 `MaxSessions` 限制的情况。并发传输失败或取消后丢弃异常通道，后续任务按需重新建立通道。
- 更新 Homebrew Cask 中 v0.8.0 的版本号及 Apple Silicon 和 Intel 安装包的 SHA-256 校验值。

---

## 0.8.0 — 2026-12-15

### 新增

- **主机密钥核验与重连**。终端、SFTP 和仪表盘可查看新旧 SHA256 指纹。请先通过服务器控制台或管理员核实新指纹，再手动确认或粘贴指纹比对。确认后可点击「更新密钥并重连」。多级跳板连接会标明发生变更的那一跳。
- **主机密钥备份**。替换 `known_hosts` 中的密钥前自动备份原文件。支持哈希主机名，保留其他主机的记录和注释。
- **SFTP 传输历史**。点击状态栏「传输」查看当前会话最近 200 条上传和下载记录，包括文件名、时间、大小、耗时、进度和结果。可按状态筛选、查看错误原因、取消传输、重试失败或已取消的任务，以及清空成功记录。
- **大文件并发上传**。可在 `config.toml` 的 `[sftp]` 下分别设置 `upload_chunk_kib` 和 `upload_concurrency`，默认分块 128 KiB、并发数 16。SFTP 连接失败后也可在原页面重试。

### 优化

- 更新密钥后只重连受影响的失败会话，保留标签顺序、分屏布局、会话编号和仍在线的配对连接。后台监控只在主机卡片提示，核验后单独刷新相关主机。主播模式隐藏地址、记录路径和完整指纹。
- SFTP 上传会根据服务器限制调整分块大小，无法打开独立传输通道时回退到原通道。传输进度移至状态栏面板，合并高频刷新，为文件列表留出更多空间。
- SSH 监控会先检测远程 Shell 的能力。对不支持标准命令或连续两次采集超时、返回空数据的设备，只检测连通性和延迟。
- 可拖动会话栏和停靠式 SFTP 顶栏的空白区域移动窗口，双击切换最大化。调整各尺寸应用图标的比例和居中位置，改善 macOS Dock 显示效果。

### 修复

- 修复高速传输时进度滞后、上一任务的进度误记到下一任务，以及退出时把已完成任务计为传输中的问题。防止重复点击上传打开多个文件选择窗口。
- 修复 SSH 连接快速失败时错误信息丢失或被后续事件覆盖的问题。终端和 SFTP 同时发现同一次密钥变更时只提示一次。
- 加强密钥更新检查，阻止替换已撤销或无法唯一确定的记录。确认过期、目标记录或跳板路径发生变化时，需要重新核验。
- SSH 命令超时后主动关闭通道，减少远程设备上的进程残留。
- 修正 Homebrew Cask 中 v0.7.0 的版本号及两种 macOS 安装包的 SHA-256 校验值。

---

## 0.7.0 — 2026-12-12

### 新增

- 终端默认高亮纯文本日志，内置规则覆盖日志级别、时间戳、IP、Java 堆栈等 8 类内容。可逐类开关，也可添加自定义正则、实时预览并以 JSON 导入或导出规则。
- 主机卡片和终端状态栏显示监控延迟。SSH 复用已有连接测量，覆盖跳板机链路。端口检测显示 TCP 握手耗时。
- 新增 26 个中英文只读命令模板，涵盖系统、服务、日志、网络和容器。模板可直接运行或复制为个人片段。容器滚动日志最多为 5 台主机分别打开终端，默认从最近 500 行开始。
- SFTP 支持在线编辑不超过 1 MiB 的本地和远程 UTF-8 文本，提供语法高亮、行号和保存快捷键。

### 优化

- 仪表盘顶部汇总当前分组的主机状态，搜索框常驻。主机卡片可复制连接地址并直接编辑分组和标签。隐藏主机入口可在设置中关闭，已有隐藏记录继续生效。
- 终端新增窗格顶栏和蓝色焦点边框，支持按快捷键切换分屏。多会话编号在重连时保留。侧栏显示已连接终端数，状态栏跟随焦点窗格。会话菜单可在确认后复制已保存的密码。
- 命令片段支持搜索、多选、按分组批选和运行时动态匹配标签。长输出可自动滚到底部并复制。会话栏「快捷指令」支持搜索、填写参数、预览和复制，选中后填入焦点终端，由用户按回车执行。
- 侧栏、连接进度、更新提示等跟随界面语言。中英文 README 同步更新截图和 SFTP 演示动图。

### 修复

- 远程文件单项和批量删除增加二次确认，默认聚焦「取消」。修复停靠 SFTP 的菜单点击和弹窗层级。
- SFTP 编辑保存时先写入同目录临时文件，再原子替换。远程保存需服务器支持 `posix-rename@openssh.com`。预览结果按文件路径和来源匹配，避免编辑了错误一侧的同名文件。
- 修复仪表盘操作失败时的报错显示，并同步受界面和流程调整影响的端到端测试。
- 重新生成各尺寸图标，消除 macOS Dock 图标的底部白边。

---

## 0.6.0 — 2026-12-08

### 新增

- **桌面终端支持 WebGL 渲染**。WebGL 不可用或上下文丢失时，回退到 xterm 的默认渲染器。

### 优化

- **重做桌面终端的输入输出链路**。终端改用仅监听本机的二进制 WebSocket。大量输出按会话合批，少量回显直接交给 xterm，减少高频日志刷屏时的前后端开销。
- **仪表盘刷新间隔改为横向滚轮**。与最大分屏数共用组件，支持方向键操作和读屏标签。

### 修复

- **持续刷日志时，Enter 和 Ctrl+C 仍能送达 SSH 服务端**。SSH 读写分离后，即使输出队列已满，输入也能继续发送。回归测试同时确认了日志和后续提示符完整、顺序正确。
- **修复自动登录提示处理中文等多字节字符时可能崩溃的问题**。截断提示缓冲区时，现在会对齐 UTF-8 字符边界。
- 去掉 macOS Dock 图标底边的灰蓝色阴影，更新 Apple Silicon 和 Intel 安装包。
- 更新 Homebrew Cask 及 Apple Silicon 和 Intel macOS 安装包的 SHA-256 校验值。

---

## 0.5.0 — 2026-12-04

### 新增

- SSH 连接进度状态，包含连接、认证、打开通道、Ready、失败和取消。
- 连接日志、取消连接、失败重试和密码输入界面。
- 分屏系统，支持横向/纵向分屏、拖动调整、分屏目标选择、面板级关闭和标签右键菜单。
- 全屏模式、标题栏双击最大化、标签栏横向滚动和自适应紧凑布局。
- SFTP 语法高亮、文件类型图标与颜色、隐藏文件开关。
- 系统选项增加分屏数量设置，可以自定义控制分屏数量。
- Tauri 新增窗口最大化权限。

### 修复

- 修复 SSH 连接进度事件早于会话映射时丢失的问题。
- 修复取消连接后 PTY、路由和会话状态未清理的问题。
- 修复连接失败原因无法稳定传递到前端的问题。
- 修复终端空白区域点击后无法继续输入的问题。
- 修复 SFTP 侧栏覆盖终端导致点击失效的问题。
- 修复关闭标签、关闭分屏、批量关闭和重连后的 Dashboard 跳转问题。
- 修复新连接在标签栏中不可见、标签滚动区域无法拖动的问题。
- 修复连接阶段状态更新引起的前端响应式死循环。
- 修复连接未 Ready 时终端内容和 SFTP 实际内容提前暴露的问题。

### 改进

- 将 `TerminalView` 的前端初始化状态改名为 `frontendReady`，与 SSH 的 `Ready` 状态分开。
- 使用 `terminalExposed` 控制真正终端内容和 SFTP 内容的可见性。
- 连接阶段增加最短展示时间和 Ready 延迟，避免状态快速闪过。
- 分屏增加最小尺寸限制和可配置上限。
- 标签栏默认显示主机 IP，支持紧凑模式、滚轮横向滚动和自动露出当前标签。
- 退出、密码、密钥和 SFTP 对话框接入中英文切换。
- 增加 IPC、导航、分屏、SFTP、终端和端到端测试。

---

## 0.4.0 — 2026-11-30

### 新增

- SSH 连接先探测服务端支持的认证方式，再动态选择密钥、Agent、密码和键盘交互认证顺序。
- 网络设备支持 SSH 登录后的二次 `Username`、`Password` 提示自动填充。
- 新增终端首页，提供本地终端、Shell、远程和串口会话入口布局。
- 新增 English / 简体中文界面切换，并持久化语言设置。
- SFTP 增加“不支持”状态，可识别仅提供 SSH Shell 的设备。
- Dashboard 主机卡片显示所属分组。
- GUI 增加滚动日志文件、日志清理和敏感信息过滤。
- About 菜单增加应用图标。

### 修复

- 修复部分交换机认证失败，支持密码认证需要重新建立连接的设备。
- 修复带已保存密码的连接测试重复弹出密码输入的问题。
- 修复主机别名为空时无法保存，默认使用主机地址作为名称。
- 修复密码首尾空格在主机表单中被错误裁剪的问题。
- 修复编辑主机时，异步加载的密码尚未完成就开始连接测试的问题。
- 修复 SFTP 子系统失败时提示不明确的问题。
- 修复 SFTP 连接成功事件早于前端状态初始化导致状态显示错误的问题。
- 修复关闭终端或 SFTP 后配对关系残留的问题。
- 修复日志目录创建后误判配置目录迁移的问题。
- 修复 Homebrew Cask 的 macOS 安装包校验值。

### 改进

- 仅在服务端明确提供 `ssh-dss` 时，兼容仅支持 DSA 主机密钥的老设备。
- SSH 日志增加服务端版本、主机密钥算法、指纹、认证来源和失败原因，避免记录密码内容。
- SFTP 和 SSH 连接失败日志提升为警告级别，便于排查设备问题。
- 调整终端入口、会话栏和配对 SFTP 面板的显示逻辑。
- 终端连接期间增加连接中提示，收到首段输出后再标记为已连接。
- 设置页支持语言文案切换，语言设置可从本地存储和 Tauri 配置恢复。
- 增加认证、终端自动登录、配置迁移、主机表单和终端首页相关测试。

---

## 0.3.0 — 2026-11-25

### 新增功能

- 增加 Homebrew Cask 安装支持。
- 增加主机分组，支持自定义名称、图标和颜色。
- Dashboard 增加分组导航和主机筛选。
- 分组主机数量统计排除隐藏主机。
- 增加终端历史命令提示。
- 支持使用方向键选择历史命令。
- 支持按 Enter 补全，再次按 Enter 执行。
- 优化 SFTP 大文件下载，增加分块读取和并发下载配置。
- 增加 SFTP 下载取消、超时和传输状态处理。

### 修复

- 修复连接测试成功后残留 `T` 字符。
- 修复已保存主机名称无法编辑。
- 修复克隆主机名称无法编辑。
- 修复主机改名后连接配置丢失。
- 主机改名后保留密码、密钥、ProxyJump、分组、端口转发和监控配置。
- 修复 SSH 配置导入主机编辑后的连接参数保留问题。
- 改进 SFTP 连接超时、后台任务退出、传输取消和部分文件清理。

### 优化

- 更新 README、安装脚本、CI、Release、man page 和 Homebrew 配置。
- 统一 macOS、Linux、Windows 发布文件命名。
- 优化 Dashboard、主机编辑、终端和 SFTP 交互。
- 增加主机分组、终端和 SFTP 端到端测试。
- SFTP 大文件下载耗时约减少 63%，下载速度约提升 170%。

---

## 0.2.0 — 2026-11-18

### 新功能

- 新增主机克隆，保留连接信息、认证配置和标签；副本命名为 `原名称-Copy`，同名时会提示错误。
- 新增复制主机密码功能，确认后将已保存的密码写入系统剪贴板。
- 新增终端历史命令提示，按主机连接信息分别保存，支持前缀和包含匹配，以及方向键选择、Tab 或回车补全。
- 文件管理器支持直接编辑本地和远程目录路径，输入后按回车跳转。
- 上传区域支持点击选择文件或文件夹，也支持拖放上传。
- 远程文件和文件夹下载时，可通过右键菜单选择本地保存目录。
- 远程文件列表空白处新增右键菜单，可在空目录中创建文件夹。
- 终端旁的文件管理器新增服务器资源信息，展示 CPU、内存、磁盘、运行时间和系统信息。
- 终端与文件管理器之间的分隔线支持拖动和键盘调整宽度。

### 改进

- 调整主机卡片布局，突出连接状态、地址、运行时间、系统信息和快速连接入口；文件管理、隧道、密钥及编辑等操作集中到菜单中。
- CPU、内存和磁盘信息调整到终端旁的文件管理器中展示；支持通过拖动主机名称调整卡片顺序。
- 编辑主机时自动回填已保存的登录密码，密码仍以遮罩形式显示。
- 下载到指定目录前检查同名文件，存在冲突时提示确认覆盖。
- 文件管理器的列显示随面板宽度调整，并改进右键菜单、上传菜单和分隔线的键盘操作。
- 更新 README 中的功能说明及 GUI、终端、TUI 截图。

### 修复

- 调整远程目录读取失败时的错误显示位置，保留上一次成功加载的列表，并在重新加载时清除旧提示。
- 避免目录切换或异步加载完成后，路径编辑框继续显示过期路径。
- 避免取消下载目录选择、读取目标目录失败或切换标签后继续启动过期下载任务。
- 避免编辑主机时，异步加载的已保存密码覆盖用户正在输入的内容。

终端历史命令保存在本机；直接写在命令中的密码或令牌也可能被记录。

---

## 0.1.0 — 2026-11-13

首个独立 MySSH 开发版本，包含品牌、GUI、前端交互和发布链路的基础整理。

---

## 1.1.5 — 2026-10-09

### Features
- **Settings shows the installed version.** On Windows and Linux the desktop app showed its version nowhere. Settings now ends with it, and it can be copied into a bug report.
- **Group and arrange hosts on the dashboard.** With many hosts the dashboard was one long grid in config order. Both apps now group it with `g`: each host goes under its first tag, untagged hosts last. In the desktop app, View options also sorts the cards by name or status, sections fold from their header, and a card's handle drags it, or moves it with the arrow keys, into an order of your own that is kept across restarts.
- **Drag files and folders between the SFTP panes, or onto the remote pane from your file manager.** In the desktop app, dragging a row to the other pane uploads or downloads it into the folder row it is dropped on, or else into the folder on show, and dragging a ticked row takes every ticked row along. Files and folders dropped from Explorer, Finder or a Linux file manager onto the remote pane upload to it. Escape cancels a drag.
- **Both apps transfer whole folders.** Upload and Download in the desktop app, and copy and paste in the terminal app, take a folder with everything in it, merge it into a folder of the same name and replace files that clash, and the desktop app asks first when the folder on show already has those names. Files and folders keep their permission bits, so scripts stay executable, and a copy stays writable for you so the next transfer can replace it; symbolic links and special files are skipped, and the transfer ends by saying how many items were skipped or failed and why the first one was. Cancel in the desktop app's progress strip, closing its tab, or Esc in the terminal app stops a transfer and removes the file it was part way through.
- **The file panes show when each file was last changed.** The desktop app's panes gain a Modified column, with the full date and time on hover, once the window is wide enough. The terminal app's file manager shows the time at the end of each row when its panel is wide enough.
- **Streamer mode shows when it is on and switches from anywhere.** In the desktop app it could only be switched in Settings, and nothing on screen said it was on. While it is on, an eye in the status bar says so. `⌘⇧S` on macOS or `Ctrl+Shift+S` elsewhere and "Toggle streamer mode" in the command palette switch it from any screen, a terminal included.

### Bug Fixes
- **Security: a server that offers a host key of another type than the one saved for it is refused.** OmnySSH compared the offered key only with saved keys of the same type. A host saved with its Ed25519 key that suddenly offered only an RSA or ECDSA key was therefore taken for a new host: the key was saved and the login went ahead, password included, and the dashboard did this in the background without anyone connecting. Someone intercepting the connection could get past the saved key this way. Like `ssh`, OmnySSH now refuses any key that matches none of those saved for the host, whatever its type, and says which type is saved. A server that really dropped the type of key it was saved with needs its old key removed once, as `ssh` also asks.
- **Security: the terminal app no longer lets server-supplied names control your terminal.** A file or process name with escape sequences went to the terminal as is, so anyone who can create a file in a folder you browse could retitle the terminal, recolour text or clear the screen. Control characters in anything the app draws now show as �, tabs as spaces, and a file keeps its exact name for transfers.
- **A changed host key names its type and, on Windows, whose list held the old one.** OmnySSH 1.1.3 and earlier kept host keys in `%USERPROFILE%\ssh\known_hosts`, a list that PuTTY and OpenSSH never read. When a server was reinstalled, or a new one took over its address, OmnySSH refused it while PuTTY and PowerShell's `ssh` connected, and nothing said why they disagree. A refusal from that file now says it is the list OmnySSH kept up to 1.1.3. Every refusal also names the type of the key the server offered, ED25519, ECDSA or RSA, and the command that prints that key's fingerprint on the server: a server has one key of each type, and comparing the wrong one shows a mismatch that is not there.
- **Servers from the RHEL/CentOS 6 era connect.** OpenSSH before 5.7 failed with "no common key exchange method". Its only key exchange without SHA-1 is diffie-hellman-group-exchange-sha256, which OmnySSH did not offer. Its only host keys are ssh-rsa and ssh-dss, and it predates the rsa-sha2 signatures, so an RSA key could not log in either. OmnySSH now offers diffie-hellman-group-exchange-sha256 and the ssh-rsa host key after every other method, so a server that supports anything newer negotiates exactly as before. An RSA key signs with SHA-1 only for a server that accepts nothing else: one that lists only ssh-rsa as the signatures it takes, or whose version, OpenSSH before 7.2 or Dropbear before 2020.79, predates that list, as PuTTY and `ssh` before 8.8 sign for it. SHA-1 key exchange, CBC ciphers and DSA keys are still left out.
- **FreeBSD hosts show CPU, RAM, load average and top processes.** A FreeBSD server's card showed only disk and uptime: its `top` rejects the options OmnySSH passed, it has neither `free` nor `/proc`, and its `ps` read the list of columns as a single column. CPU is now measured from the kernel's tick counters over one second, so each update of a FreeBSD host takes a second longer. RAM is read from the kernel's page counts, with free and inactive memory, the buffer cache and the ZFS ARC above its minimum counted as available, as htop counts them, so a server on ZFS does not look nearly full. The kernel's idle process, which `ps` charges with all idle time, is left out of the top processes. Where `/proc/loadavg` is missing, the load average now comes from `uptime`, which also fills it in for macOS hosts in the terminal app's host details. As on any system, an account whose login shell is csh or tcsh still shows no metrics.
- **Servers that take only NIST key exchange or aes128-gcm connect, such as Cisco RoomOS video devices.** A server whose key exchange methods include no curve25519 or Diffie-Hellman group 14/16, or whose only cipher is aes128-gcm, failed with "No common algorithm". OmnySSH now also offers ecdh-sha2-nistp256, -nistp384 and -nistp521 key exchange and the aes128-gcm@openssh.com cipher, which macOS's own `ssh` tries first. A host whose only host key is ECDSA P-384, as on a RoomOS device set to ECDSA, now connects the first time too; before, that key was only accepted once it was saved in `known_hosts`. The new key exchange methods and host key type come after the ones offered before, so a server that already worked keeps its key exchange and host key. This needed a newer release of the SSH library (russh 0.63), and building from source with `cargo install omnyssh` now needs Rust 1.89 or later.
- **A server with no algorithm in common says which kind is missing and what it offers.** The error read "No common algorithm", and a key exchange mismatch even "Unknown algorithm", without saying whether the key exchange, host key, cipher or MAC was the problem, so there was nothing to go on. It now reads, for example, "no common cipher; the server offers aes128-cbc". Servers that offer only methods OmnySSH leaves out on purpose, such as SHA-1 Diffie-Hellman or CBC ciphers, still do not connect.
- **macOS: a host on your local network that fails with "No route to host" says macOS may be blocking it.** macOS keeps an app away from devices on the local network until you allow it, and a blocked connection fails at once with "No route to host (os error 65)", while the router usually stays reachable because it is also your DNS server, so it looked like a fault on that one machine. The error now adds that macOS may be blocking the app and where to allow it: System Settings, Privacy & Security, Local Network, then reopen the app. The desktop app also now carries the explanation macOS shows when it asks for that permission. The terminal app needs the permission for the terminal it runs in; Apple's Terminal has it already.
- **A terminal the server closes right after login stays open and shows why.** A Synology NAS gives a shell only to administrators: any other account logs in, gets DSM's "Permission denied, please try again." and the session ends. `ssh` shows that message, but OmnySSH closed the tab the moment the session ended, so the terminal seemed to vanish right after the password while file sessions to the same NAS worked. In both apps, a terminal tab that showed anything now stays open when the remote side ends its session, including after `exit` or a dropped connection, with "[Connection closed. Press Enter to close this tab.]" under the last output. Enter or Esc closes it, and it takes no other input. A terminal that fails before showing anything still closes, with the reason in the status bar. The desktop app could also drop the last lines a session printed just before it ended; they now always arrive.
- **Settings keeps its bottom margin when scrolled to the end.** The last section sat flush against the bottom of the window.
- **A snippet with the same tag twice no longer empties the Snippets screen.** Tags typed as `db, db` in a snippet form, or written so into `snippets.toml`, left the desktop app's Snippets screen blank, so the snippet could not even be opened to fix it. The Run dialog broke the same way when two hosts share a name, as two `Host` blocks with one name in `~/.ssh/config` give. It now lists that name once, for the host a run goes to. The host picker and the command palette listed such a name twice, and either row opened the first host; they now list it once too.
- **Sizes in the terminal app's file manager stay in their column next to wide file names.** A name with Chinese, Japanese or Korean characters or emoji, which take two cells each, pushed its size past the panel's edge, so a 14-byte file read `1`. Names are now padded and cut by the cells they take.
- **Closing the host picker with Esc gives the keyboard back to the terminal.** In the desktop app, clicking SFTP or Terminal in the sidebar over an open terminal and then pressing Esc left the keyboard on the sidebar, so typing reached nothing until you clicked in the terminal. The command palette's sidebar button had the same problem, and so did clicking the terminal's own tab. A terminal that finishes connecting while the palette is open, or comes into view just as a passphrase prompt opens, no longer takes the keyboard from it.
- **Pasting a folder in the terminal app copies it instead of leaving an empty file.** The file manager handed a folder to the transfer as if it were a file, so the paste failed after creating an empty file of that name on the other side.
- **A paste or delete of more than 64 items in the terminal app handles them all.** They went to the SFTP queue at once, and whatever did not fit in its 64 places was dropped without a word while the app kept waiting for it. They now go one at a time.
- **The terminal app no longer crashes when a file grows while it is copied.** A log still being written to could end up larger than when its transfer started, which took the progress bar past 100% and brought the app down.
- **Key setup no longer reports success while the server still takes passwords.** Turning password login off needs sudo without a password prompt. Without it, as for an account whose sudo asks for a password, key setup stopped once the new key worked, yet the desktop app said "Key authentication configured", the card showed a key badge and the key button was gone, so there was no way to try again. The terminal app went further: it marked the host key-only and deleted the saved password. Both apps now say that key login works and password login is still on, and keep the saved password. The desktop app's card shows a "Password on" badge that runs the setup again, for when sudo allows it, and a shield for a host that takes keys only. After a full setup it also says that the server's SSH settings were changed, where their backup is, and that the saved password was removed.
- **The desktop app asks before setting up a key.** One click on the key icon generated a key, added it to the server and could turn password login off for every account on it. A dialog now says what will happen and names the key file, and nothing starts until you confirm. Cancel is focused, and Esc or a click outside cancels.
- **Key setup that fails after turning password login off says so.** When the last check failed, the desktop app said "Password authentication was not changed", although password login had been turned off, and even when turning it back on failed and left the server reachable only through the hosting provider's console. It now says when password login was turned back on, and when it may still be off, now or after the SSH service restarts: then it keeps the new key for the host, says how to check the server's setting and restore its backup, and offers a terminal to do it.
- **The desktop app asks before quitting while anything is still open.** Closing the window, `⌘Q`, the tray's Quit, and `⌘W` on macOS ended every terminal, transfer, tunnel and snippet run without a word. Closing or quitting now asks first and names what will be closed, with a "Don't ask again" box; Settings → Window turns the question back on. On macOS `⌘W` closes the active tab and `⌘⇧W` the window. Quitting from the Dock or by logging out still does not ask.
- **Streamer mode hides addresses in error messages and the host form too.** The cards showed made-up addresses, but the status bar printed real ones, for example for a changed host key or a tunnel that could not open, and so did the file panes, snippet results and key setup. Errors now show the same made-up addresses as the cards, and the host form hides its addresses until you click Reveal.

---

## 1.1.4 — 2026-09-28

### Bug Fixes
- **macOS: the app from the `.dmg` opens instead of being "damaged".** It carried only the signature the linker puts on the executable, which does not cover the rest of the app, so macOS called a downloaded copy damaged and offered no way to open it. The whole app is now signed, ad hoc, and macOS shows its usual warning for an app it cannot verify: open it once from System Settings, Privacy & Security, Open Anyway. The app is still not notarized. A copy installed with `install.sh` was never affected.
- **A changed host key says so, and names the file to fix.** When a server's key no longer matched the one saved for it, as after reinstalling a VM or when another machine takes over an address, the connection failed with "Unknown server key", which reads as the opposite of what happened and pointed nowhere. It now says the host key has changed, shows the new key's SHA256 fingerprint, names the `known_hosts` file holding the old one and gives the `ssh-keygen -R` command that removes it, to run once you have checked that fingerprint on the server itself. The text on the dashboard card can be selected, so the command can be copied. A `known_hosts` that OmnySSH cannot parse is named in the error too.
- **Windows: host keys are kept in `%USERPROFILE%\.ssh\known_hosts`, shared with OpenSSH.** OmnySSH kept its own list in `%USERPROFILE%\ssh\known_hosts`, without the dot, a folder nothing else uses and nobody thinks to look in, so a key you had already accepted in PowerShell's `ssh` meant nothing to it and a stale one could only be removed there. Keys are now checked against, and new ones saved to, the file Windows OpenSSH uses. Keys saved in the old file are still honoured and never quietly replaced.
- **Host keys are matched the way `ssh` matches them.** A `known_hosts` holding an old and a new line for the same host refused the connection over the old line; one matching line is now enough. When the file knows a host by one key type, OmnySSH asks the server for that type first, so a host saved with only its ECDSA key, as `ssh` before 8.5 and Windows 10's built-in client saved them, is checked against that key instead of being taken as a new one. Host names are matched regardless of case, since `ssh` writes them in lower case.
- **The local file pane can switch drives (Windows).** The desktop app's local pane started in your home folder and could climb no higher than the root of drive C:, so files on any other drive, mapped network drives included, could not be uploaded, and nothing could be downloaded to them. A drive selector next to Upload now lists every drive letter, and the local Refresh button picks up a drive plugged in since. In the terminal app, `d` in the file manager moves the local panel to the next drive. macOS and Linux have a single root and are unchanged.
- **Hosts with an `IdentityFile` log in with that key first, however many keys the SSH agent holds.** With an agent holding many keys, as password managers such as Bitwarden, 1Password and KeePassXC set up, OmnySSH offered them all in the agent's order whatever the host's `IdentityFile` said, and the server hung up after its `MaxAuthTries` (three to six attempts) before the right key came up, with "no key was accepted and no password is saved". Adding a key to the agent could take hosts offline that had worked the day before. The agent key matching the host's `IdentityFile` now goes first, as with `ssh`: the file itself when it names a `.pub`, else the `.pub` beside it, else the public half of the private key, which needs no passphrase. `IdentitiesOnly yes` in a host's block of `~/.ssh/config` limits the login to that key and leaves the default `~/.ssh/id_*` keys out, and it is read from there even for a host you have since edited in OmnySSH. A key the server has already turned down through the agent is not offered again from its file, except an RSA key, which some servers, such as older Dropbear, accept only the way the file offers it. The same change ends the passphrase prompt some of these hosts showed for a key the agent held all along. `IdentityAgent` is still not followed, and `IdentitiesOnly` under `Host *` or `Match` is not read.

---

## 1.1.3 — 2026-09-27

### Features
- **Forward local ports over SSH, like `ssh -L`.** A service that listens only on a server's loopback, or on a machine only that server can reach, such as a web admin panel or a database, can now be reached at a port on your own machine. Add forwards to a host in the host editor of the desktop app, or in the host form of the terminal app as `port:host:hostport` (the `ssh -L` notation), or let OmnySSH read the host's `LocalForward` lines from `~/.ssh/config`. The local port listens on this machine only unless you give it an address such as `0.0.0.0`, and the remote host is resolved by the server, so `localhost` is the server itself. One tunnel per host carries all of its ports, and tunnels on any number of hosts can run at once. Start and stop one from the dashboard card, or with `f` in the terminal app, and a host can be set to start its tunnel when OmnySSH opens. A dropped connection is redialled with a backoff while the local ports stay bound, so no other program takes them in the meantime. A tunnel that cannot log in yet, because its key is locked or no password is known, holds its ports until the key is unlocked or the password is typed in a terminal. A login the server rejects or a changed host key stops the tunnel instead. Hosts behind a `ProxyJump` bastion work the same way. Remote (`-R`) and SOCKS (`-D`) forwarding are not included.
- **OmnySSH asks for the login password when no key gets in.** A host without a working key and without a saved password (typically one imported from `~/.ssh/config`) failed with "SSH authentication failed" and offered no way in short of saving its password to disk. A terminal now asks the way `ssh` does, right in the tab (`user@host's password:`), and a file session asks in a dialog. Three tries, then the login fails; Ctrl+C or Cancel ends it. The password is kept in memory until you quit, never written to disk, and only once the server has accepted it; the dashboard, and any tunnel on that host, pick it up and connect on their own and never ask themselves. The first time OmnySSH meets a server, the prompt shows the host key it just recorded, so you can check it before typing. A saved password is still tried first, and a key whose passphrase is needed still comes before any password when the host names it as its identity file.
- **Copy from the desktop terminal with Ctrl+Shift+C.** On Windows and Linux there was no key that copied: Ctrl+C sent the shell an interrupt, as it must, and the only way to copy was the right-click menu. Ctrl+Shift+C now copies the selection, as in GNOME Terminal and Windows Terminal, and Ctrl+Shift+V keeps pasting. Ctrl+C and Ctrl+V still reach the shell as ^C and ^V, which vim and readline rely on. On macOS Cmd+C and Cmd+V already worked and are unchanged.
- **Forward your SSH agent to a host, like `ssh -A`.** A host can now lend its terminals your local SSH agent, so `sudo` through `pam_ssh_agent_auth`, `git` over SSH and hopping on to another server all work with the keys on your machine, and `SSH_AUTH_SOCK` is set on the remote side. It is off for every host until you turn it on with "Forward SSH agent" in the host form of both apps, or the host has `ForwardAgent yes` in `~/.ssh/config`. Only terminals get the agent, only on the host itself and not its `ProxyJump` bastions, and only while an agent is running here; the dashboard, file sessions and tunnels never do. Anyone with root on that server can use your keys while a terminal is open, so keep it to servers you trust. A server that opens an agent channel it was not offered is refused, as `ssh` does. A `ForwardAgent yes` under `Host *` or `Match`, or one pointing at another agent's socket, is not read, and `IdentityAgent` is not followed; a `ForwardAgent no` anywhere above a host keeps its agent home. Not available on Windows yet, where OmnySSH does not use the agent for logins either.
- **Minimize or close the desktop app to the system tray.** Closing the window quit the app, and with it every open terminal, file transfer and tunnel. Two settings under Window, one for minimizing and one for closing, now keep it running in the tray instead, and the tray icon brings the window back or quits. Both are off until you turn them on. On macOS the icon lives in the menu bar and minimizing stays with the Dock. Launching OmnySSH again while it runs now brings the running window forward rather than starting a second copy. On Linux the tray needs `libayatana-appindicator3` (the `.deb` and `.rpm` now depend on it, and the AppImage carries its own copy) and a panel that shows tray icons, which stock GNOME does not without the AppIndicator extension; where either is missing, the settings say so and the window keeps closing as before. Minimizing to the tray needs X11: Wayland never tells an app its window was minimized.

### Bug Fixes
- **Ctrl keys work in the desktop terminal on a non-Latin keyboard layout (Linux).** With a Russian, Ukrainian, Greek or other non-Latin layout active, Ctrl+C, Ctrl+D, Ctrl+Z and the other Ctrl chords sent nothing to the shell, and Ctrl+Shift+V did not paste, because the Linux webview reports no key code for those letters. The physical key now decides, as in GNOME Terminal. Windows, macOS and the terminal app were not affected.
- **Devices that only take the password by keyboard-interactive log in.** UniFi consoles such as the Dream Machine Pro, and other servers with `PasswordAuthentication no`, accept a password only through keyboard-interactive, which is what `ssh` and PuTTY fall back to without telling you. OmnySSH sent the saved password by the password method alone, so these hosts showed as offline with "SSH authentication failed". It now offers the password the other way too, and remembers which one a server takes, so a wrong password costs one failed login, not two. A server that asks for a one-time code instead of a password is told so rather than sent the password.
- **A silent or refusing SSH agent no longer leaves every host stuck on "connecting".** Every login asks the agent first, and nothing bounded that: an agent that accepts connections but never answers (as the launchd agent does on some macOS Tahoe setups), or one that turns a signature down (a declined 1Password or Secretive approval, a key added with `ssh-add -c`) held the login forever, password hosts included. The agent now gets five seconds to list its keys and a minute to sign, a refused signature moves on to the next method, and a signature you turned down is not asked for again by background reconnects.
- **The dashboard card says why a host is down.** A failed host showed a grey "offline" with the reason nowhere on screen. The card now shows it ("SSH connection failed: Connection refused", an authentication failure, a timeout), hidden in streamer mode like the tunnel's reason. The terminal app keeps the whole cause in the host's detail view, and a terminal that fails to open no longer replaces its reason with "SSH session closed.".
- **`omny -v` no longer writes login passwords to its log.** At debug level the SSH library dumps the first login request it sends, and when a password was the first thing tried, that dump carried it. Those dumps are now kept out of the log whatever `RUST_LOG` asks for.
- **Settings under a `Match` block in `~/.ssh/config` no longer land on the host above it.** OmnySSH does not evaluate `Match` conditions, but it read the lines under one as more settings of the `Host` entry just before it, so a `HostName`, `User`, `Port`, `IdentityFile` or `ProxyJump` meant only for that condition was applied to that host whether or not it matched. `Match` blocks are now skipped, the way wildcard `Host` blocks already were.
- **The Linux AppImage opens on current graphics drivers.** On distributions with a recent Mesa, such as Arch, CachyOS, Bazzite and Nobara, it aborted at launch with `Could not create default EGL display: EGL_BAD_PARAMETER` and never showed a window, and the software-rendering restart added in 1.1.2 ran into the same abort: the failure happens while the graphics driver is being loaded, before WebKit picks a renderer, so no WebKit setting can reach it. The cause was the bundle itself. It carried the build machine's own Wayland and X client libraries and put them ahead of yours on the library path, so your Mesa was loaded against a libwayland older than the one it is built against and a symbol it needs was missing. Those ten libraries are no longer packed into the AppImage; your system's copies are used, as they already were for libX11. The `.deb`, `.rpm`, macOS and Windows builds were never affected.
- **Keys with a passphrase work.** A host whose identity file is encrypted failed with a bare "authentication failed", because the key was always read without a passphrase. Both apps now ask for it, once per key, and keep it in memory until you quit. It is never written to disk. The dashboard and any tunnel waiting on that key reconnect as soon as it is unlocked; a terminal or file session that stopped on it has to be opened again. A wrong passphrase says so, a key changed on disk is asked for again, and hosts behind a `ProxyJump` bastion are asked the same way. Cancelling the prompt keeps it away until you open a terminal or file session that needs the key. The host's Password field stays the login password, not the key passphrase.

---

## 1.1.2 — 2026-08-22

### Features
- **Hosts imported from `~/.ssh/config` can be edited in the desktop app.** Imported hosts were shown read-only, so changing a port or a username for one meant deleting it from your SSH config and adding it again by hand — while the terminal app had allowed the edit all along. Editing one now saves your own copy, which OmnySSH uses from then on; `~/.ssh/config` is still never written to. The form says so before you save, since later changes you make to that file stop reaching the host once it has been adopted. The bastion and key path the app parsed are carried over even though the form cannot show them, so an adopted `ProxyJump` host keeps connecting through its jump server. Deleting is still offered for your own hosts only — there is nothing of an import to remove — and deleting a copy you adopted brings the imported version back, which the confirmation now tells you.
- **Watch a host by a port check instead of an SSH login.** Firewalls, switches and other appliances answer SSH but have no shell to read `top` or `free` from, so monitoring could only ever fail on them — and log in again every cycle to find that out. A host can now be set to **TCP port check**: OmnySSH opens a connection to the port and closes it, with no login and no commands. Its card shows reachable / unreachable in place of the metric tiles, rather than tiles for numbers nobody collected. Set it in the host form — `tcp` (the host's SSH port) or `tcp:PORT` in the terminal app, a dropdown in the desktop app. Existing hosts are untouched and stay on SSH monitoring. ICMP is not offered yet: unprivileged ping is unavailable on the Linux packaging most people use.

### Bug Fixes
- **The dropdowns in the desktop app look like the rest of the app.** The monitoring picker on the host form and the scope picker on the snippet form were plain `<select>` elements, which every platform draws itself: on macOS that is a light grey popup button with a double arrow, sitting on the dark form as a bright hole a good deal shorter than the fields around it, and no styling on the element had any effect on it. Windows and Linux drew their own versions of the same mismatch. Both now use one control that strips the platform chrome and matches the text fields exactly, in either theme. The list that opens is still the operating system's, so keyboard, screen readers and touch behave as they always did.
- **Nerd Font glyphs render instead of empty boxes.** The desktop terminal asked for a list of system monospace fonts, none of which carry the glyphs that prompts like starship and powerlevel10k, or `eza --icons`, draw from — so those came out as boxes even for people who had a Nerd Font installed. Common Nerd Font families are now named as fallbacks, behind the regular monospace ones so ordinary text keeps the same typeface and spacing. Snippet output and SFTP file previews get the same treatment, since both show text straight from the server. You still need a Nerd Font installed; the app does not ship one.
- **The desktop app reopens at the size and position you left it.** Every launch reset the window to 1100x720 wherever the system chose to put it, so a window sized to your screen — or moved to a second monitor — had to be set up again each time. Size and position now persist. Visibility deliberately does not: the window still starts hidden and appears once the interface has painted, so restoring geometry never brings back the blank frame at launch.
- **macOS: the window buttons no longer sit across the edge of a collapsed sidebar.** The red/amber/green cluster is positioned by the system against the window, not by the app's layout, and it is wider than the collapsed sidebar was — so the sidebar's edge fell on the green button and left it over the content area while the other two stayed on the sidebar. The collapsed sidebar is now wide enough to hold the whole cluster on macOS. Windows and Linux draw their own title bar and keep the narrower one.
- **Hosts split across `Include` files are imported.** A relative pattern — `Include conf.d/*.conf`, the form nearly every split-config guide prints — was looked for in whatever directory the app happened to be launched from, which for the desktop app started from Finder or the application menu is `/`. Nothing matched, so every host defined in `~/.ssh/conf.d` was missing and had to be added by hand. Those patterns now resolve against `~/.ssh`, the way `ssh` itself resolves them. Four things in the same code path were fixed alongside it: full glob patterns work (`?`, `[abc]`, a wildcard in a directory name, and more than one `*` in a file name), several pathnames on one `Include` line are all read instead of none, a quoted path keeps its spaces, and an `Include` written inside a `Host` block no longer swallows that host's remaining settings. An `Include` that matches nothing is written to the log rather than passing in silence.
- **CPU no longer reads ~91–100 % on an idle server whose system language isn't English.** Monitoring reads the idle percentage from `top` and shows the rest as used. On a server set to a language with a comma decimal separator, `top` prints `99,1 id`, and the parser split that line on commas — reading the idle value as `1` and reporting 99 % used on a machine doing nothing. The same servers could show RAM and Disk as N/A, because `free` and `df` translate the labels being looked for, and the process list could come back empty. The monitoring commands now run in a fixed locale, and the CPU parsers understand a decimal comma on their own for hosts where that cannot be set. Process names keep the server's own character set.
- **A host that answers SSH but not shell commands is no longer re-logged-in every 30 seconds.** Network appliances — firewalls, switches — authenticate fine but cannot run `top` or `free`, and a round of failed metric commands was treated as a dead connection. The retry delay was reset on every successful login, so it never grew past its first step: one login every 30 seconds, indefinitely, and as often as every 10 seconds in the desktop app, whose refresh timer also cut the retry delay short. The delay now escalates properly and is left alone by the refresh timer — the trade-off being that a manual refresh no longer cuts a retry delay short, so a host that has been unreachable for a while retries on its own schedule (at most five minutes). Separately, a device that ignores SSH keepalives was being disconnected after 30 seconds even while its commands still worked; connections are now held open, with liveness still bounded by the keepalive limit.
- **`ProxyJump` hosts now connect through their bastion.** A host with `ProxyJump` in `~/.ssh/config` was parsed but never routed: the terminal refused to open it, while metrics, SFTP, snippets and key setup quietly dialled the target address direct — which for an internal host meant every connection failed or, worse, landed somewhere else on that address. Every native SSH path now walks the jump chain the way `ssh -J` does, connecting and authenticating each bastion in turn and tunnelling the next hop over it.
  - The jump alias is resolved against your host list, so `ProxyJump public-proxy` picks up that entry's `HostName`, `User`, `Port` and `IdentityFile`. An alias that matches no entry is used as a literal hostname.
  - Multi-hop values (`ProxyJump first,second`), inline `user@host:port` overrides, IPv6 literals, bastions that are themselves behind a bastion, and the `ProxyJump none` opt-out all behave as OpenSSH does — including its precedence rule that only the first hop of a list contributes bastions of its own. Chains that loop, or run past ten hops, are reported instead of hanging.
  - A `ProxyJump` that cannot be resolved — a malformed hop, an unreadable host list, a cycle — fails the connection. It never falls back to dialling the target address, which is the very thing that made the old behaviour dangerous.
  - Each hop's host key is checked against `known_hosts` under its own name, and each hop authenticates with the usual agent → identity file → default keys → password order. Every hop, including the tunnel opened on a bastion, is bound by the same ten-second budget, so a firewalled target cannot leave a host stuck on "connecting".
  - A bastion you renamed after importing it is still found by the alias other entries name it with.
  - One-click SSH key setup works for hosts behind a bastion: its verification steps now get the time the longer connection needs, and running out of time after password authentication has been disabled rolls the server back instead of reporting a clean failure.
  - Editing an imported host in the TUI no longer drops its `ProxyJump`, nor the name it was imported under: the form has no field for either, so the saved copy used to lose the bastion, and a second edit lost the imported name — which brought the `~/.ssh/config` entry back as a duplicate card and left any other host's `ProxyJump` pointing at an alias nothing answered to. The GUI already preserved both.
- **Windows: the console-window fix from 1.1.1 actually reaches you this time.** The fix was in that release's source, but the Windows installer published under the `v1.1.1` tag was an artifact left over from an earlier build — so the `.exe` it installed was the 1.1.0 one, still linked as a console application, and none of 1.1.1's Windows fixes (the console window, the white launch flash, the `ssh-keygen` console) were in it. The release now discards anything a previous build left behind, publishes only the bundle it just produced for the version being released, and refuses to publish at all if the desktop binary is not linked as a GUI application or if any installer is missing.
- **The update banner links to the release instead of offering an install that cannot run.** Self-update has no endpoints configured yet, so the Install button reported "Self-update is not available yet" on every platform. It now opens the release page in your browser; Install returns when the desktop updater is wired up.
- **A Linux desktop build that opens to an empty window restarts itself once.** On some graphics setups WebKit cannot start its hardware renderer, so the app opened as an empty dark frame and stayed that way, with the error going to a terminal nobody launched it from. If the interface still has not loaded twelve seconds in, OmnySSH now restarts itself once with software rendering. This covers the `.deb` and `.rpm` as well as the `.AppImage`: the failure is WebKit meeting a particular graphics driver rather than anything the AppImage does, and `install.sh` now prefers the `.rpm` on the distributions where it is reported most, so leaving the native packages out would have moved the affected people onto the one build with no answer for it. A launch that loads normally is untouched, a launch you started with `WEBKIT_DISABLE_DMABUF_RENDERER` set yourself is left alone, and the restart can happen only once. macOS and Windows are unaffected.
- **Editing a host no longer drops every other host's monitoring session.** Putting the monitoring mode on the host form meant the terminal app had to restart its polling pool after an edit, since a running poller does not pick up a changed address, port or mode. It restarted the whole pool for any edit at all, so fixing a typo in one host's notes reconnected and re-authenticated every server on the dashboard. The pool is now restarted only when the edit moved something a connection is actually made from — the name, address, user, port, key, password or monitoring mode. Editing tags or notes leaves every session where it was.
- **macOS: `install.sh` no longer installs an older copy of the app.** The installer read the mount point out of `hdiutil`'s output by stopping at the first space. When a volume called OmnySSH was already mounted — because you had opened the `.dmg` in Finder first, or because an earlier run was interrupted — macOS mounts the new one as `OmnySSH 1`, and the truncated path pointed back at the one already there. The script then copied that older app into `/Applications` and reported success.
- **Linux: a `.deb` that could not be installed is no longer reported as installed.** `apt-get install -f` resolves an unsatisfiable dependency by removing the package `dpkg` has just unpacked, and exits successfully having done so — which the installer read as a working install and announced as one, leaving you with the message and nothing else. It now asks `dpkg` what is actually installed, and falls back to the AppImage when the package did not survive, the way the `.rpm` path already did.
- **Linux: installing the `.deb` removes the AppImage it replaces.** The `.rpm` path already did this and the `.deb` path did not. The package installs to `/usr/bin` under its own name while an AppImage from an earlier run sits in `/usr/local/bin`, which comes first on the default `PATH` — so `omnyssh` on the command line kept starting the old build, and the application menu carried two identical entries.
- **ARM64 Linux and Termux install the terminal app instead of nothing.** No desktop build exists for those targets, and `curl … | sh` — the command the README prints — installs the desktop app by default. It warned and exited without installing anything, although the terminal app ships for exactly those targets. It now installs that instead. A desktop build that does exist and fails to install still fails rather than quietly falling back.

### Packaging
- **A native `.rpm` for Fedora and other RPM distributions.** Releases now carry `OmnySSH-x86_64.rpm` alongside the `.AppImage` and `.deb`, and `install.sh` prefers it on `dnf`-based systems — it lands in your application menu and uninstalls with `dnf remove`, no FUSE involved. The package names the WebKitGTK 4.1, JavaScriptCore and GTK 3 libraries it links, so `dnf` resolves them from your own distribution instead of the app carrying a second copy. Distributions that ship no WebKitGTK 4.1 at all, such as RHEL 9 and its rebuilds, will refuse the package; `install.sh` then tries the AppImage there.
- **The Linux packages are named `omny-ssh`.** The bundler derives the package name from the product name, so the `.deb` and `.rpm` register as `omny-ssh` even though the files are called `OmnySSH-x86_64.deb` and `OmnySSH-x86_64.rpm`. Uninstall with `dnf remove omny-ssh` or `apt remove omny-ssh`.

---

## 1.1.1 — 2026-07-28

### Bug Fixes
- **Windows: the desktop app no longer opens a console window next to itself.** The GUI was linked as a console application, so Windows gave it a terminal and kept it on screen for the whole session. Release builds now link as a GUI binary. The same fix would have made one-click SSH key setup flash a console of its own while `ssh-keygen` runs, so that is suppressed too. macOS and Linux were never affected.
- **No more white flash when the desktop app launches.** The window used to appear before the webview had painted anything, so the first frame was blank white before the dark (or light) interface took over. The window is now created hidden and revealed once the page is up, with a fallback that shows it anyway if the interface is slow to load.

---

## 1.1.0 — 2026-07-24

### Features
- **OmnySSH Desktop — a new native GUI app.** A desktop application built on the same engine as the TUI, sharing your `hosts.toml` and `snippets.toml`. It bundles a live metrics dashboard, a multi-session terminal, an SFTP file manager, command snippets, host management, one-click SSH key setup, a command palette, and light/dark themes. Distributed as native installers (macOS `.dmg`, Linux `.AppImage`/`.deb`, Windows `.exe`). The TUI is unchanged and still installs the same ways. macOS builds are unsigned — on first launch right-click the app and choose **Open** (or install via `install.sh`, which sidesteps the Gatekeeper prompt).
- **File manager hidden-file toggle (`.`)**: show or hide dot-prefixed entries (hidden by default). The `..` parent entry is always shown.
- **Nerd Font file icons in the file manager**: per-type glyphs replace the `[DIR]`/`[   ]` markers. Requires a Nerd Font — without one the glyphs render as empty boxes.

### Changed
- **Terminal next-tab moved from `Tab` to `Ctrl+N`**, freeing `Tab` for the shell's own completion inside the embedded terminal.
- **File manager `h`/`Left` now navigates to the parent directory** (previously moved the cursor up), matching `ranger`/`lf`/`nnn`/`vifm`. Returning to a parent places the cursor on the directory just left.

### Bug Fixes
- **The terminal now handles Cyrillic and other multibyte text.** OmnySSH forwards a UTF-8 locale (and the `IUTF8` PTY mode) to the remote shell, mirroring a normal ssh client's `SendEnv LANG LC_*`. Previously the session could fall back to a single-byte locale, so line editing corrupted the prompt on Cyrillic input and editors like `vim` rendered mojibake (plain `cat` was fine). Applies to both the TUI and GUI terminals. Best-effort — servers that don't accept forwarded env vars are unaffected.

### Packaging
- **Release builds now ship the GUI.** CI bundles native desktop installers for macOS (arm64 + x86_64), Linux x86_64 (`.AppImage` + `.deb`), and Windows x86_64, attached to each GitHub Release alongside the TUI archives and covered by `SHA256SUMS`.
- **`install.sh` can install the GUI, the TUI, or both** via `--gui` / `--tui` / `--both` (or `OMNYSSH_INSTALL=…`); it prompts when run interactively and defaults to the GUI (the flagship app) for piped `curl | sh`.

### Documentation
- **CONTRIBUTING** now documents the `omnyssh-gui` crate and how to build/test the GUI with the Node/Tauri toolchain.
- Documented the Auto SSH Key Setup feature (`Shift+K`): added a README Features entry, a Quick Start key reference, and a Help popup shortcut. The feature already existed but was undiscoverable.
- README "Development Roadmap" now lists the current `1.1.0` release (and `1.0.5`); it previously stopped at `1.0.4`.
- Removed the dead `connect` keybinding from the `config.toml` example and the `[keybindings]` config struct. Enter-to-connect was always hard-coded, so the field never had any effect.

### Internal
- **Repository converted to a cargo workspace; the engine now lives in its own crate**: The SSH engine, host/snippet/app configuration, metrics parsers, domain events, and the self-updater moved into the new `omnyssh-core` library crate (`crates/omnyssh-core`), which has no dependency on terminal-UI or CLI crates. The TUI application keeps the `omnyssh` package name and the `omny` binary (`crates/omnyssh`) and consumes the core as a regular dependency. This prepares the architecture for additional frontends (e.g. a GUI) without duplicating the engine.
  - The event bus is split: background tasks emit `CoreEvent` values; the TUI wraps them into its own `AppEvent` stream alongside input events.
  - `threshold_color` was replaced by a UI-agnostic `ThresholdLevel` in the core; the colour mapping moved to the TUI theme module.
  - Keybinding parsing (config strings → key codes) and PTY key-to-bytes translation moved from the engine into the TUI crate; the core PTY API accepts raw bytes only.
  - Removed the unused `nucleo` dependency.
  - No user-facing changes: behavior, appearance, the binary name, and install paths are unchanged.
- **Removed leftover Alerts/Deep Probe remnants**: Deleted the unused `[smart_context]` config (`SmartContextConfig` was parsed but never read) and reworded stale "Deep Probe" comments left after the subsystem was removed in 1.0.5. No user-facing change — existing config files containing a `[smart_context]` section still load, as the section is ignored.

---

## 1.0.5 — 2026-06-07

### Bug Fixes
- **docs.rs documentation build fixed**: The build script wrote the generated man page into the source tree (`doc/omny.1`), which fails on docs.rs because it mounts the sources read-only. The man page is now skipped when building on docs.rs (detected via the `DOCS_RS` environment variable); normal builds still generate and check it in as before.

### Internal
- **Dead-code cleanup**: Removed the unimplemented Alerts/Deep Probe subsystem (backend and UI) and a range of unused items — enum variants, struct fields, helpers, and theme colors. No user-facing behavior changes: METRICS and SERVICES on the detail page, the file manager, and the terminal work as before. The crate-level `#![allow(dead_code)]` was dropped so the compiler now catches dead code on its own.

---

## 1.0.4 — 2026-05-29

### Features
- **Terminal now uses the native russh client (fixes the dead Windows terminal)**: The interactive terminal no longer spawns the system `ssh` binary inside a local pseudo-console (ConPTY on Windows). It now runs over the same pure-Rust russh client as metrics and SFTP, so the terminal works identically on every OS — the blank, unresponsive Terminal tab on Windows is fixed. The terminal reuses the app's existing key, SSH agent, password, and `known_hosts` (trust-on-first-use) authentication, so password-auth hosts still connect without prompting and the separate `SSH_ASKPASS` helper has been removed.
  - ProxyJump (`-J`) is not yet supported in the terminal and is refused with a clear message instead of connecting direct; metrics/SFTP never used it. Tracked as a follow-up.
  - Passphrase-protected keys without an SSH agent cannot be unlocked interactively in the terminal anymore. Use an SSH agent or an unencrypted key. On Windows there is no agent fallback yet, so prefer an unencrypted key there.
  - The terminal no longer reads `~/.ssh/config` directly, so exotic directives such as `ProxyCommand` no longer apply (the parsed HostName/User/Port/IdentityFile/ProxyJump still do). This makes the terminal consistent with the rest of the app.

### Security
- Validate public-key format and reject control characters before embedding keys in remote shell commands.
- Sanitize `sshd_config` directive edits and scope the disabled `Include` to the cloud-init drop-in only.
- Store `config.toml`, `hosts.toml`, and `snippets.toml` with `0600` permissions, and remove temp files left by a failed save.
- Reject `..` traversal and null bytes in SFTP upload/download paths.
- Pin all GitHub Actions to commit SHAs and verify release archives against `SHA256SUMS` in `install.sh` (with a `shasum` fallback on macOS).

### Bug Fixes
- **Log files no longer fill the disk**: On startup OmnySSH now prunes rolling log files older than 7 days from its config directory. The cleanup is best-effort and never blocks startup, works on every platform via the native config path, and only touches `omnyssh.log*` files — `config.toml`, `hosts.toml`, and `snippets.toml` are left untouched.
- **Man page now installs reliably**: `install.sh` failed to install the man page into the system directory (e.g. `/usr/local/share/man` on macOS) because it never elevated with `sudo`, so `man omny` reported "No manual entry". The man page is now downloaded to a temp file first and installed with a `sudo` fallback, mirroring the binary install.
- **Remote command exit status is no longer lost** when it arrives after EOF.
- **Multi-file deletes fixed**: all in-flight remote deletes are tracked before the panel refreshes, and every error from a multi-file local delete is reported.
- **Terminal is always restored on exit**, even if an earlier teardown step fails.
- **Docker view scales to many containers**: `docker inspect` is batched to stay under `ARG_MAX`.

### Documentation
- Fixed inaccurate docs: `--verbose` now correctly states logs are written to a log file (not stderr) in `--help`, the man page, and the README; `install.sh` prints the OS-specific config directory; corrected the horizontal split keybinding in the changelog (`Ctrl+]`, not `Ctrl+-`).
- More inaccurate docs corrected: `--theme` is now documented as persisting your choice to `config.toml` (it always wrote the config back, but the README called it temporary); the `[ui]` config example no longer lists `show_ip`, `show_uptime`, `card_layout`, and `border_style`, which are parsed for forward compatibility but not yet wired to the renderer; and the "static binary" wording was corrected since the x86_64 Linux and macOS builds are not statically linked.

### Other
- Removed the vestigial empty `package.json` and `package-lock.json` (left over from an earlier project name); they served no purpose in this Rust project.
- Removed the unused `config/default.toml` template — it was never read by the app, and the README already carries the canonical config example.
- CI now fails if the committed `doc/omny.1` man page drifts from `src/cli.rs`, so the generated man page can no longer go stale.
- Removed dead code with no effect on runtime behaviour: unused functions with no callers (`Screen::title`, `Host::id`, `key_path_for_host`, the superseded `host_list` render path, and two unused popup renderers), plus three methods that were only reachable from their own tests (`FileManagerPanel::clamp_scroll`, `ProbeOutput::section_names`, `KeySetupMachine::password_disabled`) and those tests.
- Made the `sshd` rollback backup lookup portable so it also works on BusyBox/Alpine hosts.

---

## 1.0.3 — 2026-05-21

### Features
- **Termux / Android support**: Releases now include a statically linked `aarch64-unknown-linux-musl` build that runs on Termux. `install.sh` detects Termux via `$TERMUX_VERSION` / `$PREFIX` and installs the binary into `$PREFIX/bin` (and the man page into `$PREFIX/share/man/man1`) without `sudo`.

---

## 1.0.2 — 2026-05-16

### Features
- **Automatic update checks**: On startup OmnySSH checks GitHub Releases for a newer version and shows a popup when one is available. You can install the update, skip that version, or disable checks entirely. Failed or offline checks are silent and never delay startup.
- **In-app self-update**: For manual / `install.sh` installs on Linux and macOS, an update can be downloaded and installed from within the app — the release archive is verified against its SHA-256 checksum before the binary is replaced. Homebrew, Cargo, and Nix installs instead show the matching upgrade command.
- **Top processes on the detail page**: The server detail view now shows the three busiest processes by CPU usage, along with their CPU and memory percentages.

### Bug Fixes
- **Windows double input fixed**: Each keystroke is now registered once instead of twice (e.g. "j" no longer produced "jj"). Key-release events reported by the Windows console are no longer treated as input.
- **Ubuntu 22.04 compatibility**: Linux release binaries are now built against an older glibc, fixing the `version 'GLIBC_2.39' not found` error when running on Ubuntu 22.04 and similarly aged distributions.
- **Mouse scroll inside full-screen apps fixed**: On the Terminal screen, the mouse wheel now scrolls inside `vim`, `less`, `htop`, and other alternate-screen apps. The wheel is forwarded to the foreground application — as native mouse-wheel events when it enabled mouse reporting, or as cursor-key presses otherwise. The normal screen still scrolls local scrollback.
- **Multi-line paste into the terminal fixed**: Bracketed paste is now implemented. Pasting multi-line text into the Terminal screen no longer drops the first characters, and editors like `vim` insert it verbatim without cascading auto-indent.
- **Top processes exclude OmnySSH's own connection**: The detail-page top-processes panel no longer lists OmnySSH's metric-polling SSH connection. Its `sshd` process chain is filtered out by PID, so an idle server shows real workload while SSH sessions from other users still appear.
- **Bracketed paste restored after system SSH**: Connecting to a host via the system `ssh` binary no longer leaves bracketed paste disabled on return, so multi-line paste into the terminal keeps working.
- **Host keys are now verified**: A server's host key is recorded in `~/.ssh/known_hosts` on first connection (trust on first use). A later key change — or an unreadable `known_hosts` — refuses the connection instead of silently accepting an unverified key.
- **Password authentication reliably disabled**: Auto SSH Key Setup now adds the `PasswordAuthentication`, `UsePAM`, and challenge/keyboard-interactive directives when `sshd_config` omits them, so password login is disabled even on configs that previously relied on compiled-in defaults.
- **System SSH launch failure no longer quits the app**: If the `ssh` binary cannot be started, OmnySSH restores the TUI and reports the error in the status bar instead of exiting.
- **Remote command exit status honoured**: SSH command execution now exposes a non-zero remote exit status; the key-setup sudo check uses it to detect missing sudo access correctly.

### Other
- Release archives are now published alongside a `SHA256SUMS` checksum file.
- **Internal refactor**: The oversized `app.rs` was split into focused submodules under `src/app/` (host, snippets, file manager, terminal, update, input, and action dispatch). This is a pure code reorganization with no change in behaviour.
- **Test coverage**: Added unit tests for previously untested core logic — snippet parameter substitution, host/snippet form validation, the SSH-config/manual host merge, `hosts.toml` serialization, form-field UTF-8 editing, host/snippet filtering and sorting, file-panel selection, and terminal pane state.

---

## 1.0.1 — 2026-04-22

### Bug Fixes
- **TUI display corruption fixed**: Log output no longer bleeds through the TUI interface. All logging is now redirected to a log file (`~/.config/omnyssh/omnyssh.log` on Linux, `~/Library/Application Support/omnyssh/omnyssh.log.*` on macOS) instead of stderr, preventing raw error messages (such as SSH timeout warnings) from corrupting the terminal display during background operations.
- **Error notifications**: Connection failures, discovery timeouts, and snippet execution errors are now displayed as concise notifications in the status bar instead of being silently logged.
- **SFTP connection freeze fixed**: SFTP connections now run in the background with a 30-second timeout, preventing the UI from freezing indefinitely when connecting to slow or unresponsive servers. A "Connecting… (30s timeout)" indicator is displayed during the connection attempt.
- **Terminal scroll fixed**: Two-finger trackpad and mouse-wheel scroll on the Terminal screen now scrolls local scrollback instead of cycling the remote shell's command history. Previously, mouse capture was disabled on the Terminal screen to allow native mouse text selection, which caused host terminal emulators to translate scroll gestures into ArrowUp/ArrowDown keys that bash readline interpreted as history navigation. Mouse capture is now kept on across all screens.
- **Native drag-to-select preserved**: Mouse capture now enables only button and scroll-wheel reporting (`?1000h` + `?1006h`), dropping the aggressive any-motion tracking (`?1002h` / `?1003h`) that crossterm enables by default. In terminals that honor the modifier-bypass for mouse reporting (iTerm2 on macOS, most Linux terminals), hold `Option` (iTerm2) or `Shift` (Linux) while dragging to select and copy text in the Terminal screen without the application intercepting the drag. Note: macOS Terminal.app does not support modifier-bypass for mouse reporting at all — users on Terminal.app should switch to iTerm2 or a similar emulator for in-app text selection.

---

## 1.0.0 — 2026-04-18

First production-ready release of OmnySSH.

### Features

#### Dashboard
- Server cards with live **CPU / RAM / Disk** metrics, uptime, and load average
- Colour-coded thresholds: 🟢 < 60%, 🟡 60–85%, 🔴 > 85%
- Async metrics collection — each host polled independently via SSH
- Cross-platform parsers: Linux (`top`/`free`/`/proc/stat`), macOS (`vm_stat`), Alpine BusyBox
- Configurable poll interval (default 30 s) with exponential backoff on failure
- Sort by name / CPU / RAM / status (`s`)
- Filter by tag (`t`)
- Manual refresh (`r`)
- Connection status indicator: `●` online, `◐` connecting, `✗` failed
- Connection pool: one SSH connection per host, reused for all metrics

#### Host management
- Host list with instant fuzzy search (`/`)
- Automatic import from `~/.ssh/config` (Host, HostName, User, Port, IdentityFile, ProxyJump, Include)
- Add / Edit / Delete hosts via TUI forms
- Tags and notes for each host
- Persistence in `~/.config/omnyssh/hosts.toml` — original `~/.ssh/config` is never modified
- Delete confirmation popup

#### File Manager (SFTP)
- Split-panel browser: local files ↔ remote SFTP
- Directory navigation with `h/j/k/l` and arrow keys
- File operations: upload, download, delete, mkdir, rename
- Progress bar with percentage for transfers
- Multiple file selection with `Space`
- Copy (`c`) / Paste (`p`) across panels
- Plain-text file preview
- Host-picker popup for remote panel

#### Snippets
- Save, edit, and delete global and host-scoped command snippets
- Parameterised snippets with `{{placeholder}}` syntax
- Quick-execute (`x`): run ad-hoc commands from the Dashboard
- Broadcast mode (`b`): execute on multiple hosts in parallel
- Fuzzy search on the Snippets screen
- Persistence in `~/.config/omnyssh/snippets.toml`

#### Multi-session terminal
- PTY-backed terminal with tabs (`Ctrl+T` / `Ctrl+W`)
- Split-view: `Ctrl+\` vertical, `Ctrl+]` horizontal
- Tab navigation with `Ctrl+Right` / `Ctrl+Left`
- Activity indicator on tabs with unseen output
- Full VT100 terminal emulation (`portable-pty` + `vt100`)
- Non-blocking render — terminal never freezes the UI

#### Themes & Configuration
- 4 built-in colour themes: `default`, `dracula`, `nord`, `gruvbox`
- `--theme <THEME>` CLI flag to override theme at runtime: `omny --theme dracula`
- Fully configurable keybindings via `[keybindings]` in config
- `--config <FILE>` flag to load a custom config
- `--help` / `--version` flags

#### General
- Cross-platform: Linux, macOS, Windows (single static binary)
- Panic hook that restores the terminal before printing backtrace
- `russh`-based async SSH client (no external `ssh` binary dependency for metrics)
- CI: GitHub Actions matrix for Ubuntu, macOS, Windows

---

## Development history

| Date | Version | Milestone |
|------|---------|-----------|
| 2026-04-04 | `0.0.1` | Project skeleton — TUI shell, event loop, placeholder screens |
| 2026-04-05 | `0.1.0` | Host list, SSH connect, fuzzy search — first MVP |
| 2026-04-06 | `0.2.0` | Live metrics dashboard with async polling |
| 2026-04-07 | `0.3.0` | Command snippets, quick-execute, broadcast |
| 2026-04-08 | `0.4.0` | SFTP file manager with split-panel UI |
| 2026-04-09 | `0.5.0` | Multi-session PTY tabs and split-view |
| 2026-04-10 | **`1.0.0`** | **Themes, configurable keybindings, production release** |
