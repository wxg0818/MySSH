# 导入主机（Xshell / OpenSSH Config 等）— 开发设计方案（定稿）

> 本文档是「导入主机」功能的最终开发设计方案，已对照 `omnyssh` 仓库现有代码完成架构与边界评审。
>
> **状态**：已完成一期实现（Xshell + OpenSSH Config），二期扩展见 `doc/import-v2.md`。

---

## 一、交互与入口方案：「来源选择 + 自动识别」融合

- **入口位置**：`crates/myssh-gui/ui/src/lib/screens/Dashboard.svelte` 中「新增主机」按钮旁增加「导入」按钮（不新建独立路由）。
- **弹窗流程（分两步）**：
  1. **步骤 1（选择来源与文件）**：
     - 顶部提供来源选择：`自动识别（默认）` | `Xshell (.xts / .xsh)` | `OpenSSH Config`（预留后续横向扩展，如 MobaXterm、FinalShell 等）。
     - 选择具体软件时，展示简要导出提示并按该软件精准过滤文件扩展名；报错信息针对性提示（如“这不是有效的 Xshell 会话文件”）。
     - 选择「自动识别」时，后端按**魔数 + 扩展名 + 内容特征**嗅探。
     - 支持系统文件选择框（复用已有 `tauri-plugin-dialog`）以及拖拽文件/文件夹（拖入目录时自动递归扫描其中的 `.xsh`；需与 `SftpView.svelte` 的全局 `onDragDropEvent` 互斥，见约束 7）。
  2. **步骤 2（导入预览确认）**：
     - 展示摘要：识别来源、可导入数、新建分组数（随勾选与冲突策略实时计算，绝不创建空分组）、冲突数、跳过数。
     - 提供冲突处理策略切换：`跳过冲突（默认）` | `自动重命名`。
     - 可勾选的主机预览表格（标注新增 / 与现有主机同名冲突 / 批内重名；`Skip` 模式下冲突行默认不勾选并标“将跳过”，切到 `Rename` 时自动变为可导入并实时预览重命名结果如 `web-1 → web-1 (2)`）。
     - 顶部告警条（加密密码未导入、非 SSH 条目已跳过、外部私钥路径本机不存在等）。
     - 点击「确认导入」后才原子写入 `hosts.toml` 并刷新界面。

---

## 二、核心架构约束（对照现状代码定稿）

### 2.1 不新增 `HostSource` 枚举值，导入主机恒为 `HostSource::Manual`

当前 `crates/myssh-core/src/ssh/client.rs` 中 `HostSource` 只有 `SshConfig` 与 `Manual` 两个值，而 `update_hosts_file`（`crates/myssh-core/src/config/mod.rs`）每次落盘前都会执行：

```rust
file.hosts.retain(|h| h.source == HostSource::Manual);
```

> **约束 1**：`apply_import` 产出的每个 `Host` 记录，`source` 恒为 `HostSource::Manual`；不新增 `HostSource::Xshell` 等枚举值。

### 2.2 与 `original_ssh_host` / `adopt_import` / `merge_hosts` 的边界

现有项目通过 `Host.original_ssh_host`、`adopt_import` 和 `merge_hosts` 实现“运行时合并 `hosts.toml` 与 `~/.ssh/config`”。文件导入是**一次性落盘操作**，与该机制语义独立：

> **约束 2**：导入产生的主机 `original_ssh_host` 恒为 `None`，不复用 `adopt_import` 逻辑。

> **约束 3**：冲突策略本期定稿为 **`Skip`（默认）** 与 **`Rename`** 两种零破坏策略，**不提供 `Overwrite` 覆盖已有主机**：
> - **`Skip`（默认）**：当导入条目与现有主机（含 `Manual` 与 `SshConfig`）或同批次前序条目同名时，直接跳过该条并继续执行下一条，确保绝不误删或污染用户已有连接/监控/隧道/密钥配置。
> - **`Rename`**：自动追加后缀（如 `name (2)`、`name (3)`）保留双方，生成名称时同时避开现有 `Manual` 主机、现有 `SshConfig` 主机及同批次已占用名称。
> - **批内重名**：同一批次（多选文件或 `.xts` 不同子目录下同名 `.xsh`）中先出现的视为有效项，后续同名项在预览页标为「批内重名」，落盘时按用户所选的 `Skip` / `Rename` 规则依次结算。
> - **与 `~/.ssh/config` 同名说明**：在 `Skip` 模式下，若导入条目与 `~/.ssh/config` 中的条目同名，按冲突跳过（预览页注明“该名称已由 `~/.ssh/config` 提供”）；若用户切到 `Rename` 模式，则生成不重名的新 `Manual` 条目，不会触发 `merge_hosts` 的同名覆盖或 `identities_only` 继承覆盖。

