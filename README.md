<p align="center">
  <img src="./apps/web/public/icon-192x192.png" alt="The House of Agents" width="96" height="96" />
</p>

<h1 align="center">The House of Agents</h1>

<p align="center">
  面向 <strong>CTF 实战</strong> 与 <strong>深度本地工程调试</strong> 的离线优先（Offline-First）多 Agent 桌面编排工作台
</p>

<p align="center">
  工作区级 MCP 严格隔离 · 主力 / 专家分层调度 · <code>/btw</code> 旁路异步协调 · Windows / WSL2 环境热切换 · 与官方 T3 Code 零冲突并行
</p>

---

> **声明**：本项目是基于 MIT 协议的 [T3 Code](https://github.com/pingdotgg/t3code) 源码（`28682803`）深度减枝与二次定制的非官方离线衍生版本，与 T3 Tools, Inc. 无任何隶属、背书或维护关系。

## 核心特性

### 1. 工作区级 MCP 严格隔离（Workspace-Scoped MCP Isolation）

针对 CTF 多题目并行与子 Agent 协作场景，用**工作区级隔离 + 进程池复用**替代传统的按会话孤立拉起模式：

- **默认拒绝（Default-Deny）**：默认启用 `workspace-strict` 模式。在 **Settings → Agents → Tools** 的 **MCP registry** 中统一注册 MCP 服务器，各工作区默认不挂载任何 MCP，需在对应工作区白名单中显式开启。
- **工作区共享进程池（Workspace Pool）**：支持按服务器配置两种共享策略：
  - `workspace`（工作区共享）：同一工作区内的主会话、`/btw` 旁路对话、Hands-on 子 Agent 通过统一网关 `/mcp/ws/:serverName` 复用同一活跃 MCP 进程（如 `pwndbg`、`ghidra` 等重型调试服务），避免重复启动与状态分裂；
  - `session`（会话独占）：为需要强状态隔离的工具保留独立会话实例。
- **核心驱动严格收敛 + 双层审计**：
  - `Claude`（`--strict-mcp-config`）、`Codex`（动态屏蔽未授权全局 MCP）、`Antigravity`（隔离运行环境）仅能访问当前工作区白名单内的 MCP；
  - `WorkspaceMcpAudit` 自动扫描工作区内的隐式 MCP 配置（`.mcp.json`、`.claude/settings*.json`、`.codex/config.toml`），支持 **Block & alert**（阻断并告警）与 **Warn only**（仅告警）策略。
- **可视化管控**：在 **Settings → Agents → Tools** 中可直接查看和跳转各项目的 **Workspace MCP whitelists**，实时观察运行状态并执行单服务 **Restart / Stop**。

### 2. CTF 分层模型编排（Primary / Escalation Tiers + DeepSeek 预设）

面向“低成本高速执行 + 订阅制前沿模型攻坚”的实战需求，聚焦三大核心驱动（`Claude`、`Codex`、`Antigravity`，其余非核心驱动默认关闭）：

| 层级                           | 默认分配               | 定位与用法                                                                                                                                                                                             |
| ------------------------------ | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **主力执行层（`primary`）**    | `Claude`               | 日常高频解题、脚本编写、命令试错与 MCP 调试循环。内置 **DeepSeek Anthropic 兼容预设**，在 Provider 设置中一键配置 `https://api.deepseek.com/anthropic` 与 `deepseek-chat` / `deepseek-reasoner` 模型。 |
| **专家支援层（`escalation`）** | `Codex`、`Antigravity` | 直接复用现有高级模型订阅（非 API Key 计费），用于算法推导、复杂漏洞利用链分析与卡点攻坚。支持配置 **Preferred escalation model** 与 **Specialty**，通过 `orchestrator_capabilities` 暴露给协调者。     |

### 3. `/btw` 旁路异步协调工作流（Side Chat Coordinator）

避免让正在运行的主会话停下来总结上下文或拖慢解题节奏，所有“观察卡点 → 抽象问题 → 派发专家 → 回注结论”都在 `/btw` 旁路面板中异步完成：

```text
主会话 (Claude + DeepSeek, primary)
  ├─ 持续跑脚本 / 调 MCP / 试错（全程不中断）
  │
  └─ 遇到卡点 → 输入 /btw 或在右侧栏打开 Side chat
       ├─ [Sync main]   → 增量读取主会话最新 activity，汇报当前卡点
       ├─ [Escalate]    → 抽象精简 Problem Brief，通过 delegate_task 派发专家子 Agent
       │    ├─ Advisor (no MCP)        → mcpScope: "none"，纯深度推理，省上下文与额度
       │    └─ Hands-on (shared MCP)   → mcpScope: "inherit"，复用当前工作区授权 MCP
       └─ [Steer main]  → 将验证后的突破结论通过 steer 回注主会话，继续执行拿 flag
```

### 4. Windows + WSL2 启动环境选择与热切换

- **启动选择器**：Windows 启动时可选择连接指定 **WSL 发行版** 或运行 **原生 Windows 后端**，并支持切换 **Ask on startup**。
- **随时切换**：运行期间可在 **Settings → General → Runtime Environment** 点击 **Switch Environment** 一键切换后端并自动重启。

### 5. 与官方 T3 Code 彻底解耦（可并行运行）

所有本地状态、端口、协议与进程通道均已完全独立，支持与官方 `T3 Code` 同时打开而不冲突：

| 隔离项              | The House of Agents                                                    | 官方 T3 Code                       |
| ------------------- | ---------------------------------------------------------------------- | ---------------------------------- |
| 默认数据目录        | `~/.house-of-agents`                                                   | `~/.t3`                            |
| WSL 运行时目录      | `~/.house-of-agents/wsl-runtime`                                       | `~/.t3/wsl-runtime`                |
| Electron `userData` | `%APPDATA%\house-of-agents`                                            | `%APPDATA%\t3code-v2`              |
| 默认后端端口        | `3783`                                                                 | `3773`                             |
| 自定义协议          | `houseofagents://`（开发版 `houseofagents-dev://`）                    | `t3code://`                        |
| 环境变量            | `HOA_HOME` / `HOA_PORT`（启动 WSL 时显式 `-u T3CODE_HOME`）            | `T3CODE_HOME` / `T3CODE_PORT`      |
| 命令行入口          | `hoa` / `hoa.cmd`                                                      | `t3` / `t3.cmd`                    |
| 控制管道 / 后台服务 | `\\.\pipe\hoa-app-*` / `house-of-agents` / `com.houseofagents.service` | `\\.\pipe\t3code-app-*` / `t3code` |

---

## 快速上手（CTF 实战流程）

1. **选择运行环境**：启动桌面端后在环境选择器中选用 WSL 发行版（推荐用于 Pwn/逆向/Linux 工具链）或原生 Windows。
2. **配置主力与专家模型**：打开 **Settings → Agents → Providers**
   - 在 **Claude** 卡片中一键应用 **DeepSeek Preset**（填入 API Key），保持角色为 `Primary executor`；
   - 在 **Codex** / **Antigravity** 中完成账号订阅登录，按需设置推荐专家模型，保持角色为 `Escalation expert`。
3. **配置工作区 MCP 白名单**：打开 **Settings → Agents → Tools**
   - 在 **MCP registry** 点击 **Add server** 注册调试工具（如 `pwndbg`、反编译或检索 MCP）；
   - 在 **Workspace MCP whitelists** 中点击目标题目目录，逐项开启该工作区允许使用的 MCP 与共享模式。
4. **开始解题与旁路支援**：
   - 在题目工作区新建主会话，使用 Claude（DeepSeek）执行日常解题；
   - 卡住时输入 `/btw 看看主会话进展` 打开右侧旁路会话，使用顶部 **`Sync main`**、**`Escalate`**、**`Steer main`** 调度专家模型协助突破。

---

## 架构与减枝范围

- **保留的本地核心引擎**：
  - 完整 `OrchestrationV2` 运行时（`Orchestrator`、`ProviderCommitBatch`、`ThreadLiveEventCoalescer`、`ProviderSessionManager`、`ProviderRuntimeRecoveryService`、`ThreadForkService`、`ContextHandoffService`）
  - Worker 隔离的 SQLite 持久化（`WAL` + `synchronous=NORMAL`）
  - 本地终端、文件浏览器、Git Diff 与检查点、本地 Preview、工作区级 MCP 网关、Workflows、Windows + WSL2 Electron 壳层
- **已裁剪的在线 / 云端 / 非核心模块**：
  - 移除 Cloud Relay / Managed Tunnels / Enrollment（`infra/*`、`cloud`、`relay`）
  - 移除 Clerk 认证与 Passkey（`@clerk/*`、`electron-webauthn`）
  - 移除跨机 Peer Linking、Tailscale 与 SSH 远程环境
  - 移除 Guest Share、Telemetry / Analytics、Feedback 上传、远程 Managed Policy 与 Auto-Updater
  - 移除 Mobile、Marketing、Docs、Evals、GitHub/GitLab PR 与 Issue Trackers、设备模拟器、语音合成与 1Password 集成

---

## 开发与构建

### 环境要求

- Node.js `>= 24`（构建 Linux x64 SEA 需 Node 25）
- `pnpm@12.26.0`
- Rust 工具链（如需重编 `native/resource-monitor`）

### 本地开发

```bash
pnpm install
pnpm run dev
```

### 低内存顺序构建（推荐在 WSL 内存受限环境使用）

```bash
export NODE_OPTIONS="--max-old-space-size=2560"

# 1. 顺序构建 Web、Server、Desktop 产物
npx vp run --filter @t3tools/web build
npx vp run --filter t3 build:bundle
rm -rf apps/server/dist/client && cp -a apps/web/dist apps/server/dist/client
npx vp run --filter @t3tools/desktop build:bundle

# 2. 构建 Linux x64 单文件服务端与 WSL 运行时压缩包（需 Node 25）
(cd apps/server && node scripts/cli.ts build-exe)
node scripts/build-cli-archive.ts --platform linux --arch x64 --version 0.1.17 --output-dir release-cli

# 3. 在 Windows 侧打包解压版 Desktop（内嵌 WSL 运行时）
node scripts/build-desktop-artifact.ts \
  --platform win --target dir --arch x64 --skip-build \
  --wsl-runtime release-cli/t3-0.1.17-linux-x64.tar.gz \
  --output-dir out
```

---

## 仓库分支说明

- `main`：当前主力开发分支（包含 CTF 深度定制、工作区 MCP 隔离、旁路协调与 T3 Code 完全解耦）
- `v2/t3-pruned`：离线减枝基线分支
- `archive/v0.1-legacy`（标签 `v0.1-frozen`）：旧版 v0.1 冻结归档分支

## License

MIT License — 详见 [LICENSE](./LICENSE)（保留原始版权声明 `Copyright (c) 2026 T3 Tools Inc.`）。
