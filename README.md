# The House of Agents

面向 CTF 比赛的人机协作工作台。在 Windows 桌面上管理多个并行任务，在本机 WSL2 中隔离运行 Agent、终端与 MCP 服务。任意普通 Linux 文件夹都可以直接成为工作区，无需初始化 Git 仓库。

**当前状态：可运行的初版 Demo 已完成，涵盖设计文档第 8 节全部 9 项端到端验收场景。**

## 工程结构

```text
The-House-of-Agents/
├── packages/
│   ├── contracts/          # 领域模型、协议兼容性矩阵、WSL/REST/WS 共享契约
│   └── agent-runtime/      # 工作区路径隔离、AES-256-GCM 本地密钥库、MCP 审计、
│                           # Claude Code / Codex 原生传输适配器、独立 PTY 终端与兼容性探测
├── apps/
│   ├── server/             # WSL2/Linux 本地后端（Node 24 + 内置 node:sqlite + WS）
│   ├── web/                # 独立品牌暗色 CTF 工作台 UI（React + Tailwind + xterm.js）
│   └── desktop/            # Windows Electron 壳层与 WSL2 后端桥接（发行版发现、路径转换、HMAC 就绪校验）
├── tests/
│   └── acceptance/         # 9 项端到端验收测试与本地环回模型/MCP 夹具
└── docs/
    └── design.md           # 首版架构设计与验收标准
```

## 快速启动（桌面端）

环境要求：Windows 11 + WSL2（Node.js `>= 24`、`pnpm 10+`，以及已安装的 `claude` / `codex` CLI）。

### 方式一：Windows 原生桌面程序（推荐）

```bash
# 安装依赖、全量构建并打包 Windows x64 便携桌面端
pnpm install
pnpm desktop:package:win
```

打包完成后，在 Windows 资源管理器中打开以下目录并直接双击 **`The House of Agents.exe`**（也可将整个目录复制到 Windows 本地盘运行）：

```text
apps/desktop/release/The House of Agents-win32-x64/The House of Agents.exe
```

程序启动后会自动发现本机 WSL2 发行版、将内置的零依赖后端包部署并做 SHA-256 校验，通过 HMAC-SHA256 就绪握手后直接进入原生桌面工作台，无需浏览器。

### 方式二：在 WSL2 内直接弹出桌面窗口（WSLg）

```bash
pnpm build
pnpm desktop
```

### 方式三：纯本地后端 / 前端开发调试

```bash
# 仅启动本地后端（127.0.0.1:4177）
pnpm start

# 或前后端分离热重载调试
pnpm dev:server
pnpm dev:web
```

启动桌面端后的使用流程：

1. 点击右上角**设置**：在**模型连接**中添加自定义 API 地址、协议（`Anthropic Messages` / `OpenAI Responses` / `OpenAI Chat Completions`）、模型 ID 与 API Key，可点击**兼容性测试**用合成消息与无副作用探针工具验证连接。
2. 在**MCP 资源库**登记所需 MCP 服务（仅登记，默认不启动也不自动注入）。
3. 在左侧栏创建比赛分组或直接创建普通 Linux 目录工作区，按需开启该工作区允许的 MCP，或在单会话输入栏临时增减 MCP、切换 Agent 与模型。
4. 通过右上角全局审批入口集中处理多工作区并发的人工确认请求，并在底部折叠面板中使用按工作区隔离的交互式终端。

### 开发模式

```bash
# 分别启动后端与 Vite 前端热重载
pnpm dev:server
pnpm dev:web
```

## 验证与测试

```bash
# 类型检查与全量构建
pnpm typecheck
pnpm build

# 单元测试（agent-runtime + desktop WSL bridge + server）
pnpm test

# 全部 9 项端到端验收测试（联动本机 claude / codex CLI 与本地环回 mock 模型/MCP）
pnpm test:acceptance
```

## 首版边界

| 方面 | 实现状态 |
| --- | --- |
| 工作台联网 | 仅绑定本机环回地址并要求本地令牌认证；无工作台账户、订阅、云同步、远程控制、遥测或后台更新 |
| 模型连接 | 通过本地加密密钥库管理 API Key，直连用户指定的兼容端点（Claude Code → Anthropic Messages，Codex → OpenAI Responses）；密钥不写入配置、SQLite 或日志 |
| 工具隔离 | MCP 集中登记、工作区白名单授权、会话临时覆盖不外泄；启动前及运行态双层核验，拦截项目目录未授权自动发现配置（`.mcp.json`、`.claude/settings*.json`、`.codex/config.toml`） |
| 进程与目录隔离 | 独立 `CODEX_HOME` / `CLAUDE_CONFIG_DIR`、独立子进程与终端、关闭工作区自动回收 PID；同一 Linux 用户下的文件访问仍受系统权限约束，容器级隔离留待后续版本 |

工作台本身不发起外部联网请求；发给用户配置外部模型的消息、选中文件内容和工具结果，以及显式启用的联网工具通信，由用户自行控制。

## 设计文档与上游致谢

- [阅读首版设计与验收标准](docs/design.md)
- [第三方许可与致谢](THIRD_PARTY_NOTICES.md)

本项目参考并借鉴了 [T3 Code](https://github.com/pingdotgg/t3code)（MIT 许可）的 WSL2 后端桥接与 Agent 适配器架构，以及 [CC Switch](https://github.com/farion1231/cc-switch) 的模型管理交互设计。本项目独立维护，使用独立品牌与界面设计，与上述项目无官方关联。
