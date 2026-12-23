# 导入主机 V2 — 多客户端横向扩展规划

> 本文档记录「导入主机」功能二期拟支持的更多 SSH 客户端与格式扩展规划。
> 一期已落地 `Xshell (.xts / .xsh / 目录)` 与 `OpenSSH Config`，核心预览、冲突处理（`Skip` / `Rename`）、`preview_id` 后端暂存与原子落盘框架均已完成，二期只需按统一解析器接口横向扩展。

---

## 一、拟支持客户端清单

| 优先级 | 客户端 | 导出 / 配置文件格式 | 可提取字段 | 备注 |
| :--- | :--- | :--- | :--- | :--- |
| P1 | **Termius** | `.csv` / `.json`（OpenSSH `config` 一期已兼容） | 名称、地址、端口、用户、**分组（Groups）**、**标签（Tags）** | 原生解析 CSV/JSON 可无损保留分组与标签 |
| P1 | **Tabby（原名 Terminus）** | `config.yaml` | 名称、地址、端口、用户、**分组（group）**、私钥路径、跳板机 | 过滤 `profiles` 中 `type: ssh` 的条目 |
| P1 | **MobaXterm** | `.mxtsessions`（INI 格式） | 名称、地址、端口、用户、目录分组、私钥路径 | 仅提取 SSH 会话，跳过 RDP/VNC/Telnet 等 |
| P2 | **FinalShell** | 导出的 JSON / 连接配置目录 | 名称、地址、端口、用户、目录分组、备注 | 加密密码忽略并记 warning |
| P2 | **SecureCRT** | `.xml` 导出包 / `.ini` 会话文件 | 名称、地址、端口、用户、目录分组 | 仅提取 SSH2 会话 |
| P2 | **通用 CSV** | `.csv`（含标准表头） | `name, hostname, port, user, group, tags, notes` | 方便团队从表格或 CMDB 批量导入 |

---

## 二、扩展接入约定（沿用一期架构）

每新增一个客户端仅需 4 处增量改动，不修改预览暂存、冲突结算与原子落盘逻辑：

1. **`myssh-core/src/config/import/<client>.rs`**：实现解析函数，产出 `Vec<ParsedHostEntry>`、`warnings`、`skipped`；所有产出 `Host` 保持 `source = HostSource::Manual`、`original_ssh_host = None`，绝不落盘明文或无法解密的密码。
2. **`ImportSource` 枚举**：在 `myssh-core/src/config/import/mod.rs` 与 `myssh-gui/src/dto.rs` 同步新增枚举项。
3. **`detect.rs` 自动嗅探**：补充对应格式的特征规则（JSON 字段特征、CSV 表头特征、YAML `profiles` 结构、INI section 特征等），保持“宁可明确报错也不误判”原则。
4. **前端步骤 1 来源选择器**：将来源选择区从 3 格卡片扩展为紧凑网格/胶囊列表，并配置对应的文件后缀过滤器与导出指引文案；重新生成 `bindings.ts`。

---

## 三、待收集脱敏样本

正式实现对应解析器前，建议先收集脱敏样本以核对真实字段与编码：
- Termius 导出的 `.csv` / `.json`
- Tabby（Terminus）的 `config.yaml`
- MobaXterm 的 `.mxtsessions`（含中文分组与非 SSH 会话）
- FinalShell 的导出配置