### 2.3 IPC 脱敏红线：后端 `preview_id` 暂存模式

项目 `crates/myssh-gui/src/dto.rs` 明确约定：**`password`、`identity_file`（私钥路径）等敏感/后端私有字段不得跨 IPC 边界暴露或往返前端**。

> **约束 4**：采用后端暂存模式（参考 `GuiState` 中已有的 `host_key_changes` 一次性存储设计）：
> - `preview_host_import` 在后端解析完成后，将完整的候选 `Vec<Host>` 与分组映射暂存在 `GuiState`（生成唯一 `preview_id`，每次新预览覆盖旧槽位或按 `preview_id` 索引），**仅向前端返回脱敏后的预览 DTO**（包含条目索引、`name`、`hostname`、`user`、`port`、`group_name`、`notes`、`has_key`、`has_proxy_jump`、冲突状态等只读摘要）。
> - `confirm_host_import` 只接收 `preview_id`、`selected_indices: Vec<usize>`、`conflict_policy`，由后端直接从暂存区取出完整 `Host`（无损保留 OpenSSH Config 解析出的 `identity_file`、`identities_only`、`proxy_jump`、`local_forwards`、`forward_agent`）执行落盘，完成后清理该暂存项。

### 2.4 分组（`HostGroup`）自动创建与前端同步规则

`HostsFile::upsert_group`（`crates/myssh-core/src/config/mod.rs`）要求：`id` 非空且仅含 ASCII 字母数字或 `-`（1–64 字节）、`name` 为 1–60 字符且按 `to_lowercase()` 去重、`icon` 与 `color` 必填；前端 `HostGroupEditor.svelte` / `hostGroups.ts` 保留了 `"全部主机"` 与 `"不指定分组"` 两个系统名称。

> **约束 5**：
> 1. 匹配已有分组时按 `to_lowercase()` 大小写不敏感复用其 `group_id`，避免重复建组报错；
> 2. `.xts` 或扫描目录中的多层嵌套路径（去除顶层包裹目录如 `Sessions/` 后）用 `" / "` 拼接为单层扁平分组名（如 `"生产 / 华东"`），超过 60 字符按字符边界截断；若命中系统保留名（`"全部主机"` / `"不指定分组"`），自动附加后缀或回退为无分组并记入 warning；
> 3. 自动新建分组时，使用 `myssh-core` 已有依赖 `getrandom` 生成 32 位随机 hex 作为 `id`，默认外观 `icon = "folder"`、`color = "slate"`（与前端 `hostGroups.ts` 默认值一致）；**落盘时仅为实际成功导入的主机创建所需分组，不创建空分组**；
> 4. 确认导入落盘后，后端/前端除执行 `reload_hosts` 刷新主机列表外，还必须同步刷新前端的 `hostGroups`（`confirm_host_import` 返回最新 `groups` 或前端随后调用 `list_host_groups`）。

### 2.5 `.xts` 压缩包与依赖约束

`zip` crate v2 内置默认支持 `Stored`（无压缩），无需额外 feature；启用 `deflate` 即可同时覆盖 `Stored` 与 `Deflate`，并直接复用 `myssh-core` 中已有的 `flate2 = "1"`。

> **约束 6**：
> - `crates/myssh-core/Cargo.toml` 新增 `zip = { version = "2", default-features = false, features = ["deflate"] }`（不引入加密/AES 特性）。
> - 若能拿到脱敏后的真实 `.xts` / `.xsh` 样本，优先验证：
>   1. ZIP 条目压缩方式（`Deflate` / `Stored` / 其他）；
>   2. 目录层级规则（顶层前缀是否为 `Xmanager/` 或 `Sessions/`、是否多层嵌套）；
>   3. `.xsh` 编码（UTF-16LE 带 BOM 或其他）；
>   4. **中文会话名 / 中文目录名在 ZIP 头中的文件名编码**（UTF-8 vs Windows CP936/GBK）。
> - 若解析时遇到不支持的 ZIP 压缩方式或非法编码，错误信息需明确指出具体原因，避免笼统报错。

### 2.6 TUI 范围与前端交互约束

> **约束 7**：
> - **仅支持 GUI**：本期 `myssh-tui` 不做改动；核心导入逻辑位于平台无关的 `myssh-core`，为后续 TUI 接入保留扩展点。
> - **拖拽互斥**：`SftpView.svelte` 已监听窗口级 `onDragDropEvent`。导入弹窗打开期间，需通过 `dialogs` store 屏蔽 SFTP 侧拖放上传响应，由导入弹窗独占处理拖入的文件路径。
> - **前端技术栈与绑定**：`myssh-gui` 前端为 Svelte 5（`$state` / `$derived` / stores）；新增 Tauri Command 需注册到 `src/main.rs` 的 `collect_commands!`，并通过 `tauri-specta` 自动重新生成 `ui/src/lib/bindings.ts`（不手写）。

---

## 三、模块设计与实现明细

### 1. `myssh-core`：统一导入模块 `crates/myssh-core/src/config/import/`

- **新增依赖**（`crates/myssh-core/Cargo.toml`）：
  ```toml
  zip = { version = "2", default-features = false, features = ["deflate"] }
  ```
- **模块拆分**：
  - `mod.rs`：统一类型与调度入口
    - `ImportSource`：`Auto` | `Xshell` | `SshConfig`
    - `ConflictPolicy`：`Skip`（默认） | `Rename`
    - `ConflictKind`：`None` | `ExistingManual` | `ExistingSshConfig` | `DuplicateInBatch`
    - `ImportedHostCandidate`：完整 `Host`（后端内部使用）、来源文件路径/条目名、目标分组名 `Option<String>`、`conflict: ConflictKind`
    - `ImportPreview`：`detected_sources: Vec<ImportSource>`、`candidates: Vec<ImportedHostCandidate>`、`groups_to_create: Vec<String>`、`warnings: Vec<ImportWarning>`、`skipped: Vec<SkippedEntry>`
    - `ImportResult`：`added: usize`、`renamed: usize`、`skipped: usize`、`created_groups: usize`
    - 核心函数：
      - `preview_import(paths: &[PathBuf], source: ImportSource, existing_hosts: &[Host], existing_groups: &[HostGroup]) -> anyhow::Result<ImportPreview>`（支持文件与目录混合传入：目录递归扫描 `.xsh`；多文件 `Auto` 模式下逐文件嗅探合并，单个无法识别的文件记入 `skipped`，仅全部无法识别时报错）
      - `apply_import(preview: &ImportPreview, selected_indices: &[usize], conflict_policy: ConflictPolicy) -> anyhow::Result<ImportResult>`（在 `update_hosts_file` 单次原子写内完成建组与主机写入；落盘时再次与最新 `hosts.toml` 核对重名，防止预览到确认期间并发修改导致覆盖）
  - `xshell.rs`：Xshell 专用解析器
    - **`.xts`（ZIP 包）**：校验 ZIP 魔数、安全限制（单文件大小上限如 2 MB、总解压上限如 32 MB、条目数上限、防 ZipSlip 路径穿越、忽略目录条目）；兼容 `/` 与 `\` 路径分隔符；提取父目录路径作为分组名（去除常见顶层包裹目录如 `Sessions/`，并规范化到 1–60 字符）。
    - **`.xsh`（单文件）**：兼容 UTF-16LE（带 BOM）、UTF-16BE、UTF-8（带/不带 BOM）。
      - `[CONNECTION]`：`Protocol` 大小写不敏感校验，仅导入 `SSH`，其余（如 `TELNET`、`SFTP`、`SERIAL`、`LOCAL`）记入 `skipped`；`Host` 为空记入 `skipped`；`Port` 缺省或非法时回退 `22`（非法时记 warning）。
      - `[CONNECTION:AUTHENTICATION]`：`UserName` 非空则使用，为空时回退默认用户（与 `Host::default()` 一致）；`Password` 非空时**仅记录 warning（提示加密密码无法导入），绝不落盘明文**。
      - `[SessionInfo]`：`Description` 写入 `Host.notes`。
      - 会话名取去扩展名后的文件名；`source = HostSource::Manual`，`original_ssh_host = None`。
  - `ssh_config_import.rs`（或复用 `ssh_config.rs` 扩展诊断输出）：OpenSSH Config 导入适配
    - 复用现有 `ssh_config::load_from_file` 解析规则，将产出主机的 `source` 统一转为 `HostSource::Manual`，`original_ssh_host = None`；
    - 统计被跳过的通配符 `Host *` / `Match` / 缺少 `HostName` 条目记入 `skipped`；
    - 检查导入主机的 `identity_file` 路径在本机是否存在，若不存在则附加非阻塞 warning（提示用户导入后核对私钥路径）。
  - `detect.rs`：`ImportSource::Auto` 自动嗅探器
    1. ZIP 魔数且内部含 `.xsh` 条目 → `Xshell`
    2. 文本/UTF-16 解码后含 `[CONNECTION]` 且含 `Protocol=` 或 `Host=` → `Xshell`
    3. 文本含 `Host ` 且含 `HostName `（大小写不敏感） → `SshConfig`
    4. 无法识别 → 返回明确错误，提示用户手动选择来源。

### 2. `myssh-gui` 后端：Tauri Command 与暂存态

- 在 `crates/myssh-gui/src/state.rs` 新增导入预览暂存字段（如 `pending_import: Mutex<Option<PendingImport>>`，保存 `preview_id` 与 `ImportPreview`）。
- 在 `crates/myssh-gui/src/dto.rs` 新增脱敏 DTO（全部 derive `Serialize`/`Deserialize` + `specta::Type`，不含 `password`、`identity_file`）：
  - `ImportSourceDto`、`ConflictPolicyDto`、`ConflictKindDto`
  - `ImportCandidateDto`、`ImportWarningDto`、`SkippedEntryDto`、`ImportPreviewDto`、`ImportResultDto`
- 在 `crates/myssh-gui/src/commands/hosts.rs` 新增 3 个 Command（注册到 `main.rs` 并重新生成 `bindings.ts`）：
  1. `preview_host_import(paths: Vec<String>, source: ImportSourceDto, state: State<'_, GuiState>) -> Result<ImportPreviewDto, CommandError>`：在 `spawn_blocking` 中读取并解析文件，与当前 `GuiState` 主机列表 + `hosts.toml` 分组比对，写入 `pending_import`，返回脱敏 DTO。
  2. `confirm_host_import(preview_id: String, selected_indices: Vec<usize>, conflict_policy: ConflictPolicyDto, state: State<'_, GuiState>) -> Result<ImportResultDto, CommandError>`：取出并消费对应的 `PendingImport`，在 `spawn_blocking` 中调用 `apply_import` 原子落盘，返回导入结果（及最新 `groups` 供前端同步刷新）。
  3. `cancel_host_import(preview_id: String, state: State<'_, GuiState>) -> Result<(), CommandError>`：弹窗关闭/取消时清理暂存预览，释放内存。

### 3. `myssh-gui` 前端（Svelte 5）

- 在 `Dashboard.svelte`「新增主机」按钮旁增加「导入」入口，点击打开 `HostImportModal.svelte`（复用 `Modal.svelte`，自动接入 `dialogs` store）。
- `HostImportModal.svelte`：
  - **步骤 1**：来源单选（`自动识别` / `Xshell` / `OpenSSH Config`）、对应格式说明、文件选择按钮（`open` from `@tauri-apps/plugin-dialog`，支持多选 `.xsh` 或单选 `.xts` / `config`）与拖拽区域。
  - **步骤 2**：汇总指标卡、冲突策略切换（`跳过冲突（默认）` / `自动重命名`）、可勾选候选主机表格（显示名称、地址、端口、用户、目标分组、冲突徽章）、告警/跳过折叠提示、确认导入按钮。
  - 导入成功后依次调用 `reload_hosts` 与更新 `hostGroups`，关闭弹窗并给出导入结果提示。

### 4. 测试覆盖计划

- **`myssh-core` 单元测试**：
  - `.xsh` 解析：UTF-16LE（带 BOM）、UTF-16BE、UTF-8（带/不带 BOM）、大小写 `Protocol`、非 SSH 跳过、空 `Host` 跳过、空 `UserName` 兜底、加密密码 warning；
  - `.xts` 解析：多层目录分组、顶层目录规范化、保留分组名处理、空目录忽略、ZipSlip 拒绝、超大文件/超多条目拒绝、损坏压缩包报错；
  - `SshConfig` 导入：`source` 转 `Manual`、`original_ssh_host` 为 `None`、缺失 `identity_file` warning、通配符条目计入 `skipped`；
  - `Auto` 嗅探：`.xts` / `.xsh` / `config` / 未知格式；
  - 冲突结算：`Skip`（含与 `Manual`、`SshConfig`、批内重名冲突跳过并继续执行后续条目）与 `Rename`（连续编号避开全部已占名称）；
  - 分组复用（大小写不敏感）与新建分组默认属性校验。
- **`myssh-gui` 测试**：
  - DTO 脱敏断言（`ImportPreviewDto` 序列化后不含 `password`、`identityFile`）；
  - 前端预览勾选、冲突策略切换与状态展示单测。

---

## 四、实施顺序

1. `myssh-core`：`config/import/` 核心数据结构、`xshell.rs`（`.xsh` + `.xts`）、`ssh_config` 导入适配、`detect.rs` 嗅探、`apply_import` 原子落盘与全套单元测试。
2. `myssh-gui` 后端：`GuiState` 暂存槽位、脱敏 DTO、3 个 Tauri Command、`main.rs` 注册与 `bindings.ts` 重新生成。
3. `myssh-gui` 前端：`HostImportModal.svelte`、`Dashboard.svelte` 入口接入、SFTP 拖拽互斥协调与前端单测。
